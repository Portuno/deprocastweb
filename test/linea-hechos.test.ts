import { test } from 'node:test'
import assert from 'node:assert/strict'
import { agruparEventos, mismoHecho, nucleo } from '../src/linea.ts'

const ev = (id: number, fecha: string, titulo: string, creadoEn: number, estado = 'visto') => ({ id, fecha, titulo, creadoEn, estado, piezaId: id })

test('Fragua #363: el mismo hecho con variantes del título es uno; si se movió de fecha, vale la última mención; archivado se va entero', () => {
  const xs = [
    ev(1, '2026-12-12', 'Estreno de El Fotógrapher', 1),
    ev(2, '2026-12-12', 'Estreno El Fotógrapher en cines', 2),
    ev(3, '2026-12-12', 'El Fotógrapher: estreno en cines', 3),
    ev(4, '2026-12-13', 'Estreno de El Fotógrapher en cines', 10), // lo último que se dijo: pasó al 13
    ev(5, '2026-12-12', 'Reunión con el equipo de sonido', 4),
    ev(6, '2027-01-20', 'Viaje a Londres', 5),
    ev(7, '2027-01-20', 'Vuelo y viaje a Londres', 6, 'descartado'),
  ]
  const g = agruparEventos(xs)
  const estreno = g.filter((x) => /fot[oó]grapher/i.test(x.titulo))
  assert.equal(estreno.length, 1, JSON.stringify(g.map((x) => [x.fecha, x.titulo])))
  assert.equal(estreno[0].fecha, '2026-12-13')
  assert.deepEqual(estreno[0].antes, ['2026-12-12'])
  assert.equal(estreno[0].menciones, 4)
  assert.ok(g.some((x) => x.titulo === 'Reunión con el equipo de sonido'), 'otro hecho del mismo día queda')
  assert.ok(!g.some((x) => /Londres/.test(x.titulo)), 'el plan archivado se va con sus variantes')
  assert.ok(!mismoHecho(nucleo('Reunión con el equipo de sonido'), nucleo('Estreno de El Fotógrapher')))
  // Lo que ya pasó no se mueve: la misma reunión dos días son dos.
  const pasadas = agruparEventos([{ ...ev(8, '2026-11-13', 'Reunión de sonido', 1), tipo: 'pasado' }, { ...ev(9, '2026-11-14', 'Reunión de sonido', 2), tipo: 'pasado' }])
  assert.equal(pasadas.length, 2)
})
