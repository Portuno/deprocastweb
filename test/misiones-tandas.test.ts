import { test } from 'node:test'
import assert from 'node:assert/strict'
import { abrir, fijarAjuste } from '../src/db.ts'
import { _probarGoogle } from '../src/google/oauth.ts'
import { crearMision, lunesDeSemana } from '../src/misiones.ts'
import { HERRAMIENTAS } from '../src/chat/herramientas.ts'

const herr = (n: string) => HERRAMIENTAS.find((h) => h.nombre === n)!
const json = (x: unknown) => new Response(JSON.stringify(x), { headers: { 'content-type': 'application/json' } })

function conMisiones(n: number) {
  const db = abrir(':memory:')
  const lunes = lunesDeSemana('2026-W45')!.getTime()
  for (let i = 0; i < n; i++) crearMision(db, { nivel: i % 2 ? 'terciaria' : 'secundaria', titulo: `Misión ${i}`, detalle: 'algo para hacer' }, { ahora: lunes + i * 3_600_000 })
  return db
}

test('Fragua #432: ver_misiones trae las que no entran por tandas, con cuántas hay y desde dónde seguir', async () => {
  const db = conMisiones(250)
  const vistas = new Set<number>()
  let desde: number | undefined
  let tandas = 0
  for (;;) {
    const r = (await herr('ver_misiones').ejecutar({ limite: 100, desde_id: desde, sin_detalle: true }, { db } as any)) as any
    tandas++
    assert.equal(r.total, 250)
    for (const m of r.misiones) { assert.ok(!vistas.has(m.id), 'ninguna repetida'); assert.equal(m.detalle, undefined); vistas.add(m.id) }
    assert.equal(r.quedan, 250 - vistas.size)
    if (!r.siguiente) break
    desde = r.siguiente.desde_id
  }
  assert.deepEqual([tandas, vistas.size], [3, 250])

  // Las pocas siguen viniendo como lista, como antes.
  const pocas = (await herr('ver_misiones').ejecutar({ nivel: 'secundaria', limite: 200 }, { db } as any)) as any
  assert.ok(Array.isArray(pocas))
  assert.equal(pocas.length, 125)
})

test('Fragua #432: secundarias y terciarias (sin semana) se piden por la semana en que se crearon o por fechas', async () => {
  const db = conMisiones(10)
  const w45 = (await herr('ver_misiones').ejecutar({ semana: '2026-W45', abiertas: true }, { db } as any)) as any[]
  assert.equal(w45.length, 10)
  assert.equal(((await herr('ver_misiones').ejecutar({ semana: '2026-W44', abiertas: true }, { db } as any)) as any[]).length, 0)
  const lunes = lunesDeSemana('2026-W45')!
  const dia = `${lunes.getFullYear()}-${String(lunes.getMonth() + 1).padStart(2, '0')}-${String(lunes.getDate()).padStart(2, '0')}`
  assert.equal(((await herr('ver_misiones').ejecutar({ desde: dia, hasta: dia }, { db } as any)) as any[]).length, 10)
  assert.equal(lunesDeSemana('2026-W01')!.getDate(), 29, 'la W01 de 2026 arranca el lunes 29/12/2025')
})

test('Fragua #433: exportar_misiones arma la planilla entera en el servidor y devuelve solo el link', async () => {
  const db = conMisiones(830)
  crearMision(db, { nivel: 'terciaria', titulo: '=HACKEO()', estado: 'descartada' })
  db.prepare("UPDATE misiones SET feedback = 'ya no va' WHERE titulo = '=HACKEO()'").run()
  fijarAjuste(db, 'google_refresh', 'r1')
  fijarAjuste(db, 'google_alcances', 'https://www.googleapis.com/auth/drive.file https://www.googleapis.com/auth/spreadsheets')
  let escrito: any[][] = []
  const antes = { id: process.env.GOOGLE_OAUTH_ID, s: process.env.GOOGLE_OAUTH_SECRETO }
  process.env.GOOGLE_OAUTH_ID = 'c'; process.env.GOOGLE_OAUTH_SECRETO = 's'
  _probarGoogle((async (u: string, init: RequestInit = {}) => {
    const url = String(u)
    if (url.includes('oauth2.googleapis.com/token')) return json({ access_token: 'a', expires_in: 3600 })
    if (init.method === 'POST' && url.endsWith('/v4/spreadsheets')) return json({ spreadsheetId: '1AbCdEfGhIjKlMnOpQrStUvWxYz0123456789abcdEf', sheets: [{ properties: { title: 'Hoja 1' } }] })
    if (init.method === 'PUT' && url.includes('/v4/spreadsheets/1AbCdEfGhIjKlMnOpQrStUvWxYz0123456789abcdEf/values/')) { escrito = JSON.parse(String(init.body)).values; return json({ updatedRange: 'A1', updatedCells: escrito.length * escrito[0].length }) }
    throw new Error(`inesperado: ${init.method} ${url}`)
  }) as any)
  try {
    const r = (await herr('exportar_misiones').ejecutar({}, { db } as any)) as any
    assert.equal(r.misiones, 831)
    assert.match(r.link, /1AbCdEfGhIjKl/)
    assert.equal(escrito.length, 832, 'encabezado y todas, de una')
    assert.deepEqual(escrito[0].slice(0, 9), ['id', 'personaje', 'nivel', 'título', 'estado', 'vencimiento', 'categoría', 'semana', 'motivo de poda'])
    const podada = escrito.find((f) => f[3] === "'=HACKEO()")!
    assert.ok(podada, 'el título que parece fórmula va como texto')
    assert.equal(podada[8], 'ya no va')
    assert.ok(!('filas' in r) && JSON.stringify(r).length < 300, 'al modelo le llega solo el link')
  } finally {
    _probarGoogle(fetch)
    for (const [k, v] of [['GOOGLE_OAUTH_ID', antes.id], ['GOOGLE_OAUTH_SECRETO', antes.s]] as const) { if (v === undefined) delete process.env[k]; else process.env[k] = v }
  }
})
