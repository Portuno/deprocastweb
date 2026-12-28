import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

// Fragua #395 y #431: en una nota de voz, de quién es cada frase por el sonido. Solo lo suyo queda como suyo.
process.env.MASTRO_CARGAS = fs.mkdtempSync(path.join(os.tmpdir(), 'mastro-vn-'))
process.env.MASTRO_ADJUNTOS ??= fs.mkdtempSync(path.join(os.tmpdir(), 'mastro-vna-'))
const { abrir } = await import('../src/db.ts')
const { _probarModelo } = await import('../src/modelo.ts')
const { _probarEscriba } = await import('../src/chat/index.ts')
const { _probarTelegram, procesarActualizacion, reintentarAudios } = await import('../src/telegram.ts')
const { vocesDeNota } = await import('../src/tandas.ts')
const VP = await import('../src/voz-propia.ts')
const VN = await import('../src/voces-nota.ts')
const H = await import('../src/hablantes.ts')
const { asegurarEntidad } = await import('../src/personajes.ts').then(async (m: any) => (m.asegurarEntidad ? m : await import('../src/entidades.ts'))) as any
_probarEscriba(async () => [])

const sr = 16000
type Voz = [number, number, number]
const EL: Voz = [110, 650, 1100], ANA: Voz = [210, 400, 2300], BETO: Voz = [150, 900, 3000]
/** Una voz sintética: fundamental con armónicos filtrados por dos formantes. */
function voz([f0, f1, f2]: Voz, seg: number, semilla: number): Float32Array {
  let s = semilla
  const azar = () => ((s = (s * 16807) % 2147483647) / 2147483647)
  const x = new Float32Array(Math.round(sr * seg))
  let fase = 0
  for (let i = 0; i < x.length; i++) {
    const t = i / sr, f = f0 * (1 + 0.03 * Math.sin(2 * Math.PI * 0.7 * t) + 0.01 * (azar() - 0.5))
    fase += (2 * Math.PI * f) / sr
    let v = 0
    for (let k = 1; k * f0 < 4000; k++) { const fk = k * f0; v += (Math.exp(-((fk - f1) ** 2) / 28800) + 0.7 * Math.exp(-((fk - f2) ** 2) / 64800) + 0.05) * Math.sin(k * fase) / k ** 0.3 }
    x[i] = 0.1 * v * (0.4 + 0.6 * Math.max(0, Math.sin(2 * Math.PI * 4.3 * t))) + 0.002 * (azar() - 0.5)
  }
  return x
}
function wav(x: Float32Array): Buffer {
  const b = Buffer.alloc(44 + x.length * 2)
  b.write('RIFF', 0); b.writeUInt32LE(36 + x.length * 2, 4); b.write('WAVE', 8); b.write('fmt ', 12)
  b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(sr, 24); b.writeUInt32LE(sr * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34)
  b.write('data', 36); b.writeUInt32LE(x.length * 2, 40)
  x.forEach((v, i) => b.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(v * 32767))), 44 + i * 2))
  return b
}
/** Una grabación: cada quien dice su frase, tres segundos cada una, con medio segundo entre medio. */
function grabacion(partes: [Voz, string][]) {
  const x = new Float32Array(sr * 3.5 * partes.length)
  const palabras = partes.flatMap(([v, texto], i) => {
    x.set(voz(v, 3, i + 5), sr * 3.5 * i)
    const ws = texto.split(' ')
    return ws.map((w, k) => ({ start: i * 3.5 + (3 * k) / ws.length, end: i * 3.5 + (3 * (k + 1)) / ws.length, word: ` ${w}` }))
  })
  return { audio: wav(x), palabras, texto: partes.map((p) => p[1]).join(' ') }
}
const ensenar = (db: any) => VP.ensenarVoz(db, [1, 2, 3].map((i) => new Uint8Array(wav(voz(EL, 3, i)))))
const vinculada = (db: any, nombre: string, v: Voz) => H.vincularHablante(db, H.identificar(db, VP.huellaDeWav(new Uint8Array(wav(voz(v, 4, 21))))!).hablante.id, asegurarEntidad(db, { tipo: 'persona', nombre, origenId: `t:${nombre}` }))
const modeloCaido = () => _probarModelo(async () => { throw new Error('sin modelo') })

function chat(g: ReturnType<typeof grabacion>) {
  const vistos: string[] = []
  _probarModelo(async (_l: any, o: any) => {
    if (/frases numeradas/.test(String(o.mensajes[0].content))) throw new Error('sin modelo')
    vistos.push(String(o.mensajes.at(-1).content))
    return { texto: 'Dale.', llamadas: [], razonamiento: null, modelo: 'falso', tokens: 1 }
  })
  _probarTelegram({
    pedir: async () => ({ ok: true, result: { message_id: 1 } }), hablar: async () => Buffer.from('x'), mandarArchivo: async () => ({ ok: true }),
    separarNota: async (db: any, t: string, o: any) => vocesDeNota(db, t, o),
    bajar: async () => ({ datos: g.audio, nombre: 'voz.wav' }), transcribir: async () => ({ texto: g.texto, palabras: g.palabras }),
  } as any)
  process.env.TELEGRAM_BOT_TOKEN = 'falso'
  process.env.TELEGRAM_CHAT_ID = '42'
  return { vistos, nota: (id: string, extra: any = {}) => ({ message: { chat: { id: 42 }, message_id: 1, voice: { file_id: id, file_unique_id: id, duration: 14 }, ...extra } }) }
}

test('Fragua #395: cada frase se marca por el sonido; sin huella enseñada no opina', async () => {
  const db = abrir(':memory:')
  const g = grabacion([[EL, 'Tengo que cerrar el presupuesto.'], [ANA, 'Yo mañana viajo a Roma.'], [EL, 'Después te llamo por eso.'], [ANA, 'Bueno, dale, avisame.']])
  assert.equal(await VN.oirNota(db, g.audio, g.palabras), null)
  ensenar(db)
  const o = (await VN.oirNota(db, g.audio, g.palabras))!
  assert.deepEqual(o.marcas, ['el', 'otro', 'el', 'otro'])
  assert.deepEqual([o.hayOtro, o.ajena, o.quienes[1]], [true, false, null], 'a quien él no vinculó no se le pone nombre')
  assert.equal((db.prepare('SELECT COUNT(*) AS n FROM voz_hablantes').get() as any).n, 0, 'ni se lo registra')
  const solo = grabacion([[EL, 'Una idea para la semana.'], [EL, 'Y otra para el mes.']])
  assert.deepEqual((await VN.oirNota(db, solo.audio, solo.palabras))!.marcas, ['el', 'el'])
})

test('Fragua #395 y #431: si el modelo le atribuye a él lo que suena a otro, manda el sonido; y el conocido va con su nombre', async () => {
  const db = abrir(':memory:')
  ensenar(db)
  vinculada(db, 'Ana Prueba', ANA)
  vinculada(db, 'Beto Prueba', BETO)
  const g = grabacion([[EL, 'Tengo que cerrar el presupuesto.'], [ANA, 'Yo mañana viajo a Roma.'], [EL, 'Después te llamo por eso.'], [ANA, 'Vendí el auto ayer.']])
  const oida = (await VN.oirNota(db, g.audio, g.palabras))!
  let vio = ''
  _probarModelo(async (_l: any, o: any) => { vio = String(o.mensajes.at(-1).content); return { texto: JSON.stringify({ voces: 2, operador: 'B', nombres: {}, fondo: [], frases: ['A', 'B', 'A', 'A'] }), llamadas: [], razonamiento: null, modelo: 'f', tokens: 1 } })
  const r = (await vocesDeNota(db, g.texto, { palabras: g.palabras, oida }))!
  assert.match(vio, /\[1\] \(es su voz\)[\s\S]*\[2\] \(no es su voz: suena a Ana Prueba\)/)
  assert.equal(r.suyo, 'Tengo que cerrar el presupuesto.\nDespués te llamo por eso.')
  assert.match(r.contenido, /\[Ana Prueba\] Yo mañana viajo a Roma\.[\s\S]*\[¿\?\] Vendí el auto ayer\./)
  // Con el modelo caído alcanza con el sonido.
  modeloCaido()
  assert.equal((await vocesDeNota(db, g.texto, { palabras: g.palabras, oida }))!.suyo, r.suyo)
})

test('Fragua #395: una nota corta con otra persona: al chat llega solo lo suyo; una de otro no es suya', async () => {
  const db = abrir(':memory:')
  ensenar(db)
  const g = grabacion([[EL, 'Tengo que cerrar el presupuesto.'], [ANA, 'Yo mañana viajo a Roma.'], [EL, 'Después te llamo por eso.']])
  const { vistos, nota } = chat(g)
  await procesarActualizacion(db, nota('mixta'))
  const turno = vistos.find((v) => /cerrar el presupuesto/.test(v))!
  assert.match(turno, /había otras voces: abajo va solo lo que dijo él/)
  assert.doesNotMatch(turno, /Roma/)
  const b = chat(grabacion([[ANA, 'Yo mañana viajo a Roma.'], [ANA, 'Vuelvo el domingo a la noche.']]))
  await procesarActualizacion(db, b.nota('ajena'))
  assert.match(b.vistos.find((v) => /Roma/.test(v))!, /NO es su voz/)
  assert.equal((db.prepare(`SELECT COUNT(*) AS n FROM corpus WHERE nivel = 'propia' AND contenido LIKE '%Roma%'`).get() as any).n, 0)
  // Él solo: igual que siempre, sin marcas.
  const c = chat(grabacion([[EL, 'Una idea para la semana.'], [EL, 'Y otra para el mes.']]))
  await procesarActualizacion(db, c.nota('sola'))
  assert.ok(c.vistos.some((v) => /Una idea para la semana\. Y otra para el mes\./.test(v) && !/otras voces/.test(v)))
})

test('Fragua #431: un audio reenviado sin nombre se reconoce si la voz es de alguien que él ya vinculó', async () => {
  const db = abrir(':memory:')
  vinculada(db, 'Ana Prueba', ANA)
  const { vistos, nota } = chat(grabacion([[ANA, 'Yo mañana viajo a Roma.'], [ANA, 'Vuelvo el domingo a la noche.']]))
  await procesarActualizacion(db, nota('reenviado', { forward_date: 1 }))
  assert.match(vistos.find((v) => /Roma/.test(v))!, /reenviado de Ana Prueba/)
  const p = db.prepare(`SELECT titulo, nivel, json_extract(meta, '$.persona_id') AS persona FROM corpus WHERE fuente = 'voz-reenviada'`).get() as any
  assert.match(p.titulo, /^Audio de Ana Prueba/)
  assert.equal(p.nivel, 'primaria')
  assert.ok(p.persona)
})

test('Fragua #395: una nota que falló y se reintenta también separa las voces', async () => {
  const db = abrir(':memory:')
  ensenar(db)
  const g = grabacion([[EL, 'Tengo que cerrar el presupuesto.'], [ANA, 'Yo mañana viajo a Roma.'], [EL, 'Después te llamo por eso.']])
  const { nota } = chat(g)
  _probarTelegram({ transcribir: async () => { throw new Error('Whisper 503') } })
  await procesarActualizacion(db, nota('cola'))
  _probarTelegram({ transcribir: async () => ({ texto: g.texto, palabras: g.palabras }) })
  assert.equal(await reintentarAudios(db), 1)
  const p = db.prepare(`SELECT contenido FROM corpus WHERE origen_id = 'telegram-voz:cola'`).get() as any
  assert.match(p.contenido, /\] Tengo que cerrar el presupuesto\.\n\[Voz B\] Yo mañana viajo a Roma\./)
})
