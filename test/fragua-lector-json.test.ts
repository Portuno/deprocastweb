import { test } from 'node:test'
import assert from 'node:assert/strict'

process.env.TZ = 'Europe/Madrid'
process.env.NAN_API_KEY = 'test'
process.env.MASTRO_SIN_FIRECRAWL = '1'

const { abrir } = await import('../src/db.ts')
const { _probarLector, leer } = await import('../src/lector/index.ts')
const { _probarExplorar } = await import('../src/explorar/index.ts')
const { HERRAMIENTAS, ejecutarHerramienta, _olvidarNoExiste } = await import('../src/chat/herramientas.ts')
const { parametroRechazado } = await import('../src/fallos.ts')

// Los lectores de afuera (Jina, Exa) no contestan: todo pasa por el lector propio.
_probarExplorar(async () => new Response('', { status: 500 }))

const pedidas: string[] = []
function red(f: (u: URL) => { cuerpo: string; tipo?: string; status?: number } | null) {
  pedidas.length = 0
  _probarLector(async (url) => {
    pedidas.push(url)
    const r = f(new URL(url))
    if (!r) return new Response('no', { status: 404 })
    return new Response(r.cuerpo, { status: r.status ?? 200, headers: { 'content-type': r.tipo ?? 'text/html; charset=utf-8' } })
  })
}
const leerPagina = async (url: string) => {
  _olvidarNoExiste()
  return (await ejecutarHerramienta(HERRAMIENTAS, 'leer_pagina', JSON.stringify({ url }), { db: abrir(':memory:'), conversacionId: null } as any)).resultado as any
}

test('Fragua #438: un link que devuelve JSON (o CSV) se lee como datos, no como «no es una página»', async () => {
  red((u) => u.pathname === '/api/clima.json' || u.pathname === '/api/clima' ? { cuerpo: '{"ciudad":"Valencia","grados":14,"cielo":"despejado"}', tipo: 'application/json; charset=utf-8' }
    : u.pathname === '/datos.csv' ? { cuerpo: 'dia,lluvia\nlunes,0\nmartes,3', tipo: 'text/csv' } : null)
  const l = await leer('https://api.ejemplo.org/api/clima')
  assert.equal(l.fuente, 'json')
  assert.match(l.markdown, /^```json\n\{\n {2}"ciudad": "Valencia"/)
  assert.match(l.aviso!, /un JSON \(datos, no una página\)/)

  const r = await leerPagina('https://api.ejemplo.org/api/clima')
  assert.equal(r.error, undefined, r.error)
  assert.match(r.texto, /"grados": 14/)
  assert.equal(r.via, 'el lector propio')

  const c = await leerPagina('https://ejemplo.org/datos.csv')
  assert.match(c.texto, /^```csv\nmartes|dia,lluvia/m)
})

test('Fragua #442: si el sitio rechaza un parámetro del link (cb=20261216a), se lee sin él; si igual falla, lo dice', async () => {
  assert.deepEqual(parametroRechazado('[UNSUPPORTED_VALUE] A requested parameter has an inappropriate value 20261216a for request parameter cb', 'https://x.org/feed?id=7&cb=20261216a'),
    { parametro: 'cb', url: 'https://x.org/feed?id=7' })
  assert.equal(parametroRechazado('A requested parameter has an inappropriate value', 'https://x.org/feed?id=7'), null, 'si el mensaje no nombra uno que esté, nada')

  const error = '{"error":{"code":"UNSUPPORTED_VALUE","message":"[UNSUPPORTED_VALUE] A requested parameter has an inappropriate value 20261216a for request parameter cb"}}'
  // La API contesta 400 con el motivo en su JSON mientras el link trae cb.
  red((u) => u.hostname !== 'api.ejemplo.org' ? null : u.searchParams.has('cb') ? { cuerpo: error, tipo: 'application/json', status: 400 } : { cuerpo: '{"items":[{"titulo":"Uno"}]}', tipo: 'application/json' })
  const r = await leerPagina('https://api.ejemplo.org/v1/items?lang=es&cb=20261216a')
  assert.equal(r.error, undefined, r.error)
  assert.match(r.texto, /"titulo": "Uno"/)
  assert.match(r.aviso, /rechazaba el parámetro «cb» del link: lo leí sin él/)
  assert.ok(pedidas.includes('https://api.ejemplo.org/v1/items?lang=es'), 'la segunda vuelta va sin cb y con lo demás')

  // Sin cb también falla: el error dice que se probó.
  red((u) => u.hostname === 'api.ejemplo.org' ? { cuerpo: error, tipo: 'application/json', status: 400 } : null)
  const f = await leerPagina('https://api.ejemplo.org/v1/items?cb=20261216a')
  assert.match(f.error, /respondió 400: \[UNSUPPORTED_VALUE\].*parameter cb.*también sin el parámetro «cb»/)

  // Un link sin ese parámetro no se reintenta.
  pedidas.length = 0
  await leerPagina('https://api.ejemplo.org/v1/items?id=1')
  assert.deepEqual([...new Set(pedidas)], ['https://api.ejemplo.org/v1/items?id=1'])
})
