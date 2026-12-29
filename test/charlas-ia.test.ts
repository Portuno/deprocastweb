import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'charlas-'))
process.env.MASTRO_ADJUNTOS = dir
const { abrir } = await import('../src/db.ts')
const { leerPieza } = await import('../src/corpus.ts')
const { wavDePcm } = await import('../src/llamadas-vivo.ts')
const C = await import('../src/charlas-ia.ts')
const { buscarAudios, _probarQuema } = await import('../src/quema.ts')
const { vincularAdjunto } = await import('../src/google/drive.ts')
after(() => fs.rmSync(dir, { recursive: true, force: true }))

const SR = 16000
type Dicho = { en: number; texto: string; f0?: number }
/** Una pista: suena (con armónicos) solo donde se dice algo; cada palabra dura 0,4 s. */
function pista(seg: number, dichos: Dicho[]): Buffer {
  const x = new Int16Array(seg * SR)
  for (const d of dichos) {
    const n = d.texto.split(' ').length * 0.4 * SR
    for (let i = 0; i < n; i++) { const t = i / SR; let v = 0; for (let h = 1; h <= 8; h++) v += Math.sin(2 * Math.PI * (d.f0 ?? 120) * h * t) / h; x[Math.floor(d.en * SR) + i] = v * 5000 }
  }
  return wavDePcm(Buffer.from(x.buffer), SR)
}
const palabrasDe = (ds: Dicho[]) => ds.flatMap((d) => d.texto.split(' ').map((w, i) => ({ start: d.en + i * 0.4, end: d.en + (i + 1) * 0.4, word: ` ${w}` })))
const sha = (b: Buffer) => crypto.createHash('sha256').update(b).digest('hex')
const texto = (db: any, id: number | null) => (id ? leerPieza(db, id)! : null)

let n = 0
/** Una charla entera: lo que suena en cada pista y lo que Whisper dice que oyó (más lo que inventa). */
async function charla(db: any, ia: string, mic: Dicho[], sis: Dicho[], inventa: Dicho[] = []) {
  const avisos: string[] = [], pedidos: string[] = []
  C._probarCharlas({
    transcribir: async (_, __, nombre) => { pedidos.push(nombre); return { palabras: palabrasDe(nombre.startsWith('mic') ? [...mic, ...inventa].sort((a, b) => a.en - b.en) : sis) } },
    avisar: async (_, t) => { avisos.push(t) },
  })
  const c = C.crearCharla(db, { clave: `prueba-000${++n}`, inicio: Date.now() - 60_000, fin: Date.now(), ia, para: 'pensar el plan', espero: 'que me contradiga' })
  const a = pista(40, mic), b = pista(40, sis)
  await C.recibirPista(db, c.id, 'microfono', a, sha(a))
  assert.equal(C.leerCharla(db, c.id).estado, 'subiendo', 'con una sola pista todavía no')
  await C.recibirPista(db, c.id, 'sistema', b, sha(b))
  await C.procesarCharlas(db)
  return { c: C.leerCharla(db, c.id), avisos, pedidos, a, b }
}
const EL: Dicho[] = [{ en: 1, texto: 'Quiero ordenar la semana antes del viernes.' }, { en: 20, texto: 'Eso no me convence para nada.' }]
const IA: Dicho[] = [{ en: 8, texto: 'Te propongo empezar por el presupuesto pendiente.' }, { en: 28, texto: 'Entonces movamos la reunión del jueves.' }]

test('dos pistas: lo suyo y lo de la IA quedan en piezas distintas, con la ficha y el audio intacto', async () => {
  const db = abrir(':memory:')
  const { c, avisos, a, b } = await charla(db, 'Claude', EL, IA)
  assert.equal(c.estado, 'lista', c.error ?? '')
  assert.deepEqual(c.turnos.map((t) => t.quien), ['el', 'ia', 'el', 'ia'])
  assert.deepEqual([c.ia, c.para, c.espero, c.sinIdentificar, c.voces], ['Claude', 'pensar el plan', 'que me contradiga', false, { A: 'Claude' }])
  const suya = texto(db, c.piezaSuya)!, deIa = texto(db, c.piezaIa)!
  assert.deepEqual([suya.nivel, deIa.nivel, deIa.autor], ['propia', 'generada', 'Claude'])
  assert.match(suya.contenido, /ordenar la semana[\s\S]*no me convence/)
  assert.doesNotMatch(suya.contenido, /presupuesto|jueves/)
  assert.match(deIa.contenido, /Claude\] Te propongo/)
  assert.doesNotMatch(deIa.contenido, /convence/)
  assert.ok(fs.readFileSync(path.join(dir, path.basename(c.audios.microfono!.url))).equals(a))
  assert.ok(fs.readFileSync(path.join(dir, path.basename(c.audios.sistema!.url))).equals(b))
  assert.deepEqual(avisos, [])
})

test('lo que Whisper inventa donde el micrófono calla no queda como suyo; una pista muda ni se transcribe', async () => {
  const db = abrir(':memory:')
  const { c } = await charla(db, 'Claude', EL, IA, [{ en: 10, texto: 'Gracias por ver el video.' }])
  assert.doesNotMatch(texto(db, c.piezaSuya)!.contenido, /Gracias/)
  const muda = await charla(db, 'Claude', [], IA)
  assert.deepEqual(muda.pedidos, ['sistema-0.wav'])
  assert.equal(muda.c.piezaSuya, null)
})

test('con parlantes, la IA que se cuela en el micrófono no queda como dicha por él', async () => {
  const db = abrir(':memory:')
  const eco = IA.map((d) => ({ ...d, en: d.en + 0.1 }))
  const { c } = await charla(db, 'Claude', [EL[0], eco[0], EL[1], eco[1]], IA)
  assert.deepEqual(c.turnos.map((t) => t.quien), ['el', 'ia', 'el', 'ia'])
  assert.doesNotMatch(texto(db, c.piezaSuya)!.contenido, /presupuesto|jueves/)
  // Repetir una palabra de la IA después de que terminó es suyo.
  const sis = [{ start: 8, end: 8.4, word: 'Barcelona' }]
  assert.equal(C.esEco({ desde: 8.1, hasta: 8.5, texto: 'Barcelona' }, sis), true)
  assert.equal(C.esEco({ desde: 9.5, hasta: 9.9, texto: '¿Barcelona?' }, sis), false)
})

test('más de una IA: sin identificar hasta que él lo dice, y al decirlo se corrigen las piezas', async () => {
  const db = abrir(':memory:')
  const dos: Dicho[] = [{ en: 6, texto: 'Hola, yo diría que conviene esperar.', f0: 110 }, { en: 10, texto: 'No estoy de acuerdo con esa idea.', f0: 230 }, { en: 14, texto: 'Bueno, veamos los números de nuevo.', f0: 110 }, { en: 28, texto: 'Los números dicen otra cosa distinta.', f0: 230 }]
  const { c, avisos } = await charla(db, 'Claude', EL, dos)
  assert.deepEqual(c.voces, { A: null, B: null }, 'aunque él haya dicho una, se oyen dos: no se adivina')
  assert.equal(c.sinIdentificar, true)
  assert.match(avisos[0], /más de una IA/)
  assert.match(texto(db, c.piezaIa)!.contenido, /IA sin identificar/)
  assert.doesNotMatch(texto(db, c.piezaIa)!.contenido, /Claude/)
  const v = c.turnos.find((t) => /esperar/.test(t.texto))!.voz!
  const r = await C.identificarVoces(db, c.id, { [v]: 'Claude', [v === 'A' ? 'B' : 'A']: 'Gemini' })
  assert.equal(r.sinIdentificar, false)
  assert.match(texto(db, r.piezaIa)!.contenido, /Claude\] Hola[\s\S]*Gemini\] No estoy/)
  assert.equal(r.piezaIa, c.piezaIa, 'la misma pieza')

  const dichas = await charla(db, 'Claude y Gemini', EL, IA)
  assert.equal(dichas.c.sinIdentificar, true, 'si dijo dos y suena una, tampoco se elige')
  assert.equal((await charla(db, '', EL, IA)).c.sinIdentificar, true)
})

test('al corregir un turno, lo del sistema nunca pasa a ser suyo', async () => {
  const db = abrir(':memory:')
  const { c } = await charla(db, 'Claude', EL, IA)
  await assert.rejects(C.corregirTurno(db, c.id, 1, 'el'), /no puede quedar como tuyo/)
  const r = await C.corregirTurno(db, c.id, 3, 'B')
  assert.deepEqual([r.voces, r.sinIdentificar], [{ A: 'Claude', B: null }, true])
  const s = await C.corregirTurno(db, c.id, 0, 'otro')
  assert.doesNotMatch(texto(db, s.piezaSuya)!.contenido, /ordenar/)
  const t = await C.corregirTurno(db, c.id, 2, 'otro')
  assert.equal(t.piezaSuya, null, 'sin nada suyo, no queda pieza suya')
})

test('subir: la misma clave es la misma charla, un audio cambiado no entra y el original no se pisa', async () => {
  const db = abrir(':memory:')
  const { c, a } = await charla(db, 'Claude', EL, IA)
  await C.recibirPista(db, c.id, 'microfono', a, sha(a))
  await assert.rejects(C.recibirPista(db, c.id, 'microfono', a, sha(Buffer.from('x'))), /distinto/)
  const otra = pista(5, EL.slice(0, 1))
  await assert.rejects(C.recibirPista(db, c.id, 'microfono', otra, sha(otra)), /no se pisa/)
  const f = { clave: 'misma-clave', inicio: 1000, fin: 2000, ia: 'Claude' }
  assert.equal(C.crearCharla(db, f).id, C.crearCharla(db, f).id)
})

test('un fallo queda dicho y se reintenta; borrar se lleva todo', async () => {
  const db = abrir(':memory:')
  const { c } = await charla(db, 'Claude', EL, IA)
  db.prepare(`UPDATE charlas_ia SET estado = 'procesando' WHERE id = ?`).run(c.id)
  C._probarCharlas({ transcribir: async () => { throw new Error('Whisper 500') } })
  await C.procesarCharlas(db)
  assert.deepEqual([C.leerCharla(db, c.id).estado, C.leerCharla(db, c.id).error], ['fallo', 'Whisper 500'])
  const r = await C.borrarCharla(db, c.id)
  assert.deepEqual(r.fallo, [])
  assert.equal(leerPieza(db, c.piezaSuya!), null)
  assert.equal(leerPieza(db, c.piezaIa!), null)
  assert.equal(fs.existsSync(path.join(dir, path.basename(c.audios.sistema!.url))), false)
  assert.throws(() => C.leerCharla(db, c.id), /no existe/)
})

test('la quema nocturna no vuelve a procesar una pista de Drive, ni cuando ya salió de la cola', async () => {
  const db = abrir(':memory:')
  vincularAdjunto(db, 'charla-1-sistema-abc.flac', 1)
  db.prepare(`UPDATE adjuntos_drive SET file_id = 'deLaIa' WHERE archivo = 'charla-1-sistema-abc.flac'`).run()
  const a = (id: string) => ({ id, nombre: `${id}.flac`, mime: 'audio/flac', tamano: 1, modificado: null, link: null, carpeta: null })
  _probarQuema({ listar: async () => [a('deLaIa'), a('suyo')] })
  assert.equal(await buscarAudios(db), 1)
  _probarQuema(null)
})
