import { test } from 'node:test'
import assert from 'node:assert/strict'
import { abrir } from '../src/db.ts'
import { callarTema, devolverTema, filtrarCallados, fijarHablaPoco, hablaPoco, nombra, novedades, sinCallados, temaDeBasta, temasCallados } from '../src/silencio.ts'
import { conversacionHoy, mensajeDeMastropiero, mensajes } from '../src/chat/index.ts'
import { quitarPie } from '../src/chat/sugeridas.ts'
import { _probarCorrecciones, pareceCorreccion, registrarCorreccion } from '../src/chat/correcciones.ts'
import { _probarModelo } from '../src/modelo.ts'
import { correrRutinas } from '../src/rutinas.ts'

const enHoy = (db: any) => mensajes(db, conversacionHoy(db).id).map((m) => m.texto)

test('Fragua #491: el «basta» se entiende, con el tema o sin él', () => {
  const casos: [string, string | null][] = [
    ['No me hables más de Gmail', 'Gmail'],
    ['basta con la quema de audio, por favor', 'quema de audio'],
    ['dejá de recordarme lo del dentista', 'dentista'],
    ['No me vuelvas a mencionar el Plan de Igualdad.', 'Plan de Igualdad'],
    ['no me hables más de eso', ''],
    ['no quiero que me hables más del monotributo', 'monotributo'],
    ['háblame de Gmail', null], ['no hablé con ella más de una hora', null], ['ya basta', null],
  ]
  for (const [t, esperado] of casos) assert.equal(temaDeBasta(t), esperado, t)
  assert.ok(pareceCorreccion('no me hables más de eso'))
  assert.ok(nombra('Quedan 3 correos de Gmail', 'gmail') && nombra('Las quemas de los audios', 'quema de audio') && !nombra('El audio de la mañana', 'quema de audio'))
})

test('Fragua #491: se va el ítem, la frase o el pie que lo nombra; el resto queda igual', () => {
  const informe = '🔥 **La quema de anoche**\n\nSe leyeron 12 audios. Gmail sigue sin conectar. Hoy hay dos notas nuevas.\n\nQueda pendiente:\n- Reconectar Gmail\n- Gmail: 40 sin leer'
  assert.equal(sinCallados(informe, ['Gmail']), '🔥 **La quema de anoche**\n\nSe leyeron 12 audios. Hoy hay dos notas nuevas.')
  assert.equal(sinCallados(informe, ['monotributo']), informe)
  assert.equal(sinCallados('📬 Gmail\n\nTenés 40 correos en Gmail.', ['gmail']), '')
  assert.equal(sinCallados('Tres cosas:\n1. Llamar a Ana\n2. Lo de Gmail\n3. El pasaje', ['Gmail']), 'Tres cosas:\n1. Llamar a Ana\n3. El pasaje')
})

test('Fragua #491: después de un «basta», siete informes seguidos no lo nombran, salga de donde salga', async () => {
  const db = abrir(':memory:')
  db.prepare(`INSERT INTO programados (titulo, pedido, cuando, activo, creado) VALUES ('Correo del día', 'Revisá mi Gmail', '{"tipo":"diario","hora":"09:00"}', 1, 1)`).run()
  _probarCorrecciones(async () => ({ correcciones: [] }))
  const r = await registrarCorreccion(db, conversacionHoy(db).id, 'Basta. No me hables más de Gmail')
  assert.match(r[0], /Gmail/)
  assert.deepEqual(temasCallados(db).map((t) => t.tema), ['Gmail'])
  assert.deepEqual(callarTema(db, 'gmail').programados.map((p) => p.titulo), ['Correo del día'])
  for (let i = 0; i < 7; i++) mensajeDeMastropiero(db, conversacionHoy(db).id, `Informe ${i} de la noche, listo.\n\nLo que sigue: Gmail sin reconectar.`)
  assert.equal(enHoy(db).length, 7)
  assert.ok(enHoy(db).every((t) => !/gmail/i.test(t ?? '')))
  // Si era todo de eso, no sale nada; algo roto sale entero.
  assert.equal(mensajeDeMastropiero(db, conversacionHoy(db).id, 'Tenés 12 correos en Gmail sin contestar.'), false)
  assert.equal(mensajeDeMastropiero(db, conversacionHoy(db).id, 'Ojo, no anda: Gmail se desconectó.', { urgente: true }), true)
  assert.ok(devolverTema(db, 'gmail') >= 1)
  assert.equal(filtrarCallados(db, 'Gmail anda.'), 'Gmail anda.')
})

test('Fragua #491: «de eso» lo resuelve el modelo con la charla; si falla, un tema dicho igual queda', async () => {
  const db = abrir(':memory:')
  _probarCorrecciones(async () => ({ correcciones: [], callar: ['quema de audio'] }))
  await registrarCorreccion(db, conversacionHoy(db).id, 'no me hables más de eso')
  assert.deepEqual(temasCallados(db).map((t) => t.tema), ['quema de audio'])
  _probarCorrecciones(async () => { throw new Error('sin modelo') })
  await assert.rejects(registrarCorreccion(db, conversacionHoy(db).id, 'dejá de recordarme el dentista'))
  assert.ok(temasCallados(db).some((t) => t.tema === 'dentista'))
})

test('Fragua #491: el encargo programado lo recibe en su pedido y el informe sale sin eso', async () => {
  const db = abrir(':memory:')
  const { crearProgramado, correrProgramado } = await import('../src/programados.ts')
  callarTema(db, 'monotributo')
  let visto = ''
  _probarModelo(async (_l, o) => { visto = JSON.stringify(o.mensajes); return { texto: 'El dólar cerró estable hoy.\n\nDe paso: falta pagar el monotributo.', llamadas: [], razonamiento: null, modelo: 'falso', tokens: 1 } })
  const p = crearProgramado(db, { pedido: 'Contame cómo cerró el dólar', cuando: 'todos los días a las 9' })
  const r = await correrProgramado(db, p.id)
  assert.match(visto, /dijo basta con estos temas[^.]*monotributo/)
  assert.match(r.resultado!, /estable/)
  assert.ok(!/monotributo/.test(r.resultado! + enHoy(db).join(' ')))
})

test('Fragua #501: habla poco. Una rutina no interrumpe: queda en novedades; lo pedido sale igual', async () => {
  const db = abrir(':memory:')
  assert.equal(hablaPoco(db), true)
  db.prepare('UPDATE rutinas SET activa = 0').run()
  db.prepare(`UPDATE rutinas SET activa = 1, hora = '00:00', ultima_fecha = NULL WHERE id IN ('ayudantes', 'cierre')`).run()
  let cierre = 0
  const acciones = { ayudantes: async () => 'Tus ayudantes te dejaron 3 aportes nuevos.', cierre: async () => { cierre++; return 'Cerramos el día.' } }
  await correrRutinas(db, Date.now(), acciones)
  assert.deepEqual(enHoy(db), [])
  assert.equal(cierre, 0, 'el cierre no se pide: si no, lo siguiente que él escriba se toma como respuesta')
  assert.match(novedades(db)[0].texto, /3 aportes/)
  mensajeDeMastropiero(db, conversacionHoy(db).id, '⏰ El informe que pediste está listo.')
  assert.equal(enHoy(db).length, 1)
  fijarHablaPoco(db, false)
  db.prepare('UPDATE rutinas SET ultima_fecha = NULL').run()
  await correrRutinas(db, Date.now(), acciones)
  assert.equal(enHoy(db).length, 3)
  assert.equal(cierre, 1)
})

test('Fragua #501: el cierre con lista de pendientes que nadie pidió se saca de la respuesta', () => {
  const r = 'Sí, el tren sale a las 9:40 del andén 3.\n\nLo que sigue pendiente:\n- Llamar al banco\n- Mandar el informe'
  assert.equal(quitarPie(r, '¿a qué hora sale el tren?'), 'Sí, el tren sale a las 9:40 del andén 3.')
  assert.equal(quitarPie(r, '¿qué me falta?'), r)
  assert.equal(quitarPie(r, 'cómo viene el proyecto'), r)
  const prosa = 'La firma está. Queda pendiente el sello del banco.'
  assert.equal(quitarPie(prosa, '¿firmaron?'), prosa)
})
