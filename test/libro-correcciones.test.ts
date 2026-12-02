import { test } from 'node:test'
import assert from 'node:assert/strict'
import { abrir } from '../src/db.ts'
import { registrarMovimiento, resumenMes } from '../src/finanzas.ts'
import { anularMovimiento, corregirMovimiento, rastroDelLibro, restaurarMovimiento } from '../src/libro-correcciones.ts'

test('Fragua #340: anular saca un movimiento de los totales sin borrarlo; no vuelve por import; se restaura', () => {
  const db = abrir(':memory:')
  const ahora = Date.parse('2026-11-23T12:00:00Z')
  registrarMovimiento(db, { fecha: '2026-11-10', monto: -50, descripcion: 'súper', categoria: 'comida' }, ahora)
  const irreal = registrarMovimiento(db, { fecha: '2026-11-12', monto: -20000, descripcion: 'Gasto total aproximado en dos meses', categoria: 'otros' }, ahora)!
  const antes = resumenMes(db, '2026-11') as any
  assert.throws(() => anularMovimiento(db, irreal.id, ''), /Falta el motivo/)
  const r = anularMovimiento(db, irreal.id, 'no es un gasto real, es una estimación', 'operador', ahora)
  assert.equal(r.monto, -20000)
  const despues = resumenMes(db, '2026-11') as any
  assert.notDeepEqual(despues, antes)
  assert.equal(JSON.stringify(despues).includes('20000'), false)
  // Un import que lo trae otra vez no lo hace volver.
  assert.equal(registrarMovimiento(db, { fecha: '2026-11-12', monto: -20000, descripcion: 'Gasto total aproximado en dos meses' }, ahora), null)
  assert.throws(() => anularMovimiento(db, irreal.id, 'otra vez'), /ya estaba anulado/)
  const rastro = rastroDelLibro(db)
  assert.equal(rastro.anulados[0].motivo, 'no es un gasto real, es una estimación')
  restaurarMovimiento(db, irreal.id, ahora)
  assert.equal((db.prepare('SELECT monto FROM movimientos WHERE id = ?').get(irreal.id) as any).monto, -20000)
})

test('Fragua #340: corregir cambia lo dicho y deja lo de antes en el rastro', () => {
  const db = abrir(':memory:')
  const m = registrarMovimiento(db, { fecha: '2026-11-10', monto: -500, descripcion: 'alquiler', categoria: 'vivienda' })!
  const r = corregirMovimiento(db, m.id, { monto: -450, fecha: '2026-11-01' }, 'era 450')
  assert.deepEqual(r.antes, { fecha: '2026-11-10', monto: -500 })
  assert.equal((db.prepare('SELECT monto, fecha FROM movimientos WHERE id = ?').get(m.id) as any).monto, -450)
  assert.throws(() => corregirMovimiento(db, m.id, { monto: -450 }, 'nada'), /nada distinto/)
  assert.throws(() => corregirMovimiento(db, m.id, { categoria: 'inventada' }, 'x'), /Categoría/)
  assert.equal(rastroDelLibro(db).correcciones[0].motivo, 'era 450')
})
