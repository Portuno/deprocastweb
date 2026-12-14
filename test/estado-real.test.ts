import { test } from 'node:test'
import assert from 'node:assert/strict'
import { abrir } from '../src/db.ts'
import { crearMision, leerMision } from '../src/misiones.ts'
import { cerrarLoQueDiceHecho, contextoDeEstado, diceHecho, estadoReal, filtrarPorEstado, hablaDe, yaHechoParaPrompt } from '../src/estado-real.ts'

const DIA = 86_400_000
const AHORA = Date.parse('2026-12-14T12:00:00')

function base() {
  const db = abrir(':memory:')
  db.prepare(`INSERT INTO entidades (tipo, nombre, alias, meta, creada_en) VALUES ('proyecto', 'La Peli del Puerto', '["El Puerto"]', ?, ?)`)
    .run(JSON.stringify({ ficha: { estado: 'Terminada y estrenada en noviembre' } }), AHORA - 90 * DIA)
  db.prepare(`INSERT INTO entidades (tipo, nombre, alias, meta, creada_en) VALUES ('proyecto', 'El Corto Nuevo', NULL, ?, ?)`)
    .run(JSON.stringify({ ficha: { estado: 'Sin terminar: falta el montaje' } }), AHORA - 90 * DIA)
  return db
}
const conv = (db: ReturnType<typeof abrir>) => Number(db.prepare(`INSERT INTO conversaciones (con, creada_en, actualizada_en) VALUES ('mastropiero', ?, ?)`).run(AHORA, AHORA).lastInsertRowid)
const dijo = (db: ReturnType<typeof abrir>, texto: string, en: number) => db.prepare(`INSERT INTO mensajes (conversacion_id, rol, texto, en) VALUES (?, 'operador', ?, ?)`).run(conv(db), texto, en)

test('Fragua #425: qué cuenta como «ya lo hice» y qué no', () => {
  for (const s of ['Ya mandé el corte de confirmaciones.', 'Terminé el guion de la escena 5', 'el presupuesto ya está hecho', 'Ya llamé a Alba Paul']) assert.ok(diceHecho(s), s)
  for (const s of ['Todavía no mandé el corte', 'Me falta terminar el guion', 'Casi terminé el presupuesto', 'Mañana mando el corte', 'tengo que llamar a Alba']) assert.ok(!diceHecho(s), s)
  assert.ok(hablaDe('Mandar el corte de confirmaciones', 'ya mandé el corte de confirmaciones a la productora'))
  assert.ok(!hablaDe('Mandar el corte de confirmaciones', 'ya mandé el presupuesto del catering'))
})

test('Fragua #425: cada cosa sale con su estado real y su fuente (y sin fuente, «no veo si ya está»)', () => {
  const db = base()
  crearMision(db, { nivel: 'primaria', titulo: 'Mandar el corte de confirmaciones', estado: 'hecha' }, { ahora: AHORA - 3 * DIA })
  db.prepare(`UPDATE misiones SET cerrada_en = ? WHERE titulo = 'Mandar el corte de confirmaciones'`).run(AHORA - 3 * DIA)
  crearMision(db, { nivel: 'primaria', titulo: 'Revisar el presupuesto del catering' }, { ahora: AHORA - 5 * DIA })
  dijo(db, 'Buenas. Ya terminé la entrevista con Elías, salió bien.', AHORA - 2 * DIA)
  dijo(db, 'Todavía no hablé con Albert sobre el fichaje.', AHORA - DIA)
  const ctx = contextoDeEstado(db, AHORA)

  const peli = estadoReal(ctx, 'Escribir el diálogo de la escena 5', 'Para El Puerto, la versión final')
  assert.equal(peli.estado, 'terminado')
  assert.equal(peli.fuente?.tipo, 'proyecto')
  assert.equal(estadoReal(ctx, 'Montar El Corto Nuevo').estado, 'sin_fuente', 'un proyecto sin terminar no frena nada')

  const corte = estadoReal(ctx, 'Mandar el corte de confirmaciones a la productora')
  assert.equal(corte.estado, 'hecha')
  assert.deepEqual([corte.fuente?.tipo, corte.fuente?.fecha], ['mision', '2026-12-11'])

  const elias = estadoReal(ctx, 'Terminar la entrevista con Elías')
  assert.equal(elias.estado, 'hecha')
  assert.equal(elias.fuente?.tipo, 'dicho')
  assert.match(elias.motivo, /dijiste que ya está/)

  assert.equal(estadoReal(ctx, 'Revisar el presupuesto del catering').estado, 'abierta')
  const albert = estadoReal(ctx, 'Hablar con Albert sobre el fichaje')
  assert.deepEqual([albert.estado, albert.fuente, albert.motivo], ['sin_fuente', null, 'no veo si ya está'])

  // Una abierta más nueva que lo hecho: volvió a hacer falta.
  crearMision(db, { nivel: 'primaria', titulo: 'Mandar el corte de confirmaciones' }, { ahora: AHORA - DIA })
  assert.equal(estadoReal(contextoDeEstado(db, AHORA), 'Mandar el corte de confirmaciones').estado, 'abierta')
})

test('Fragua #425: la run no arma bandas de lo hecho ni de un proyecto terminado, y se lo dice al modelo', () => {
  const db = base()
  crearMision(db, { nivel: 'primaria', titulo: 'Grabar la locución del tráiler', estado: 'hecha' }, { ahora: AHORA - DIA })
  const ctx = contextoDeEstado(db, AHORA)
  const bandas = [
    { titulo: 'Escribir el diálogo de la escena 5 de La Peli del Puerto', detalle: null },
    { titulo: 'Grabar la locución del tráiler', detalle: 'con el micro nuevo' },
    { titulo: 'Ordenar el escritorio', detalle: null },
  ]
  const { quedan, sacadas } = filtrarPorEstado(ctx, bandas)
  assert.deepEqual(quedan.map((b) => b.titulo), ['Ordenar el escritorio'])
  assert.equal(sacadas.length, 2)
  const prompt = yaHechoParaPrompt(ctx, AHORA)
  assert.match(prompt, /La Peli del Puerto/)
  assert.match(prompt, /Grabar la locución del tráiler/)
  assert.doesNotMatch(prompt, /El Corto Nuevo/)
})

test('Fragua #425: lo que él dice que hizo cierra en el acto la misión que nombra (y nada más)', () => {
  const db = base()
  const alba = crearMision(db, { nivel: 'primaria', titulo: 'Llamar a Alba Paul por el contrato' }, { ahora: AHORA - 10 * DIA })
  const cat = crearMision(db, { nivel: 'terciaria', titulo: 'Pedir el presupuesto del catering' }, { ahora: AHORA - 10 * DIA })
  const norte = crearMision(db, { nivel: 'principal', titulo: 'Estrenar la peli del puerto' }, { ahora: AHORA - 10 * DIA })
  assert.deepEqual(cerrarLoQueDiceHecho(db, 'Todavía no llamé a Alba Paul, mañana.', AHORA), [])
  assert.deepEqual(cerrarLoQueDiceHecho(db, 'Hoy fue largo. Ya llamé a Alba Paul, quedó todo arreglado.', AHORA).map((m) => m.id), [alba.id])
  const m = leerMision(db, alba.id)!
  assert.equal(m.estado, 'hecha')
  assert.match(m.feedback ?? '', /Cerrada al decirlo en el chat el 2026-12-14/)
  assert.equal(leerMision(db, cat.id)!.estado, 'activa', 'lo que no nombra no se toca')
  assert.deepEqual(cerrarLoQueDiceHecho(db, 'Ya está estrenada la peli del puerto', AHORA), [], 'la principal no se cierra con una frase')
  assert.equal(leerMision(db, norte.id)!.estado, 'activa')
})
