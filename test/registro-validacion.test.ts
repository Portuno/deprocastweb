import { test } from 'node:test'
import assert from 'node:assert/strict'
import { abrir } from '../src/db.ts'
import { anotarValidacion, cuentaValidacion, exportarRegistroValidacion, historialValidacion } from '../src/sombra.ts'

const DIA = 86_400_000

test('Fragua #368: cuenta por grupo y total (hoy y acumulado), historial paginado y export filtrado', () => {
  const db = abrir(':memory:')
  const ahora = Date.parse('2026-12-02T15:00:00')
  for (let i = 0; i < 120; i++) anotarValidacion(db, { tipo: 'recuerdo', ref: i, accion: i % 3 ? 'aceptar' : 'descartar', texto: `cosa ${i}` }, ahora - (i < 20 ? 0 : 3 * DIA))
  anotarValidacion(db, { tipo: 'monto', ref: 'x', accion: 'aceptar', texto: 'café, "con coma"' }, ahora)
  const c = cuentaValidacion(db, ahora)
  assert.equal(c.total.validadas + c.total.descartadas, 121)
  const rec = c.grupos.find((g) => g.tipo === 'recuerdo')!
  assert.equal(rec.validadas, 80)
  assert.equal(rec.descartadas, 40)
  assert.equal(rec.hoy.validadas + rec.hoy.descartadas, 20)
  assert.equal(c.total.hoy.validadas, rec.hoy.validadas + 1)

  const h = historialValidacion(db, { tipo: 'recuerdo', por: 50, pagina: 3 }, ahora)
  assert.equal(h.total, 120)
  assert.equal(h.paginas, 3)
  assert.equal(h.filas.length, 20)
  const hoy = historialValidacion(db, { desde: '2026-12-02', hasta: '2026-12-02' }, ahora)
  assert.equal(hoy.total, 21)

  const csv = exportarRegistroValidacion(db, { tipo: 'monto', formato: 'csv' }, ahora)
  assert.match(csv.nombre, /validaciones-monto\.csv/)
  assert.equal(csv.datos.split('\r\n').length, 2)
  assert.match(csv.datos, /"café, ""con coma"""/)
  const js = JSON.parse(exportarRegistroValidacion(db, { desde: '2026-11-25', hasta: '2026-11-30', formato: 'json' }, ahora).datos)
  assert.equal(js.length, 100)
  assert.ok(js.every((x: any) => x.tipo === 'recuerdo' && x.clase))
})
