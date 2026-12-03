import { test } from 'node:test'
import assert from 'node:assert/strict'
import { abrir as abrirDb } from '../src/db.ts'
import { diarioDelDia } from '../src/diario-dia.ts'
import { devolverAlDiario, quitarDelDiario } from '../src/diario-quitar.ts'
import { unirRepetidos } from '../src/modulos-telefono.ts'

const FECHA = '2026-12-02'
const en = (h: string) => new Date(`${FECHA}T${h}:00`).getTime()

test('el Diario: ocultar deja el dato, borrar lo saca del origen, y lo sacado no vuelve', async () => {
  const db = abrirDb(':memory:')
  db.prepare(`INSERT INTO salud (fecha, hora, tipo, titulo, datos, creado_en) VALUES (?, '13:00', 'comida', 'Milanesa', '{"kcal":700}', ?)`).run(FECHA, en('13:00'))
  db.prepare(`INSERT INTO movimientos (fecha, monto, moneda, categoria, descripcion, huella, creado_en) VALUES (?, -12.5, 'EUR', 'comida', 'Bar', 'h1', ?)`).run(FECHA, en('14:00'))
  let d = await diarioDelDia(db, FECHA, { agenda: false })
  const comida = d.momentos.find((m) => m.tipo === 'comida')!
  const gasto = d.momentos.find((m) => m.tipo === 'gasto')!
  assert.match(comida.clave!, /^salud:\d+$/)
  assert.equal(comida.borra, 'el registro de salud')

  await quitarDelDiario(db, { clave: comida.clave, como: 'ocultar', fecha: FECHA, tipo: 'comida', titulo: comida.titulo })
  d = await diarioDelDia(db, FECHA, { agenda: false })
  assert.equal(d.momentos.some((m) => m.tipo === 'comida'), false)
  assert.equal(d.ocultos, 1)
  assert.equal((db.prepare('SELECT COUNT(*) AS n FROM salud').get() as { n: number }).n, 1, 'ocultar no borra')

  const r = await quitarDelDiario(db, { clave: gasto.clave, como: 'borrar', fecha: FECHA, tipo: 'gasto' })
  assert.deepEqual(r.borrado, ['el gasto (anulado en Plata)'])
  assert.equal((db.prepare('SELECT COUNT(*) AS n FROM movimientos').get() as { n: number }).n, 0)
  // Si el mismo movimiento entra de nuevo (otra sincronización), el Diario no lo muestra.
  db.prepare(`INSERT INTO movimientos (id, fecha, monto, moneda, categoria, descripcion, huella, creado_en) VALUES (?, ?, -12.5, 'EUR', 'comida', 'Bar', 'h2', ?)`).run(Number(gasto.clave!.split(':')[1]), FECHA, en('14:00'))
  d = await diarioDelDia(db, FECHA, { agenda: false })
  assert.equal(d.momentos.some((m) => m.tipo === 'gasto'), false)

  devolverAlDiario(db, comida.clave!)
  d = await diarioDelDia(db, FECHA, { agenda: false })
  assert.equal(d.momentos.some((m) => m.tipo === 'comida'), true)
})

test('el Diario: lo que vive afuera solo se oculta', async () => {
  const db = abrirDb(':memory:')
  await assert.rejects(quitarDelDiario(db, { clave: `evento:${en('10:00')}:Dentista`, como: 'borrar', fecha: FECHA }), /solo se puede ocultar/)
  const r = await quitarDelDiario(db, { clave: `evento:${en('10:00')}:Dentista`, como: 'ocultar', fecha: FECHA })
  assert.equal(r.como, 'ocultar')
})

test('el calendario une lo mismo con dos títulos y no toca el horario', () => {
  const xs = unirRepetidos([
    { titulo: 'Misión: llamar al dentista', fecha: FECHA, hora: '10:00', capa: 'mision', url: null },
    { titulo: 'Dentista', fecha: FECHA, hora: '10:00', capa: 'google', url: 'https://g' },
    { titulo: 'Dentista', fecha: FECHA, hora: '11:00', capa: 'linea', url: null },
    { titulo: 'Dentista', fecha: FECHA, hora: '10:00', capa: 'horario', url: null },
  ])
  assert.equal(xs.length, 3)
  const g = xs.find((x) => x.capa === 'google')!
  assert.deepEqual(g.tambien, ['mision'])
})
