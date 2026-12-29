import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'

// El sonido en bruto en tandas de 80 minutos, con su metadata: qué se dijo, quién, en qué segundo y qué siente.
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mastro-rollos-'))
process.env.MASTRO_ROLLOS = path.join(tmp, 'rollos')
process.env.MASTRO_ADJUNTOS = path.join(tmp, 'adjuntos')
const { abrir } = await import('../src/db.ts')
const { _probarModelo } = await import('../src/modelo.ts')
const R = await import('../src/rollos.ts')
const D = await import('../src/rollos-documento.ts')
const O = await import('../src/rollos-oido.ts')
const L = await import('../src/rollos-lectura.ts')
const E = await import('../src/rueda-emociones.ts')
const G = await import('../src/grabacion.ts')
const LV = await import('../src/llamadas-vivo.ts')
const VP = await import('../src/voz-propia.ts')

const SR = 16000, MIN = 60_000, T0 = new Date('2027-01-05T10:00:00').getTime()
type Timbre = [number, number, number]
const EL: Timbre = [110, 650, 1100], ANA: Timbre = [210, 400, 2300]
/** Una voz sintética: una fundamental con armónicos y dos formantes. */
function voz([f0, f1, f2]: Timbre, seg: number, semilla = 5): Float32Array {
  let s = semilla
  const azar = () => ((s = (s * 16807) % 2147483647) / 2147483647)
  const x = new Float32Array(Math.round(SR * seg))
  let fase = 0
  for (let i = 0; i < x.length; i++) {
    const t = i / SR, f = f0 * (1 + 0.03 * Math.sin(2 * Math.PI * 0.7 * t) + 0.01 * (azar() - 0.5))
    fase += (2 * Math.PI * f) / SR
    let v = 0
    for (let k = 1; k * f0 < 4000; k++) { const fk = k * f0; v += (Math.exp(-((fk - f1) ** 2) / 28800) + 0.7 * Math.exp(-((fk - f2) ** 2) / 64800) + 0.05) * Math.sin(k * fase) / k ** 0.3 }
    x[i] = 0.1 * v * (0.4 + 0.6 * Math.max(0, Math.sin(2 * Math.PI * 4.3 * t))) + 0.002 * (azar() - 0.5)
  }
  return x
}
const wav = (x: Float32Array) => LV.wavDePcm(Buffer.from(Int16Array.from(x, (v) => Math.max(-32768, Math.min(32767, Math.round(v * 32767)))).buffer), SR)
/** Un audio de `seg` segundos con cada pedazo en su lugar. */
function mezcla(seg: number, partes: [number, Float32Array][]) { const x = new Float32Array(SR * seg); for (const [en, p] of partes) x.set(p, Math.round(en * SR)); return x }
/** Un ogg como muestras, un arreglo por canal. */
function decodificar(ogg: Buffer, canales = 1): Float32Array[] {
  const r = spawnSync('ffmpeg', ['-loglevel', 'error', '-i', 'pipe:0', '-f', 's16le', '-ar', String(SR), 'pipe:1'], { input: ogg, maxBuffer: 1 << 28 })
  const m = new Int16Array(new Uint8Array(r.stdout).buffer)
  return Array.from({ length: canales }, (_, c) => Float32Array.from({ length: Math.floor(m.length / canales) }, (_, i) => m[i * canales + c] / 32768))
}
const nivelEn = (m: Float32Array, a: number, b: number) => O.nivel(m.subarray(Math.round(a * SR), Math.round(b * SR)))
const adjunto = (url: string | null) => fs.readFileSync(path.join(process.env.MASTRO_ADJUNTOS!, path.basename(url!)))
const palabrasDe = (texto: string, desde: number, dura: number) => texto.split(' ').map((w, k, ws) => ({ word: ` ${w}`, start: desde + (dura * k) / ws.length, end: desde + (dura * (k + 1)) / ws.length }))

let pedidos: string[] = []
/** El modelo: las emociones y las conversaciones que se le digan. */
function modelo(emociones: unknown, conversaciones: unknown) {
  pedidos = []
  _probarModelo(async (_l: any, o: any) => {
    const sistema = String(o.mensajes[0].content)
    pedidos.push(`${sistema}\n---\n${o.mensajes[1].content}`)
    return { texto: JSON.stringify(/rueda de las emociones/.test(sistema) ? emociones : conversaciones), llamadas: [], razonamiento: null, modelo: 'falso', tokens: 1 } as any
  })
}
const sinWhisper = () => R._probarRollos({ transcribir: async () => { throw new Error('no tenía que transcribir') } })

test('la rueda: seis primarias, y solo entran sus palabras, sin pasar de 100', () => {
  assert.deepEqual(E.PRIMARIAS, ['ira', 'asco', 'tristeza', 'felicidad', 'sorpresa', 'miedo'])
  assert.equal(E.PRIMARIAS.reduce((s, p) => s + Object.keys(E.RUEDA[p]).length, 0), 36)
  assert.deepEqual(E.enLaRueda('Frustradas'), { emocion: 'frustrado', primaria: 'ira' })
  assert.equal(E.enLaRueda('hambriento'), null)
  assert.deepEqual(E.limpiarEmociones({ frustrada: 90, curioso: 60, hambre: 50, alegre: 'mucho' }).map((e) => [e.emocion, e.primaria, e.pct]), [['frustrado', 'ira', 60], ['curioso', 'felicidad', 40]])
  const p = E.promediarEmociones([{ emociones: [{ emocion: 'alegre', primaria: 'felicidad', pct: 80 }], peso: 1 }, { emociones: [], peso: 3 }])
  assert.deepEqual([p[0].pct, E.neutro(p)], [20, 80])
})

test('las tandas: hasta 80 minutos, y una nueva después de 15 sin sonido', () => {
  const min = (a: number, b: number) => ({ desde: a * MIN, hasta: b * MIN })
  const seguido = Array.from({ length: 200 }, (_, i) => min(i, i + 1))
  assert.deepEqual(R.partirEnTandas(seguido).map((t) => t.length), [80, 80, 40])
  assert.deepEqual(R.partirEnTandas([min(31, 32), min(0, 1), min(14, 15)]).map((t) => t.length), [2, 1])
  assert.equal(R.partirEnTandas([min(0, 1), min(17, 18)]).length, 2)
  assert.equal(R.partirEnTandas([min(0, 1), min(17, 18)], R.TANDA_MS).length, 1, 'la escucha es casi toda huecos: no corta')
})

test('el oído: dónde hay habla, y qué más suena', () => {
  const ruido = (seg: number, a: number) => Float32Array.from({ length: SR * seg }, (_, i) => a * Math.sin(i * i * 0.37))
  const x = mezcla(30, [[2, voz(EL, 3)], [10, ruido(0.2, 0.8)], [15, ruido(8, 0.05)]])
  const cs = O.cuadros(x)
  const habla = O.tramosConHabla(cs)
  assert.ok(habla[0].desde > 1.5 && habla[0].desde < 2.1 && habla[0].hasta > 4.8 && habla[0].hasta < 5.6, JSON.stringify(habla))
  const s = O.sonidosDe(cs, [{ desde: 2, hasta: 5 }])
  assert.deepEqual(s.map((q) => [q.que, Math.round(q.desde)]), [['golpe', 10], ['ruido parejo', 15]])
  assert.deepEqual(O.juntarSonidos([1, 2, 3, 4].map((d) => ({ desde: d, hasta: d + 0.1, que: 'golpe', detalle: null }))).map((q) => [q.que, q.detalle]), [['golpes', '4']])
  assert.deepEqual(['[Música]', '♪♪', '(risas)', 'La música [alta] molesta'].map(O.sonidoEnTexto), ['música', 'música', 'risas', null])
})

test('una llamada: dos pistas en un audio, lo dicho en su segundo, el ánimo y los títulos', async () => {
  const db = abrir(':memory:')
  const l = LV.empezarLlamada(db, null, 'mastropiero', T0)
  const o = `llamada:${l.id}`
  // Él habla en el segundo 5; el agente, en el 70. Los pedazos llegan desordenados y uno se reintenta.
  const mic1 = wav(mezcla(60, [[5, voz(EL, 3)]])), mic2 = wav(new Float32Array(SR * 60)), ag = wav(voz(ANA, 4))
  await R.sumarTrozo(db, { origen: o, pista: 'agente', desde: T0 + 70_000, datos: ag, nombre: 'a.wav' }, T0 + 80_000)
  await R.sumarTrozo(db, { origen: o, pista: 'el', desde: T0 + 60_000, datos: mic2, nombre: 'a.wav' }, T0 + 121_000)
  assert.ok(await R.sumarTrozo(db, { origen: o, pista: 'el', desde: T0, datos: mic1, nombre: 'a.wav' }, T0 + 122_000))
  assert.equal(await R.sumarTrozo(db, { origen: o, pista: 'el', desde: T0, datos: mic1, nombre: 'a.wav' }, T0 + 123_000), null, 'un reintento no duplica')
  const mandados: number[] = []
  R._probarRollos({ transcribir: async (_db: any, a: Buffer) => {
    mandados.push((a.length - 44) / SR / 2)
    // Whisper oye el audio compacto: lo dicho empieza a los 0,25 s del margen.
    return { palabras: mandados.length === 1 ? palabrasDe('No puedo creer que otra vez se cayó el servidor.', 0.25, 3) : palabrasDe('Tranquilo, lo vemos juntos ahora.', 0.1, 3.5), segmentos: [] }
  } })
  modelo({ turnos: [{ n: 1, e: { frustrada: 60, agobiado: 20, hambriento: 90 } }, { n: 2, e: { pacífico: 90 } }] },
    { conversaciones: [{ desde: 1, hasta: 2, titulo: 'El servidor se cayó de nuevo', resumen: 'Se cayó y lo ven juntos.', indice: [{ n: 1, titulo: 'La caída' }, { n: 2, titulo: 'El plan' }] }], nombres: [] })
  assert.deepEqual(await R.trabajarRollos(db, T0 + 4 * MIN), [], 'todavía puede seguir: espera')
  const [id] = await R.trabajarRollos(db, T0 + 20 * MIN)
  const v = D.verRollo(db, id)
  assert.equal(v.estado, 'listo')
  assert.ok(mandados.every((s) => s < 6), `a Whisper va solo donde hay habla: ${mandados}`)
  assert.deepEqual(v.turnos.map((t) => [t.v, Math.round(t.d), t.t]), [['el', 5, 'No puedo creer que otra vez se cayó el servidor.'], ['agente', 70, 'Tranquilo, lo vemos juntos ahora.']])
  assert.deepEqual(v.turnos.map((t) => t.e.map((e) => `${e.emocion} ${e.pct}`)), [['frustrado 60', 'agobiado 20'], []], 'lo que no está en la rueda se cae, y el agente no siente')
  assert.deepEqual(v.voces.map((x) => x.rotulo), ['Mastropiero', 'Vos'])
  assert.equal(v.conversaciones[0].titulo, 'El servidor se cayó de nuevo')
  assert.deepEqual(v.conversaciones[0].indice, [], 'dos minutos no llevan índice')
  assert.deepEqual(v.sonidos.map((s) => [s.que, Math.round(s.desde), Math.round(s.hasta)]), [['silencio', 8, 70]])
  // El audio: él a la izquierda en el 5, el agente a la derecha en el 70, y nada cruzado.
  const [izq, der] = decodificar(adjunto(v.audio), 2)
  assert.equal(Math.round(izq.length / SR), 120)
  assert.ok(nivelEn(izq, 5.2, 7.8) > -35 && nivelEn(der, 5.2, 7.8) < -60)
  assert.ok(nivelEn(der, 70.2, 73.8) > -35 && nivelEn(izq, 70.2, 73.8) < -60)
  // Al Archivo, el audio y el documento; los trozos ya no ocupan lugar.
  const g = db.prepare(`SELECT clave, tipo, origen, titulo, texto FROM generados ORDER BY clave`).all() as any[]
  assert.deepEqual(g.map((x) => [x.clave, x.tipo, x.origen]), [[`rollo:${id}`, 'audio', 'llamada'], [`rollo:${id}:doc`, 'documento', 'llamada']])
  assert.match(g[0].titulo, /Llamada con Mastropiero · .* · El servidor se cayó de nuevo/)
  const doc = adjunto(v.documento).toString()
  assert.equal(doc, g[1].texto)
  assert.match(doc, /`\[0:05 · 5s\]` \*\*Vos\*\*: No puedo creer.*frustrado 60 %, agobiado 20 %, neutro 20 %/)
  assert.deepEqual(fs.readdirSync(process.env.MASTRO_ROLLOS!), [])
  assert.equal(await R.sumarTrozo(db, { origen: o, pista: 'el', desde: T0, datos: mic1, nombre: 'a.wav' }), null, 'ni después de armado')
})

test('la escucha: dos voces por cómo suenan; nombrar una la reconoce en la próxima', async () => {
  const db = abrir(':memory:')
  VP.ensenarVoz(db, [1, 2, 3].map((i) => new Uint8Array(wav(voz(EL, 3, i)))))
  sinWhisper()
  const dichos = [['el', 'Che, ¿cómo te fue con el examen de ayer?'], ['ana', 'Bien, aprobé, estoy re contenta la verdad.'], ['el', 'Qué bueno, me alegro mucho por vos.'], ['ana', 'Gracias, ahora me voy a dormir una semana entera.']]
  const cargar = async (en: number) => {
    for (const [i, [q, t]] of dichos.entries()) await R.sumarTrozo(db, { origen: 'escucha:1', pista: 'el', desde: en + i * 2 * MIN, datos: wav(mezcla(4, [[0.2, voz(q === 'el' ? EL : ANA, 3.5, i + 9)]])), nombre: 'v.wav', segmentos: [{ d: 0.2, h: 3.7, t }] }, en + i * 2 * MIN)
  }
  await cargar(T0)
  modelo({ turnos: [{ n: 2, e: [{ emocion: 'alegre', pct: 70 }] }] }, { conversaciones: [{ desde: 1, hasta: 4, titulo: 'Cómo le fue en el examen', resumen: 'Voz 1 aprobó.', indice: [{ n: 1, titulo: 'El examen' }, { n: 4, titulo: 'El descanso' }] }], nombres: [{ voz: 'Voz 1', nombre: 'Julia', porque: 'la saluda por su nombre' }, { voz: 'Voz 9', nombre: 'Nadie' }] })
  assert.deepEqual(R.cerrarRollos(db, T0 + 79 * MIN), [], 'la tanda de la escucha se completa a los 80 minutos')
  const [id] = await R.trabajarRollos(db, T0 + 90 * MIN)
  let v = D.verRollo(db, id)
  assert.deepEqual(v.turnos.map((t) => t.v), ['el', 'v1', 'el', 'v1'])
  assert.equal(v.voces.find((x) => x.id === 'v1')!.rotulo, '¿Julia?', 'un nombre propuesto se muestra con duda')
  assert.ok(!JSON.stringify(v).includes('huella'), 'la huella nunca sale')
  assert.equal(v.conversaciones[0].indice.length, 2)
  assert.equal(v.sonidos.filter((s) => s.que === 'sin sonido').length, 3)
  v = await R.nombrarVoz(db, id, 'v1', { nombre: 'Ana' })
  assert.equal(v.voces.find((x) => x.id === 'v1')!.rotulo, 'Ana')
  assert.match(adjunto(v.documento).toString(), /\*\*Ana\*\*: Bien, aprobé/)
  assert.equal(fs.readdirSync(process.env.MASTRO_ADJUNTOS!).filter((f) => f.startsWith(`rollo-${id}-`) && f.endsWith('.md')).length >= 1, true)
  await cargar(T0 + 24 * 60 * MIN)
  const [otro] = await R.trabajarRollos(db, T0 + 26 * 60 * MIN)
  assert.equal(D.verRollo(db, otro).voces.find((x) => x.id === 'v1')!.rotulo, 'Ana', 'la segunda vez ya la conoce')
  await assert.rejects(R.nombrarVoz(db, id, 'v7', { nombre: 'X' }), /no está/)
})

test('«Soy yo»: esa voz pasa a ser la suya y se junta', async () => {
  const db = abrir(':memory:')
  sinWhisper(); modelo({ turnos: [] }, { conversaciones: [] })
  for (const [i, x] of [EL, ANA, EL].entries()) await R.sumarTrozo(db, { origen: 'escucha:2', pista: 'el', desde: T0 + i * MIN, datos: wav(voz(x, 4, i + 3)), nombre: 'v.wav', segmentos: [{ d: 0, h: 4, t: `Una frase de prueba número ${i} con varias palabras.` }] }, T0)
  const [id] = await R.trabajarRollos(db, T0 + 90 * MIN)
  const suya = D.verRollo(db, id).turnos[0].v!
  const v = await R.nombrarVoz(db, id, suya, { yo: true })
  assert.equal(v.voces.find((x) => x.id === suya)!.rotulo, 'Vos')
  assert.equal(VP.estadoVozPropia(db).sabe, true)
})

test('en pausa no queda, y lo que pide callar hablando sale del audio y del texto', async () => {
  const db = abrir(':memory:')
  const l = LV.empezarLlamada(db, null, 'mastropiero', T0), o = `llamada:${l.id}`
  G.pausarGrabacion(db, 5, T0 + 60 * MIN)
  assert.equal(await R.sumarTrozo(db, { origen: o, pista: 'el', desde: T0 + 61 * MIN, datos: wav(voz(EL, 3)), nombre: 'a.wav' }), null)
  await R.sumarTrozo(db, { origen: o, pista: 'el', desde: T0, datos: wav(mezcla(40, [[1, voz(EL, 3)], [10, voz(EL, 3)], [20, voz(EL, 3)], [30, voz(EL, 3)]])), nombre: 'a.wav' }, T0)
  // El teléfono manda sus turnos al cortar: ahí ya se sabe qué callar.
  await R.callarLoPedido(db, o, [{ en: T0 + 9_500, texto: 'Pausá la grabación.' }, { en: T0 + 29_500, texto: 'Listo, seguí grabando.' }])
  R._probarRollos({ transcribir: async () => ({ palabras: [], segmentos: [{ inicio: 0.2, fin: 3, texto: 'Arrancamos con lo de siempre, contame.' }, { inicio: 4, fin: 7, texto: 'Listo, seguí grabando que ya está.' }] }) })
  modelo({ turnos: [] }, { conversaciones: [] })
  const [id] = await R.trabajarRollos(db, T0 + 20 * MIN)
  const v = D.verRollo(db, id)
  assert.deepEqual(v.turnos.map((t) => t.t), ['Arrancamos con lo de siempre, contame.', 'Listo, seguí grabando que ya está.'])
  const [m] = decodificar(adjunto(v.audio))
  assert.ok(nivelEn(m, 1.2, 3.8) > -35 && nivelEn(m, 30.2, 32.8) > -35)
  assert.ok(nivelEn(m, 10, 13) < -70 && nivelEn(m, 20, 23) < -70, 'lo del medio quedó en silencio')
})

test('borrar un tramo lo calla en el audio ya guardado; borrar todo no deja nada', async () => {
  const db = abrir(':memory:')
  const l = LV.empezarLlamada(db, null, 'mastropiero', T0), o = `llamada:${l.id}`
  await LV.terminarLlamada(db, l.id, T0 + MIN)
  await R.sumarTrozo(db, { origen: o, pista: 'el', desde: T0, datos: wav(mezcla(30, [[2, voz(EL, 3)], [20, voz(EL, 3)]])), nombre: 'a.wav', segmentos: [{ d: 2, h: 5, t: 'Esto se queda en la grabación de hoy.' }, { d: 20, h: 23, t: 'La clave secreta del portón es otra.' }] }, T0)
  sinWhisper()
  modelo({ turnos: [] }, { conversaciones: [{ desde: 1, hasta: 1, titulo: 'La clave secreta del portón', resumen: 'Habla de la clave secreta.', indice: [] }] })
  const [id] = await R.trabajarRollos(db, T0 + 20 * MIN)
  const viejo = D.verRollo(db, id)
  assert.equal(viejo.turnos.length, 2)
  const r = await G.borrarGrabacion(db, o, { desde: T0 + 19_000, hasta: T0 + 24_000 })
  assert.deepEqual([r.borrado, r.fallo], [['esos segundos del audio en bruto'], []])
  const v = D.verRollo(db, id)
  assert.deepEqual(v.turnos.map((t) => t.t), ['Esto se queda en la grabación de hoy.'])
  assert.ok(!JSON.stringify(v).includes('secreta') && !adjunto(v.documento).toString().includes('secreta'), 'ni en el título')
  assert.ok(!(db.prepare('SELECT GROUP_CONCAT(titulo || COALESCE(texto, \'\') || COALESCE(resumen, \'\')) t FROM generados').get() as any).t.includes('secreta'))
  const [m] = decodificar(adjunto(v.audio))
  assert.ok(nivelEn(m, 2.2, 4.8) > -35 && nivelEn(m, 20, 23) < -70)
  assert.ok(!fs.existsSync(path.join(process.env.MASTRO_ADJUNTOS!, path.basename(viejo.audio!))), 'el audio de antes se fue')
  modelo({ turnos: [] }, { conversaciones: [{ desde: 1, hasta: 1, titulo: 'Lo que queda', resumen: '', indice: [] }] })
  assert.deepEqual(await R.trabajarRollos(db, T0 + 21 * MIN), [id], 'los títulos se piensan de nuevo')
  assert.ok(pedidos.every((p) => !p.includes('secreta')))
  const todo = await G.borrarGrabacion(db, o)
  assert.ok(todo.borrado.includes('el audio en bruto y su documento'))
  assert.equal((db.prepare('SELECT COUNT(*) n FROM rollos').get() as any).n + (db.prepare('SELECT COUNT(*) n FROM generados').get() as any).n, 0)
  assert.equal(await R.sumarTrozo(db, { origen: o, pista: 'el', desde: T0 + 5 * MIN, datos: wav(voz(EL, 3)), nombre: 'a.wav' }), null, 'lo que llegue tarde de esa llamada tampoco entra')
})

test('si NaN no contesta, el audio se guarda igual y sigue después desde donde estaba', async () => {
  const db = abrir(':memory:')
  const l = LV.empezarLlamada(db, null, 'mastropiero', T0), o = `llamada:${l.id}`
  await R.sumarTrozo(db, { origen: o, pista: 'el', desde: T0, datos: wav(mezcla(10, [[1, voz(EL, 4)]])), nombre: 'a.wav' }, T0)
  R._probarRollos({ transcribir: async () => { throw Object.assign(new Error('Directo está en pausa'), { name: 'EnPausa' }) } })
  assert.deepEqual(await R.trabajarRollos(db, T0 + 20 * MIN), [])
  const id = R.rollosEntre(db, o)[0].id
  assert.ok(D.verRollo(db, id).audio, 'el bruto no espera a los modelos')
  assert.equal(D.filaDe(db, id)!.intentos, 0, 'una pausa no es un intento')
  const audio = D.verRollo(db, id).audio
  let veces = 0
  R._probarRollos({ transcribir: async () => { veces++; return { palabras: palabrasDe('Hola, quiero contarte cómo viene el proyecto nuevo hoy.', 0.3, 3), segmentos: [] } } })
  _probarModelo(async () => { throw new Error('sin modelo') })
  assert.deepEqual(await R.trabajarRollos(db, T0 + 60 * MIN), [])
  assert.equal(D.filaDe(db, id)!.estado, 'leer')
  modelo({ turnos: [{ n: 1, e: { optimista: 40 } }] }, { conversaciones: [{ desde: 1, hasta: 1, titulo: 'Cómo viene el proyecto', resumen: '', indice: [] }] })
  assert.deepEqual(await R.trabajarRollos(db, T0 + 120 * MIN), [id])
  assert.equal(veces, 1, 'lo transcripto no se paga dos veces')
  assert.equal(D.verRollo(db, id).audio, audio)
})

test('las conversaciones del modelo no se pisan ni salen del rollo', async () => {
  const db = abrir(':memory:')
  const ts = Array.from({ length: 10 }, (_, i) => ({ n: i + 1, s: i * 60, voz: 'Voz 1', texto: 'algo', como: '' }))
  modelo({}, { conversaciones: [{ desde: 4, hasta: 10, titulo: 'B', indice: [{ n: 2, titulo: 'de otra' }, { n: 9, titulo: 'dos' }, { n: 5, titulo: 'uno' }] }, { desde: 1, hasta: 6, titulo: 'A' }, { desde: 40, hasta: 50, titulo: 'C' }, { desde: 1, hasta: 2 }], nombres: [{ voz: 'Voz 1', nombre: 'Voz desconocida' }] })
  const c = await L.leerConversaciones(db, ts, { fin: 600, sinNombre: ['Voz 1'], donde: 'prueba' })
  assert.deepEqual(c.conversaciones.map((x) => [x.titulo, x.desde, x.hasta]), [['A', 0, 360], ['B', 360, 600]])
  assert.deepEqual(c.nombres, [])
})
