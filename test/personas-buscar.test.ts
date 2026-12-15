import { test } from 'node:test'
import assert from 'node:assert/strict'
import { abrir } from '../src/db.ts'
import { nuevaPersona } from '../src/personas.ts'
import { marcarJugador, personaPorNombre, personasCercanas } from '../src/personajes.ts'
import { HERRAMIENTAS } from '../src/chat/herramientas.ts'

function base() {
  const db = abrir(':memory:')
  const sonia = nuevaPersona(db, { nombre: 'Sonia Marcos Pérez' })
  const soniaG = nuevaPersona(db, { nombre: 'Sonia García' })
  const elias = nuevaPersona(db, { nombre: 'Elías Núñez' })
  const albert = nuevaPersona(db, { nombre: 'Albert Roig' })
  const alba = nuevaPersona(db, { nombre: 'Alba Paul' })
  const yo = nuevaPersona(db, { nombre: 'Lautaro Sarni' })
  marcarJugador(db, yo.id)
  return { db, sonia, soniaG, elias, albert, alba, yo }
}
const herr = (n: string) => HERRAMIENTAS.find((h) => h.nombre === n)!

test('Fragua #429: una persona se encuentra con tildes, mayúsculas, un nombre de más o de menos y una letra cambiada', () => {
  const { db, sonia, elias, albert, alba } = base()
  assert.equal(personaPorNombre(db, 'Sonia Marcos', { sinJugador: true }), sonia.id, 'nombre parcial')
  assert.equal(personaPorNombre(db, 'sonia marcos perez', { sinJugador: true }), sonia.id, 'sin tildes ni mayúsculas')
  assert.equal(personaPorNombre(db, 'Marcos, Sonia', { sinJugador: true }), sonia.id, 'en otro orden')
  assert.equal(personaPorNombre(db, 'Elias Nuñez', { sinJugador: true }), elias.id)
  assert.equal(personaPorNombre(db, 'ELÍAS', { sinJugador: true }), elias.id, 'el primer nombre solo, si hay uno')
  assert.equal(personaPorNombre(db, 'Albert Roij', { sinJugador: true }), albert.id, 'una letra cambiada')
  assert.equal(personaPorNombre(db, 'Alba Paul García', { sinJugador: true }), alba.id, 'un apellido de más')
  assert.equal(personaPorNombre(db, 'Sonia', { sinJugador: true }), null, 'dos Sonias: no adivina')
  assert.deepEqual(personasCercanas(db, 'Sonia', { sinJugador: true }).map((p) => p.nombre), ['Sonia García', 'Sonia Marcos Pérez'])
  assert.equal(personaPorNombre(db, 'Alberto Fernández', { sinJugador: true }), null)
})

test('Fragua #429: ver_persona y editar_persona sin una sola persona dicen quién puede ser (o que es él), sin fallar', async () => {
  const { db, sonia, soniaG } = base()
  const ver = (await herr('ver_persona').ejecutar({ persona: 'Sonia Marcos' }, { db } as any)) as any
  assert.equal(ver.id, sonia.id)
  const dos = (await herr('ver_persona').ejecutar({ persona: 'Sonia' }, { db } as any)) as any
  assert.equal(dos.encontrada, false)
  assert.ok(!('error' in dos), 'no cuenta como falla')
  assert.deepEqual(dos.cercanas.map((c: any) => c.id).sort(), [sonia.id, soniaG.id].sort())
  assert.match(dos.aviso, /Repetí con el id/)

  const yo = (await herr('ver_persona').ejecutar({ persona: 'Lautaro Joaquín Sarni' }, { db } as any)) as any
  assert.equal(yo.es_el_jugador, true)
  assert.match(yo.aviso, /editar_yo/)
  const ed = (await herr('editar_persona').ejecutar({ persona: 'Lautaro Joaquín Sarni', notas: 'x' }, { db } as any)) as any
  assert.equal(ed.es_el_jugador, true)

  const nadie = (await herr('editar_persona').ejecutar({ persona: 'Zoe Quintana', notas: 'x' }, { db } as any)) as any
  assert.deepEqual([nadie.encontrada, nadie.cambiado], [false, false])
  assert.match(nadie.aviso, /nueva_persona/)
})
