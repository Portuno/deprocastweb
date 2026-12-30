// De dónde sale el sonido en bruto: cada fuente deja su trozo en la tanda que le toca, y lo que no es para guardar no entra.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rollos-fuentes-'))
process.env.MASTRO_ROLLOS = path.join(dir, 'rollos')
process.env.MASTRO_ADJUNTOS = path.join(dir, 'adjuntos')
const { abrir } = await import('../src/db.ts')
const d = await import('../src/dispositivos.ts')
const R = await import('../src/rollos.ts')
const { _probarModelo } = await import('../src/modelo.ts')
const { _probarDirecto, iniciarDirecto, registrarAudio } = await import('../src/directo.ts')
const LV = await import('../src/llamadas-vivo.ts')
const V = await import('../src/voz.ts')
const G = await import('../src/grabacion.ts')
const { _probarEscriba, conversacionHoy, estaPensando } = await import('../src/chat/index.ts')
_probarEscriba(async () => {})
type DB = ReturnType<typeof abrir>

_probarModelo(async () => ({ texto: '{}', llamadas: [], razonamiento: null, modelo: 'falso', tokens: 1 }) as any)
const T = new Date(2026, 9, 7, 10).getTime()
const wav = (s: number) => LV.wavDePcm(spawnSync('ffmpeg', ['-loglevel', 'error', '-f', 'lavfi', '-i', 'sine=300:r=16000', '-t', String(s), '-f', 's16le', '-ac', '1', 'pipe:1'], { maxBuffer: 1 << 26 }).stdout, 16_000)
const audio = wav(3)
const trozos = (db: DB) => R.rollosEntre(db, '%') && (db.prepare('SELECT origen, pista, desde FROM rollo_trozos ORDER BY id').all() as any[]).map((x) => ({ ...x }))
const telefono = (db: DB) => { const { codigo } = d.crearCodigo(db, T); return d.vincular(db, { codigo, nombre: 'Prueba', plataforma: 'android' }, T).dispositivo }

test('La escucha del teléfono deja el bruto (también el ruido, que es sonido); una nota o un dictado al chat, no', async () => {
  const db = abrir(':memory:'), tel = telefono(db)
  const oir = (texto: string, meta: object, en: number) => { d._probarDispositivos({ transcribir: async () => texto }); return d.recibirVoz(db, tel, audio, 'v.wav', { caminando: false, inicio: en, fin: en + 3000, ...meta } as any, en + 3000) }
  await oir('Mañana hay que llamar al plomero por la pérdida.', { modo: 'pasivo' }, T)
  await oir('', { modo: 'pasivo' }, T + 60_000)
  await oir('Comprar pan y leche para el desayuno.', { modo: 'pasivo', nota: true }, T + 120_000)
  await oir('Decime qué tengo hoy.', { modo: 'dictado' }, T + 180_000)
  assert.deepEqual(trozos(db), [0, 60_000].map((x) => ({ origen: `escucha:${tel.id}`, pista: 'el', desde: T + x })))
})

test('El Directo deja su voz y lo que suena en la compu en pistas aparte', async () => {
  const db = abrir(':memory:')
  _probarDirecto({ vision: async () => null, transcribir: async () => 'Tengo que llamar a la imprenta mañana por el presupuesto.' } as any)
  const s = iniciarDirecto(db, ['voz', 'medio'], T)
  await registrarAudio(db, s.id, audio, 'voz', 'voz.webm', { desde: T + 60_000, ahora: T + 63_000 })
  await registrarAudio(db, s.id, audio, 'medio', 'medio.webm', { desde: T + 120_000, ahora: T + 123_000 })
  const xs = trozos(db)
  assert.deepEqual(xs.map((x) => [x.origen, x.desde]), [[`directo:${s.id}`, T + 60_000], [`directo:${s.id}`, T + 120_000]])
  assert.equal(new Set(xs.map((x) => x.pista)).size, 2)
})

test('La charla en vivo de la web se guarda; una nota de voz suelta, no', async () => {
  const db = abrir(':memory:')
  V._probarVoz({ transcribir: async () => 'qué hora es', sintetizar: async () => Buffer.from('x') } as any)
  const cid = conversacionHoy(db).id
  const listo = async () => { for (let i = 0; i < 200 && estaPensando(cid); i++) await new Promise((r) => setTimeout(r, 10)) }
  await V.escucharTurno(db, cid, audio, { segundos: 3 })
  await listo()
  assert.equal(trozos(db).length, 0)
  await V.escucharTurno(db, cid, audio, { segundos: 3, vivo: true } as any)
  await listo()
  // El bruto se guarda aparte, sin frenar el turno: con la máquina cargada puede llegar después.
  for (let i = 0; i < 500 && !trozos(db).length; i++) await new Promise((r) => setTimeout(r, 10))
  assert.deepEqual(trozos(db).map((x) => x.origen), [`charla:${cid}`])
})

test('Lo guardado aparece en Grabación con su tanda', async () => {
  const db = abrir(':memory:')
  const l = LV.empezarLlamada(db, 1, 'mastropiero', Date.now() - 600_000)
  for (const [i, p] of (['el', 'agente'] as const).entries()) await R.sumarTrozo(db, { origen: `llamada:${l.id}`, pista: p, desde: Date.now() - 590_000 + i * 4000, datos: audio, nombre: 'a.wav', segmentos: [{ d: 0, h: 2.8, t: `Turno ${i}` }] })
  await LV.terminarLlamada(db, l.id, Date.now() - 500_000)
  await R.trabajarRollos(db, Date.now() + 180_000)
  const id = R.rollosEntre(db, `llamada:${l.id}`)[0].id
  const g = (await G.listarGrabaciones(db)).find((x: any) => x.clave === `llamada:${l.id}`)!
  assert.deepEqual(g.rollos, [id])
  assert.ok(g.guarda.includes('audio en el Archivo'))
})

const puertoLibre = () => new Promise<number>((ok) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = (s.address() as net.AddressInfo).port; s.close(() => ok(p)) }) })

test('Por HTTP: el teléfono manda los dos lados de la llamada; repetir no duplica y un pedido roto es 422', { timeout: 60_000 }, async () => {
  const puerto = await puertoLibre(), base = `http://127.0.0.1:${puerto}`, ruta = path.join(dir, 'x.db')
  const env = { ...process.env, MASTRO_CLAVE: '', MASTRO_NUBE: '', MASTRO_REPO: '', NAN_API_KEY: '', TELEGRAM_BOT_TOKEN: '', MASTRO_CARGAS: path.join(dir, 'cargas'), MASTRO_ROLLOS: path.join(dir, 'http') }
  const srv = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', 'src/servidor.ts', '--db', ruta, '--puerto', String(puerto), '--sin-rutinas', '--sin-telegram'], { env, stdio: 'ignore' })
  const json = { 'content-type': 'application/json' }
  try {
    for (let i = 0; i < 150; i++) { if (await fetch(`${base}/version`).then((r) => r.ok, () => false)) break; await new Promise((ok) => setTimeout(ok, 200)) }
    const { codigo } = await (await fetch(`${base}/api/dispositivos/codigo`, { method: 'POST', headers: json, body: '{}' })).json()
    const v = await (await fetch(`${base}/api/dispositivo/vincular`, { method: 'POST', headers: json, body: JSON.stringify({ codigo, nombre: 'Prueba', plataforma: 'android' }) })).json()
    const h = { authorization: `Bearer ${v.token}` }
    await fetch(`${base}/api/dispositivo/rescate/cerrar`, { method: 'POST', headers: h, body: '{}' })
    const l = await (await fetch(`${base}/api/dispositivo/llamada`, { method: 'POST', headers: { ...h, ...json }, body: JSON.stringify({ que: 'empezar' }) })).json()
    const en = Date.now() - 10_000
    const subir = (q: string, cuerpo = audio) => fetch(`${base}/api/dispositivo/llamada/audio?${q}`, { method: 'POST', headers: { ...h, 'content-type': 'audio/wav' }, body: new Uint8Array(cuerpo) })
    assert.equal((await subir(`id=${l.id}&pista=el&desde=${en}`)).status, 201)
    assert.equal((await subir(`id=${l.id}&pista=agente&desde=${en + 3000}`)).status, 201)
    assert.equal((await subir(`id=${l.id}&pista=el&desde=${en}`)).status, 200, 'el reintento no duplica')
    assert.equal((await subir(`id=${l.id}&pista=otro&desde=${en}`)).status, 422)
    assert.equal((await subir(`id=99999&pista=el&desde=${en}`)).status, 422)
    assert.equal((await fetch(`${base}/api/dispositivo/llamada/audio?id=${l.id}&pista=el&desde=${en}`, { method: 'POST', body: 'x' })).status, 401)
  } finally { srv.kill(); await new Promise((ok) => srv.once('exit', ok)) }
  const db = abrir(ruta)
  assert.deepEqual(trozos(db).map((x) => x.pista), ['el', 'agente'])
  db.close()
})
