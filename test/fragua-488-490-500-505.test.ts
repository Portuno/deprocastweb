import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { abrir } from '../src/db.ts'
import { conversacionHoy, mensajes, _probarModelo } from '../src/chat/index.ts'
import { _probarCaptura } from '../src/captura.ts'
import { _probarTelegram, albumesJuntos, esPasajero, TELEGRAM_CORTE_MS, vueltaTelegram } from '../src/telegram.ts'
import { _probarCola, _probarWhatsapp, configurarWhatsapp, recibirWebhook } from '../src/whatsapp.ts'
import { adjuntoDePaso, dirPaso, podarPaso, vincularAdjunto, _probarBajarDrive } from '../src/google/drive.ts'

process.env.MASTRO_ADJUNTOS = fs.mkdtempSync(path.join(os.tmpdir(), 'mastro-488-'))
process.env.MASTRO_PASO = fs.mkdtempSync(path.join(os.tmpdir(), 'mastro-paso-'))
const SUYO = '34600000000'
const json = (x: unknown) => new Response(JSON.stringify(x), { status: 200, headers: { 'content-type': 'application/json' } })
const esperar = (ms: number) => new Promise((r) => setTimeout(r, ms))
const lectura = (t: string) => ({ clase: 'captura', titulo: t, descripcion: '', texto: `Texto de ${t}`, grupos: [], ilegible: [], modelo: null }) as any

function conWhatsapp() {
  const db = abrir(':memory:')
  configurarWhatsapp(db, { numeroId: '123456789', token: 'EAA'.padEnd(40, 'x'), secreto: 'a'.repeat(32) })
  db.prepare(`INSERT OR REPLACE INTO ajustes (clave, valor) VALUES ('whatsapp_wa_id', ?)`).run(SUYO)
  const mandados: any[] = []
  _probarWhatsapp((async (u: string, init: RequestInit = {}) => {
    if (String(u).endsWith('/messages')) { const m = JSON.parse(String(init.body)); if (m.type) mandados.push(m); return json({ messages: [{ id: `wamid.s${mandados.length}` }] }) }
    const id = String(u).split('/').at(-1)!
    if (String(u).startsWith('https://bajar/')) return new Response(Buffer.from(`\xff\xd8\xff ${id}\xff\xd9`, 'latin1'))
    return json({ url: `https://bajar/${id}`, mime_type: 'image/jpeg' })
  }) as typeof fetch)
  _probarCola({ juntarMs: 40, avisoMs: 30 })
  _probarCaptura(async () => ({ tipo: 'otro', confianza: 0.9, titulo: '', descripcion: 'Una captura', datos: {} }) as any)
  const turnos: string[] = []
  _probarModelo(async (l, o) => {
    if (l.agenteId !== 'mastropiero') return { texto: '{}', llamadas: [], razonamiento: null, modelo: 'falso', tokens: 1 }
    turnos.push(JSON.stringify((o.mensajes as any[]).filter((m) => m.role === 'user').at(-1)))
    return { texto: 'Vistas.', llamadas: [], razonamiento: null, modelo: 'falso', tokens: 1 }
  })
  return { db, turnos, respuestas: () => mandados.filter((m) => m.type === 'text' && !/Drive no está/.test(m.text.body)) }
}
const mandar = (db: any, m: any) => recibirWebhook(db, { entry: [{ changes: [{ value: { metadata: { phone_number_id: '123456789' }, messages: [{ from: SUYO, ...m }] } }] }] })

test('Fragua #488: tres imágenes juntas por WhatsApp se leen en orden y se contestan una sola vez', async () => {
  const { db, turnos, respuestas } = conWhatsapp()
  // La primera es la que más tarda: el orden no puede depender de cuál termina antes.
  let n = 0
  _probarTelegram({ ver: async (_db: any, datos: Buffer) => { const i = /f(\d)/.exec(datos.toString('latin1'))?.[1]; n++; await esperar(i === '1' ? 60 : 5); return lectura(`la lámina ${i}`) } } as any)
  await Promise.all([
    mandar(db, { id: 'a1', type: 'image', image: { id: 'f1', caption: '¿qué te parece esto?' } }),
    esperar(5).then(() => mandar(db, { id: 'a2', type: 'image', image: { id: 'f2' } })),
    esperar(10).then(() => mandar(db, { id: 'a3', type: 'image', image: { id: 'f3' } })),
  ])
  assert.equal(n, 3)
  assert.equal(turnos.length, 1, 'un solo turno')
  assert.equal(respuestas().length, 1)
  assert.match(turnos[0], /3 fotos juntas.*Texto de la lámina 1.*Texto de la lámina 2.*Texto de la lámina 3.*qué te parece esto/s)
  const piezas = db.prepare(`SELECT contenido FROM corpus WHERE fuente = 'capturas' ORDER BY id`).all() as any[]
  assert.equal(piezas.length, 3, 'cada una, su pieza')
  assert.match(piezas[0].contenido, /lámina 1/)
  assert.equal((db.prepare('SELECT COUNT(*) n FROM whatsapp_vistos WHERE hecho = 1').get() as any).n, 3)
})

test('Fragua #500: una imagen de WhatsApp: su texto queda en el corpus y se ve en el chat', async () => {
  const { db } = conWhatsapp()
  _probarTelegram({ ver: async () => lectura('el cartel del gimnasio') } as any)
  await mandar(db, { id: 'b1', type: 'image', image: { id: 'f9' } })
  const p = db.prepare(`SELECT id, contenido FROM corpus WHERE fuente = 'capturas'`).get() as any
  assert.match(p.contenido, /Texto de el cartel del gimnasio/)
  const suyo = mensajes(db, conversacionHoy(db).id).find((m) => m.rol === 'operador')!
  assert.match(suyo.texto!, /una foto por WhatsApp/)
  assert.match(suyo.texto!, /Texto de el cartel del gimnasio/)
  assert.ok(suyo.texto!.includes(`[#${p.id}]`))
})

test('Fragua #488: un álbum de Telegram, aunque llegue partido en dos vueltas, es un solo mensaje', async () => {
  const foto = (id: number, g?: string, caption?: string) => ({ update_id: id, message: { chat: { id: 42 }, photo: [{ file_id: `p${id}` }], media_group_id: g, caption } })
  _probarTelegram({ pedir: async () => ({ ok: true, result: [foto(3, 'g'), foto(4)] }) } as any)
  const us = await albumesJuntos([foto(1, 'g', 'mirá'), foto(2, 'g')])
  assert.equal(us.length, 2)
  assert.deepEqual(us[0].message.album, ['p1', 'p2', 'p3'])
  assert.equal(us[0].message.caption, 'mirá')
  assert.equal(us[0].update_id, 3)
  assert.equal(us[1].message.album, undefined)
})

test('Fragua #490: sin novedades (o con un long polling colgado) no hay error; un corte de verdad se dice una vez, a los 5 minutos', async () => {
  const db = abrir(':memory:')
  const errores: string[] = []
  const antes = console.error
  console.error = (...xs: unknown[]) => { errores.push(xs.join(' ')) }
  try {
    const t0 = Date.now()
    const esperas: number[] = []
    let r: () => any = () => ({ ok: true, result: [] })
    _probarTelegram({ pedir: async (_m: string, c: any) => { esperas.push(c.timeout); return r() } } as any)
    // Dos minutos sin mensajes: una respuesta vacía tras otra.
    for (let i = 0; i < 5; i++) assert.equal(await vueltaTelegram(db, t0 + i * 25_000), 300)
    r = () => { throw new Error('The operation was aborted due to timeout') }
    assert.equal(await vueltaTelegram(db, t0), 300, 'colgado: se pregunta de nuevo ya')
    r = () => ({ ok: true, result: [] })
    assert.equal(await vueltaTelegram(db, t0), 300)
    assert.deepEqual(esperas, [25, 25, 25, 25, 25, 25, 0], 'la de después no espera')
    assert.deepEqual(errores, [])
    r = () => { throw new Error('fetch failed') }
    for (let m = 0; m <= 8; m++) await vueltaTelegram(db, t0 + m * 60_000)
    assert.equal(errores.length, 1)
    assert.match(errores[0], /5 min sin respuesta/)
    assert.equal(TELEGRAM_CORTE_MS, 300_000)
    assert.ok(esPasajero('Telegram 503') && esPasajero('error 502 de afuera') && !esPasajero('Unauthorized'))
    r = () => ({ ok: true, result: [] })
    await vueltaTelegram(db)
  } finally { console.error = antes }
})

test('Fragua #490: la voz corta a los 8 s, reintenta con espera creciente y, si no hay caso, es un 502 claro', async () => {
  const { sintetizar, _probarTaller } = await import('../src/taller.ts')
  const red = globalThis.fetch
  const plazo = AbortSignal.timeout
  const esperas: number[] = [], plazos: number[] = []
  _probarTaller({ esperar: async (ms) => { esperas.push(ms) } })
  // El reloj del plazo, acelerado: lo que se prueba es que corta, no los 8 s.
  AbortSignal.timeout = (ms: number) => { plazos.push(ms); return plazo.call(AbortSignal, 20) }
  let pedidos = 0
  const falla = (f: (n: number, s: AbortSignal) => Promise<Response>) => { pedidos = 0; esperas.length = 0; globalThis.fetch = (async (_u: any, i: any) => f(++pedidos, i.signal)) as typeof fetch }
  const colgado = (s: AbortSignal) => new Promise<Response>((_, no) => s.addEventListener('abort', () => no(s.reason)))
  try {
    falla(async (n, s) => (n === 1 ? colgado(s) : n === 2 ? new Response('ocupado', { status: 503 }) : new Response('mp3')))
    assert.equal((await sintetizar('Hola.')).toString(), 'mp3', 'a la tercera anda')
    assert.deepEqual(esperas, [500, 1000])
    assert.equal(plazos[0], 8000)
    falla((_n, s) => colgado(s))
    await assert.rejects(sintetizar('Hola.'), (e: any) => e.codigo === 502 && /no está disponible ahora.*8 s/.test(e.message))
    assert.equal(pedidos, 3)
    falla(async () => new Response('mal pedido', { status: 400 }))
    await assert.rejects(sintetizar('Hola.'), /Voz 400/)
    assert.equal(pedidos, 1, 'lo que está mal pedido no se reintenta')
  } finally { globalThis.fetch = red; AbortSignal.timeout = plazo }
})

test('Fragua #505: lo que vive en Drive se baja una vez (aunque lo pidan tres a la vez) y no crece sin fin', async () => {
  const db = abrir(':memory:')
  let bajadas = 0
  _probarBajarDrive(async () => { bajadas++; await esperar(80); return Buffer.alloc(200_000, 7) })
  vincularAdjunto(db, 'foto-505.jpg', 0)
  db.prepare(`UPDATE adjuntos_drive SET file_id = 'x' WHERE archivo = 'foto-505.jpg'`).run()
  const rutas = await Promise.all([1, 2, 3].map(() => adjuntoDePaso(db, 'foto-505.jpg')))
  assert.equal(bajadas, 1)
  assert.ok(rutas.every((r) => r && fs.statSync(r).size === 200_000))
  const t = Date.now()
  await adjuntoDePaso(db, 'foto-505.jpg')
  assert.ok(Date.now() - t < 50)
  assert.equal(await adjuntoDePaso(abrir(':memory:'), 'foto-505.jpg'), null, 'de otra base, no')
  assert.equal(await podarPaso(0.1), 1)
  assert.deepEqual(fs.readdirSync(dirPaso()), [])
})

const puertoLibre = () => new Promise<number>((ok) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = (s.address() as net.AddressInfo).port; s.close(() => ok(p)) }) })
test('Fragua #505 y #490, por HTTP: un adjunto típico y uno de Drive en menos de 500 ms, con caché y por tramos; la voz caída es 502', { timeout: 90_000 }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'adj-'))
  const adj = path.join(dir, 'adjuntos'), paso = path.join(dir, 'paso')
  fs.mkdirSync(adj); fs.mkdirSync(paso)
  fs.writeFileSync(path.join(adj, 'aca.jpg'), Buffer.alloc(3_000_000, 1))
  fs.writeFileSync(path.join(paso, 'lejos.jpg'), Buffer.alloc(3_000_000, 2))
  const ruta = path.join(dir, 'x.db')
  const db = abrir(ruta)
  vincularAdjunto(db, 'lejos.jpg', 0)
  db.close()
  // Un servicio de voz que contesta 503.
  let pedidas = 0
  const nan = http.createServer((q, r) => { if (q.url!.endsWith('/audio/speech')) pedidas++; r.writeHead(503).end('caído') })
  await new Promise<void>((ok) => nan.listen(0, '127.0.0.1', ok))
  const puerto = await puertoLibre()
  const env = { ...process.env, MASTRO_CLAVE: '', MASTRO_NUBE: '', MASTRO_REPO: '', NAN_API_KEY: 'x', NAN_BASE_URL: `http://127.0.0.1:${(nan.address() as net.AddressInfo).port}/v1`, GEMINI_API_KEY: '', TELEGRAM_BOT_TOKEN: '', MASTRO_CARGAS: path.join(dir, 'cargas'), MASTRO_ADJUNTOS: adj, MASTRO_PASO: paso }
  const srv = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', 'src/servidor.ts', '--db', ruta, '--puerto', String(puerto), '--sin-rutinas', '--sin-telegram'], { env, stdio: 'ignore' })
  const base = `http://127.0.0.1:${puerto}`
  try {
    for (let i = 0; i < 100; i++) { if (await fetch(`${base}/version`).then((r) => r.ok, () => false)) break; await esperar(200) }
    for (const nombre of ['aca.jpg', 'lejos.jpg']) {
      const tiempos: number[] = []
      let r!: Response
      for (let i = 0; i < 5; i++) { const t = performance.now(); r = await fetch(`${base}/adjuntos/${nombre}`); assert.equal((await r.arrayBuffer()).byteLength, 3_000_000); tiempos.push(performance.now() - t) }
      assert.ok(tiempos.sort((a, b) => a - b)[2] < 500, `${nombre}: ${tiempos.map(Math.round)}`)
      assert.match(r.headers.get('cache-control')!, /max-age=\d{6,}/)
      const tramo = await fetch(`${base}/adjuntos/${nombre}`, { headers: { range: 'bytes=0-99' } })
      assert.equal(tramo.status, 206)
      assert.equal((await tramo.arrayBuffer()).byteLength, 100)
      assert.equal((await fetch(`${base}/adjuntos/${nombre}`, { headers: { 'if-none-match': r.headers.get('etag')! } })).status, 304)
    }
    const v = await fetch(`${base}/api/voz/decir`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ texto: 'Hola.' }) })
    assert.equal(v.status, 502)
    assert.match((await v.json()).error, /no está disponible/)
    assert.equal(pedidas, 3)
    const c = (await (await fetch(`${base}/api/chat/hoy`)).json().catch(() => ({}))) as any
    const oido = await fetch(`${base}/api/chat/${c?.id ?? 1}/voz?nombre=a.webm`, { method: 'POST', body: new Uint8Array(5000) })
    assert.equal(oido.status, 502, await oido.clone().text())
  } finally { srv.kill(); nan.close() }
})
