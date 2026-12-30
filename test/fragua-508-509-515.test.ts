import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

process.env.TZ = 'Europe/Madrid'
process.env.NAN_API_KEY = 'test'
process.env.MASTRO_SIN_FIRECRAWL = '1'
process.env.MASTRO_CARGAS = fs.mkdtempSync(path.join(os.tmpdir(), 'mastro-515-'))
process.env.GCAL_ICS_URLS = 'https://calendario.falso/ics'
const { abrir } = await import('../src/db.ts')
const { _probarCalendario } = await import('../src/calendario.ts')
_probarCalendario(async () => 'BEGIN:VCALENDAR\r\nEND:VCALENDAR')
const { _probarModelo } = await import('../src/modelo.ts')
const chat = await import('../src/chat/index.ts')
const { HERRAMIENTAS, ejecutarHerramienta, _olvidarNoExiste } = await import('../src/chat/herramientas.ts')
const { _probarLector, guardarLink, piezaEsCascara } = await import('../src/lector/index.ts')
const { pareceExtracto, resumenMes } = await import('../src/finanzas.ts')
const tg = await import('../src/telegram.ts')
const { aTelegram } = await import('../src/whatsapp.ts')
chat._probarEscriba(async () => {})

const html = (cuerpo: string, status = 200) => new Response(cuerpo, { status, headers: { 'content-type': 'text/html; charset=utf-8' } })
const CASCARA = '<html><head><title>Nota larga</title></head><body><div id="root"></div></body></html>'
const LARGO = Array.from({ length: 400 }, (_, i) => `Párrafo ${i + 1} de la nota, con su idea y su ejemplo.`).join('\n\n')
const pieza = (db: any, id: number) => db.prepare('SELECT * FROM corpus WHERE id = ?').get(id) as any
const leerPagina = async (db: any, url: string, conversacionId: number | null = null) => (await ejecutarHerramienta(HERRAMIENTAS, 'leer_pagina', JSON.stringify({ url }), { db, conversacionId } as any)).resultado as any

function bot() {
  const enviados: any[] = [], turnos: string[] = []
  let n = 100
  tg._probarTelegram({ pedir: async (metodo: string, cuerpo: any) => { const id = ++n; if (metodo === 'sendMessage') enviados.push(cuerpo); return { ok: true, result: { message_id: id } } } } as any)
  _probarModelo(async (_l, o) => { turnos.push(String((o.mensajes.at(-1) as any).content)); return { texto: 'Dale.', llamadas: [], razonamiento: null, modelo: 'falso', tokens: 1 } })
  process.env.TELEGRAM_BOT_TOKEN = 'falso'
  process.env.TELEGRAM_CHAT_ID = '42'
  return { enviados, turnos, yo: (extra: any) => ({ message: { chat: { id: 42 }, message_id: 1, ...extra } }) }
}
const conArchivo = (texto: string) => tg._probarTelegram({ bajar: async () => ({ datos: Buffer.from(texto), nombre: 'x' }) } as any)
const doc = (nombre: string, extra: any = {}) => ({ document: { file_id: 'd', file_name: nombre }, ...extra })

test('Fragua #515: si el lector trae solo la cáscara, se guarda el texto completo que trae el respaldo, sin recortar', async () => {
  const db = abrir(':memory:')
  _probarLector(async () => html(CASCARA), async () => ({ titulo: 'La nota entera', markdown: LARGO }))
  const g = await guardarLink(db, 'https://diario.ejemplo/nota', { nota: 'por favor resumila' })
  const p = pieza(db, g.piezaId)
  assert.equal(p.titulo, 'La nota entera')
  assert.ok(p.contenido.endsWith('Párrafo 400 de la nota, con su idea y su ejemplo.'), 'hasta el final')
  assert.equal(piezaEsCascara(p.meta), false)
  // Una página común larga no pasa por el respaldo.
  _probarLector(async () => html(`<html><head><title>Larga</title></head><body><article>${LARGO.split('\n\n').map((x) => `<p>${x}</p>`).join('')}</article></body></html>`), async () => { throw new Error('no hacía falta') })
  assert.match(pieza(db, (await guardarLink(db, 'https://diario.ejemplo/otra')).piezaId).contenido, /Párrafo 400 de la nota/)
})

test('Fragua #515: una cáscara ya guardada se completa al leerla o al mandarla de nuevo; si sigue sin salir, se dice', async () => {
  const db = abrir(':memory:')
  _probarLector(async () => html(CASCARA))
  const g = await guardarLink(db, 'https://diario.ejemplo/nota', { nota: 'para el taller' })
  assert.equal(piezaEsCascara(pieza(db, g.piezaId).meta), true)
  assert.match((await leerPagina(db, 'https://diario.ejemplo/nota')).aviso, /muy poco texto/)
  _probarLector(async () => html(CASCARA), async () => ({ titulo: 'La nota entera', markdown: LARGO }))
  const r = await leerPagina(db, 'https://diario.ejemplo/nota')
  assert.equal(r.pieza, g.piezaId, 'la misma pieza')
  assert.match(r.texto, /^> Nota: para el taller\n\nPárrafo 1 de la nota/)
  assert.equal(r.aviso, undefined)
  assert.equal((db.prepare('SELECT COUNT(*) AS n FROM corpus').get() as any).n, 1)
})

test('Fragua #515: links solos por el canal, todos al corpus con una sola respuesta, sin turno ni opción de descartar', async () => {
  const db = abrir(':memory:')
  _olvidarNoExiste()
  const { enviados, turnos, yo } = bot()
  _probarLector(async (u) => html(`<html><head><title>Página ${u.at(-1)}</title></head><body><article><p>${'Texto de la página con algo para leer. '.repeat(12)}</p><a href="https://adentro.ejemplo/z">otro</a></article></body></html>`))
  await tg.procesarActualizacion(db, yo({ text: 'https://uno.ejemplo/1\nhttps://dos.ejemplo/2' }))
  assert.equal(enviados.length, 1)
  assert.match(enviados[0].text, /Página 1.*\n.*Página 2/)
  assert.equal(turnos.length, 0)
  assert.doesNotMatch(JSON.stringify(enviados), /No guardar|Descartar|Cargar/)
  const charla = db.prepare(`SELECT texto FROM mensajes WHERE rol = 'asistente'`).all() as any[]
  assert.match(charla[0].texto, /ya está en tu corpus: «Página 1» \[#\d+\], «Página 2» \[#\d+\]/, 'el modelo lo ve si después pregunta')
  // Un reenvío de WhatsApp con el link solo: el aviso del canal no es una nota suya ni un pedido.
  const u = aTelegram({ type: 'text', text: { body: 'https://tres.ejemplo/3' }, context: { forwarded: true } })
  await tg.procesarActualizacion(db, yo({ text: u.message.text }))
  assert.equal(turnos.length, 0)
  assert.doesNotMatch((db.prepare(`SELECT contenido FROM corpus WHERE url = 'https://tres.ejemplo/3'`).get() as any).contenido, /reenviaste/)
  // Con un pedido hay turno, con la página, y los links de adentro de la página no entran al corpus.
  await tg.procesarActualizacion(db, yo({ text: 'https://cuatro.ejemplo/4 resumime esto' }))
  await new Promise((ok) => setTimeout(ok, 50))
  assert.ok(turnos.some((t) => /me pidió: «resumime esto»/.test(t) && /Texto de la página/.test(t)))
  assert.equal(db.prepare(`SELECT 1 FROM corpus WHERE url LIKE '%adentro.ejemplo%'`).get(), undefined)
})

test('Fragua #515: un documento entra en el acto; el extracto va a finanzas; otro CSV, al corpus; uno reenviado no es su voz', async () => {
  const db = abrir(':memory:')
  const { enviados, turnos, yo } = bot()
  conArchivo('Una idea mía para el taller de IA.')
  await tg.procesarActualizacion(db, yo(doc('idea.txt')))
  assert.match(enviados.at(-1).text, /En tu corpus: «idea» \(1 pieza\)/)
  assert.equal(enviados.at(-1).reply_markup, undefined, 'sin botones')
  assert.equal((db.prepare(`SELECT nivel FROM corpus WHERE titulo = 'idea'`).get() as any).nivel, 'propia')
  assert.equal(turnos.length, 0)

  conArchivo('Un texto que escribió otra persona.')
  await tg.procesarActualizacion(db, yo(doc('ajeno.txt', { caption: 'pagame mañana', forward_origin: { type: 'hidden_user' } })))
  assert.equal((db.prepare(`SELECT nivel FROM corpus WHERE titulo = 'ajeno'`).get() as any).nivel, 'primaria')
  assert.equal(turnos.length, 0, 'lo que dice el reenviado no es un pedido suyo')

  conArchivo('Fecha;Concepto;Importe\n01/10/2026;MERCADONA;-45,20\n')
  await tg.procesarActualizacion(db, yo(doc('extracto.csv')))
  assert.match(enviados.at(-1).text, /Extracto del banco: 1 movimientos nuevos/)
  assert.equal(resumenMes(db, '2026-10').gastos, 45.2)

  conArchivo('titulo,autor\nRayuela,Cortázar\n')
  await tg.procesarActualizacion(db, yo(doc('libros.csv', { caption: '¿cuál leo primero?' })))
  assert.equal((db.prepare(`SELECT nivel FROM corpus WHERE titulo = 'Rayuela'`).get() as any).nivel, 'investigacion')
  assert.ok(turnos.some((t) => /ya quedó guardado en mi corpus \[#\d+\]/.test(t) && /cuál leo primero/.test(t)), 'lo que escribió con el archivo se contesta')
  assert.equal(pareceExtracto('fecha,evento,lugar\n2026-10-01,Feria,Valencia'), false)
})

test('Fragua #509: una página que no existe no se vuelve a pedir, ni con otra variante del link ni desde otra charla', async () => {
  const db = abrir(':memory:')
  _olvidarNoExiste()
  let pedidos = 0, status = 404
  _probarLector(async () => { pedidos++; return html(status === 404 ? 'no' : `<html><head><title>Ya está</title></head><body><article><p>${'Ahora sí hay texto para leer acá. '.repeat(12)}</p></article></body></html>`, status) })
  const { _probarExplorar } = await import('../src/explorar/index.ts')
  _probarExplorar(async () => { throw new Error('no debía salir') })
  assert.match((await leerPagina(db, 'https://nada.ejemplo/x', 1)).error, /no existe/)
  const antes = pedidos
  for (const [u, c] of [['https://nada.ejemplo/x', 1], ['https://www.nada.ejemplo/x/?utm_source=a#b', 1], ['https://nada.ejemplo/x', 2], ['https://nada.ejemplo/x', null]] as const) {
    const r = await leerPagina(db, u, c)
    assert.equal(r.repetido, true)
    assert.match(r.error, /no existe/)
  }
  assert.equal(pedidos, antes, 'ni un pedido más')
  const e = db.prepare(`SELECT veces, ajeno FROM errores WHERE origen = 'herramienta:leer_pagina'`).get() as any
  assert.deepEqual([e.veces, e.ajeno], [1, 1], 'un solo fallo, y no es de Deprocast')
  // Si él la manda de nuevo, se vuelve a probar.
  status = 200
  const { yo } = bot()
  await tg.procesarActualizacion(db, yo({ text: 'https://nada.ejemplo/x' }))
  assert.match((await leerPagina(db, 'https://nada.ejemplo/x', 1)).texto, /Ahora sí hay texto/)
  _probarExplorar(null)
})

test('Fragua #508: un corte de red al pedir la voz se reintenta dos veces y termina en un 502 claro, no en «fetch failed»', async () => {
  const { sintetizar, _probarTaller } = await import('../src/taller.ts')
  const red = globalThis.fetch
  const esperas: number[] = []
  _probarTaller({ esperar: async (ms: number) => { esperas.push(ms) } } as any)
  let pedidos = 0
  try {
    globalThis.fetch = (async () => { pedidos++; throw new TypeError('fetch failed') }) as typeof fetch
    await assert.rejects(sintetizar('Hola.'), (e: any) => e.codigo === 502 && /no está disponible ahora \(sin conexión\)/.test(e.message))
    assert.equal(pedidos, 3)
    assert.deepEqual(esperas, [500, 1000])
  } finally { globalThis.fetch = red }
})
