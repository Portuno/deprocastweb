import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

// Fragua #459, #458, #457 y #460: su voz, las voces de los agentes, las llamadas en vivo y las marcas.
process.env.MASTRO_ADJUNTOS ??= fs.mkdtempSync(path.join(os.tmpdir(), 'mastro-voz-'))
process.env.TZ = 'Europe/Madrid'
process.env.NAN_API_KEY = 'test'
const { abrir } = await import('../src/db.ts')
const d = await import('../src/dispositivos.ts')
const VP = await import('../src/voz-propia.ts')
const V = await import('../src/voces-agentes.ts')
const L = await import('../src/llamadas-vivo.ts')
const voz_ = await import('../src/voz.ts')
const { diarioDelDia } = await import('../src/diario-dia.ts')

const T = new Date(2026, 11, 18, 11).getTime()
const sr = 16000

/** Una voz sintética: fundamental con armónicos filtrados por dos formantes, sílabas y algo de jitter. */
function voz(f0: number, f1: number, f2: number, seg: number, semilla: number): Float32Array {
  let s = semilla
  const azar = () => ((s = (s * 16807) % 2147483647) / 2147483647)
  const n = sr * seg, x = new Float32Array(n)
  let fase = 0
  for (let i = 0; i < n; i++) {
    const t = i / sr
    const f = f0 * (1 + 0.03 * Math.sin(2 * Math.PI * 0.7 * t) + 0.01 * (azar() - 0.5))
    fase += (2 * Math.PI * f) / sr
    let v = 0
    for (let k = 1; k * f0 < 4000; k++) {
      const fk = k * f0
      v += (Math.exp(-((fk - f1) ** 2) / (2 * 120 ** 2)) + 0.7 * Math.exp(-((fk - f2) ** 2) / (2 * 180 ** 2)) + 0.05) * Math.sin(k * fase) / k ** 0.3
    }
    x[i] = 0.1 * v * (0.4 + 0.6 * Math.max(0, Math.sin(2 * Math.PI * 4.3 * t))) + 0.002 * (azar() - 0.5)
  }
  return x
}
/** Un WAV float32 mono (como los que graba la app). */
function wav(x: Float32Array): Buffer {
  const b = Buffer.alloc(44 + x.length * 4)
  b.write('RIFF', 0); b.writeUInt32LE(36 + x.length * 4, 4); b.write('WAVE', 8); b.write('fmt ', 12)
  b.writeUInt32LE(16, 16); b.writeUInt16LE(3, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(sr, 24); b.writeUInt32LE(sr * 4, 28); b.writeUInt16LE(4, 32); b.writeUInt16LE(32, 34)
  b.write('data', 36); b.writeUInt32LE(x.length * 4, 40)
  for (let i = 0; i < x.length; i++) b.writeFloatLE(x[i], 44 + i * 4)
  return b
}


test('#459: enseña su voz con frases (queda la huella, no el audio) y marca cada tramo como suyo o no', async () => {
  const db = abrir(':memory:')
  assert.deepEqual(VP.estadoVozPropia(db), { sabe: false, frases: 0, en: null })
  assert.deepEqual(VP.esEl(db, [1, 2, 3]), { es: null, parecido: null }, 'sin huella enseñada no se sabe')
  const r = VP.ensenarVoz(db, [wav(voz(110, 650, 1100, 3, 1)), wav(voz(111, 660, 1090, 3, 2))].map((b) => new Uint8Array(b)), { ahora: T })
  assert.equal(r.frases, 2)
  VP.ensenarVoz(db, [new Uint8Array(wav(voz(109, 645, 1110, 3, 3)))], { sumar: true, ahora: T })
  assert.equal(VP.estadoVozPropia(db).frases, 3)
  assert.ok(!('huella' in VP.estadoVozPropia(db)), 'la app nunca ve la huella')
  assert.throws(() => VP.ensenarVoz(db, [new Uint8Array(wav(new Float32Array(sr)))]), /voz suficiente/)

  const yo = VP.esEl(db, VP.huellaDeWav(new Uint8Array(wav(voz(112, 640, 1150, 4, 9)))))
  const otro = VP.esEl(db, VP.huellaDeWav(new Uint8Array(wav(voz(210, 400, 2300, 4, 3)))))
  assert.equal(yo.es, true, `él: ${yo.parecido}`)
  assert.equal(otro.es, false, `otro: ${otro.parecido}`)

  d._probarDispositivos({ transcribir: async () => 'una idea que pensé caminando' })
  const { codigo } = d.crearCodigo(db, T)
  const { dispositivo } = d.vincular(db, { codigo }, T)
  const ajeno = await d.recibirVoz(db, dispositivo, wav(voz(210, 400, 2300, 4, 3)), 'voz.wav', { modo: 'pasivo', inicio: T }, T)
  assert.equal(ajeno.destino, 'ajeno')
  assert.equal(ajeno.esEl, false)
  assert.equal((db.prepare(`SELECT COUNT(*) AS n FROM corpus WHERE fuente = 'operador'`).get() as { n: number }).n, 0, 'lo de otro no entra como pieza suya')
  const suyo = await d.recibirVoz(db, dispositivo, wav(voz(112, 640, 1150, 4, 9)), 'voz.wav', { modo: 'pasivo', inicio: T + 60_000, db: -32, dbMax: -18, piso: -61 }, T + 60_000)
  assert.equal(suyo.destino, 'nota')
  assert.equal(suyo.esEl, true)
  const meta = JSON.parse((db.prepare('SELECT meta FROM corpus WHERE id = ?').get(suyo.piezaId!) as { meta: string }).meta)
  assert.equal(meta.voz.esEl, true)
  assert.equal(meta.voz.dbMax, -18, 'el nivel real del tramo queda en la pieza (#460)')

  VP.olvidarVozPropia(db)
  assert.equal(VP.estadoVozPropia(db).sabe, false)
})

test('#457: «silencio» en una llamada para al agente y no va al chat', async () => {
  const db = abrir(':memory:')
  d._probarDispositivos({ transcribir: async () => 'Silencio, por favor.' })
  const { codigo } = d.crearCodigo(db, T)
  const { dispositivo } = d.vincular(db, { codigo }, T)
  const r = await d.recibirVoz(db, dispositivo, wav(voz(110, 650, 1100, 2, 1)), 'voz.wav', { modo: 'dictado', inicio: T, llamada: 1 }, T)
  assert.equal(r.destino, 'silencio')
  assert.ok(d.esSilencio('pará'))
  assert.ok(!d.esSilencio('silencio en la biblioteca es lo que pido'))
})

test('#457 y #460: la llamada queda con inicio, fin, cortes y su pieza; las marcas, en el Diario', async () => {
  const db = abrir(':memory:')
  const l = L.empezarLlamada(db, 1, 'mastropiero', T)
  assert.equal(l.retomada, false)
  const conv = Number(db.prepare(`INSERT INTO conversaciones (con, modo, titulo, creada_en, actualizada_en) VALUES ('mastropiero', 'chat', 'Hoy', ?, ?)`).run(T, T).lastInsertRowid)
  const msj = (rol: string, texto: string, en: number) => db.prepare('INSERT INTO mensajes (conversacion_id, rol, texto, en) VALUES (?, ?, ?, ?)').run(conv, rol, texto, en)
  msj('operador', 'Quiero pensar el guion del corto', T + 10_000)
  msj('asistente', 'Arrancá por la escena final [#12].', T + 20_000)
  const fin = await L.terminarLlamada(db, l.id, T + 5 * 60_000)
  assert.equal(fin.minutos, 5)
  assert.equal(fin.turnos, 1)
  const pieza = db.prepare('SELECT titulo, contenido, fuente FROM corpus WHERE id = ?').get(fin.piezaId) as { titulo: string; contenido: string; fuente: string }
  assert.equal(pieza.fuente, 'operador')
  assert.match(pieza.titulo, /^Llamada con Mastropiero .* 5 min$/)
  assert.match(pieza.contenido, /Él\*\*: Quiero pensar el guion/)
  assert.match(pieza.contenido, /Mastropiero\*\*: Arrancá por la escena final/)

  const otra = L.empezarLlamada(db, 1, 'mastropiero', T + 8 * 60_000)
  assert.equal(otra.id, l.id, 'cortar y retomar enseguida sigue la misma llamada')
  assert.equal(otra.retomada, true)
  assert.equal(otra.cortes, 1)
  const fin2 = await L.terminarLlamada(db, l.id, T + 12 * 60_000)
  assert.equal(fin2.piezaId, fin.piezaId, 'la misma pieza, actualizada')
  assert.notEqual(L.empezarLlamada(db, 1, 'mastropiero', T + 60 * 60_000).id, l.id, 'pasado un rato es otra')

  const m = L.marcar(db, 1, { en: T + 3 * 60_000, nota: '  la idea del final  ' }, T + 3 * 60_000)
  assert.equal(m.nota, 'la idea del final')
  const dia = await diarioDelDia(db, '2026-12-18', { agenda: false })
  const ll = dia.momentos.find((x) => x.clave === `llamada_vivo:${l.id}`)!
  assert.equal(ll.tipo, 'llamada')
  assert.match(ll.sub!, /^11:00–11:12 · 12 min · 1 corte$/)
  assert.equal(dia.momentos.find((x) => x.tipo === 'marca')?.titulo, 'la idea del final')
})

test('#458: cada agente con su voz, guardada en la nube; la nube y las citas la respetan', async () => {
  const db = abrir(':memory:')
  const ts = await V.tarjetas(db, T)
  assert.equal(ts[0].clave, 'mastropiero')
  for (const k of ['nombre', 'para', 'input', 'proceso', 'output', 'hoy'] as const) assert.ok(ts[0][k], k)
  assert.equal(ts[0].voz.idioma, 'es-AR')
  await assert.rejects(V.asignarVoz(db, 'nadie', {}), /No conozco/)
  await assert.rejects(V.asignarVoz(db, 'mastropiero', { nube: 'robot' }), /No hay una voz/)
  const v = await V.asignarVoz(db, 'mastropiero', { telefono: 'es-us-x-esd-local', nube: 'em_alex', velocidad: 5, citas: true })
  assert.deepEqual(v, { telefono: 'es-us-x-esd-local', nube: 'em_alex', velocidad: 2, tono: 1, idioma: 'es-AR', citas: true })
  assert.equal((await V.asignarVoz(db, 'mastropiero', { tono: 0.8 })).nube, 'em_alex', 'lo que no viene queda como estaba')
  assert.equal(voz_.vozDeMastropiero(db), 'em_alex')
  assert.equal(voz_.paraDecir('Mirá esto [#12].', true), 'Mirá esto (pieza 12).')
  assert.equal(voz_.paraDecir('Mirá esto [#12].'), 'Mirá esto .')
})
