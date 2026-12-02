import { test } from 'node:test'
import assert from 'node:assert/strict'
import { abrir } from '../src/db.ts'
import { crearConversacion } from '../src/chat/index.ts'
import { recibidosOrdenados, recibidosParaPrompt, temaDelTurno } from '../src/chat/tema.ts'
import { recibirMensajes } from '../src/comunicaciones.ts'
import { registroTurnos } from '../src/registro-turnos.ts'

const ahora = Date.parse('2026-12-02T15:00:00Z')
const msj = (db: ReturnType<typeof abrir>, cid: number, rol: string, texto: string, en: number) =>
  db.prepare('INSERT INTO mensajes (conversacion_id, rol, texto, en) VALUES (?, ?, ?, ?)').run(cid, rol, texto, en)

test('Fragua #342: un mensaje corto o que remite a lo anterior se busca con el tema de la charla', () => {
  const db = abrir(':memory:')
  const cid = crearConversacion(db).id
  msj(db, cid, 'operador', 'Estoy pensando en el viaje a Lisboa en marzo', ahora - 10 * 60_000)
  msj(db, cid, 'asistente', 'Para Lisboa en marzo conviene reservar el vuelo con tiempo.', ahora - 9 * 60_000)
  msj(db, cid, 'operador', '¿y eso cuánto sale?', ahora)
  const q = temaDelTurno(db, cid, '¿y eso cuánto sale?', ahora)
  assert.match(q, /^¿y eso cuánto sale\?/)
  assert.match(q, /Tema de la charla: Estoy pensando en el viaje a Lisboa/)
  assert.match(q, /Para Lisboa en marzo conviene/)
  assert.doesNotMatch(q, /cuánto sale\?.*cuánto sale\?/s, 'el mensaje de ahora no se repite')
  const largo = 'Quiero que me armes una lista completa de todo lo que tengo que llevar para la semana de trabajo en la oficina nueva con los horarios de cada reunión y los temas a preparar'
  assert.equal(temaDelTurno(db, cid, largo, ahora), largo, 'un mensaje largo y que se sostiene solo, solo')
  // Lo de hace más de media hora ya no es el tema.
  assert.equal(temaDelTurno(db, cid, 'hola', ahora + 2 * 3_600_000), 'hola')
})

test('Fragua #342: lo que le llega por mensajes entra ordenado (WhatsApp, directo, de su gente, nombrado, misión, reciente)', async () => {
  const db = abrir(':memory:')
  const persona = Number(db.prepare(`INSERT INTO entidades (tipo, nombre, creada_en) VALUES ('persona', 'Carla Ruiz', ?)`).run(ahora).lastInsertRowid)
  await recibirMensajes(db, 'tel', [
    { en: ahora - 5 * 3_600_000, app: 'WhatsApp', remitente: 'Grupo Fútbol', conversacion: 'Grupo Fútbol', grupo: true },
    { en: ahora - 4 * 3_600_000, app: 'WhatsApp', remitente: 'Grupo Fútbol', conversacion: 'Grupo Fútbol', grupo: true },
    { en: ahora - 30 * 60_000, app: 'Instagram', remitente: 'tienda.ropa', grupo: false },
    { en: ahora - 2 * 3_600_000, app: 'WhatsApp', remitente: 'Carla Ruiz', grupo: false },
  ], ahora)
  const xs = recibidosOrdenados(db, '', ahora)
  assert.equal(xs[0].quien, 'Carla Ruiz')
  assert.ok(xs[0].porque.includes('de su gente') || xs[0].personaId == null, 'si el teléfono la ató a su persona, se dice')
  assert.equal(xs.at(-1)?.quien, 'Grupo Fútbol', 'un grupo va al final')
  // Nombrar a alguien lo sube.
  assert.equal(recibidosOrdenados(db, '¿me escribió tienda.ropa?', ahora)[0].quien, 'tienda.ropa')
  const p = recibidosParaPrompt(db, '', ahora)
  assert.match(p, /ordenado por lo que más le importa/)
  assert.match(p, /- Carla Ruiz \(WhatsApp, el último \d\d:\d\d; directo/)
  assert.equal(recibidosParaPrompt(abrir(':memory:'), '', ahora), '', 'sin nada recibido, nada')
  void persona
})

test('Fragua #342: el registro de turnos dice cuántos tokens se lleva un turno según cómo salió', () => {
  const db = abrir(':memory:')
  const r = registroTurnos(db, 14, ahora)
  assert.deepEqual(r.tokensPorResultado, [])
})
