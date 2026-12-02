/**
 * Anular o corregir un movimiento del libro (Fragua #340): un asiento irreal (un «gasto total aproximado» de 20.000 €)
 * inflaba el mes y falseaba el déficit y el ritmo hacia la meta, y solo se podía registrar, nunca sacar.
 * - Anular: el movimiento sale de las cuentas (ver_finanzas, porCategoria, el mes, todo lo que lee el libro) y queda
 *   entero en movimientos_anulados, con su motivo, quién y cuándo. Se puede restaurar tal cual.
 * - Su huella queda anotada: un import que lo vuelva a traer no lo hace volver.
 * - Corregir: cambia fecha, monto, categoría o descripción, y lo de antes queda en movimientos_correcciones.
 * - Un movimiento con asientos del Monedero no se anula acá (se desarman antes allá): el libro y el Monedero no se
 *   contradicen.
 */
import type { Db } from './db.ts'
import { CATEGORIAS } from './finanzas.ts'

type Fila = Record<string, unknown> & { id: number; fecha: string; monto: number; categoria: string; descripcion: string; huella: string }

const fila = (db: Db, id: number) => db.prepare('SELECT * FROM movimientos WHERE id = ?').get(id) as Fila | undefined

/** Si esa huella es la de un movimiento anulado (para que un import no lo traiga de vuelta). */
export const huellaAnulada = (db: Db, huella: string) => !!db.prepare('SELECT 1 FROM movimientos_anulados WHERE huella = ? AND restaurado_en IS NULL').get(huella)

export function anularMovimiento(db: Db, id: number, motivo: string, quien = 'operador', ahora = Date.now()) {
  const m = fila(db, id)
  if (!m) {
    const ya = db.prepare('SELECT anulado_en FROM movimientos_anulados WHERE movimiento_id = ? AND restaurado_en IS NULL').get(id)
    throw new Error(ya ? `El movimiento #${id} ya estaba anulado` : `No existe el movimiento #${id}`)
  }
  const por = String(motivo ?? '').trim()
  if (!por) throw new Error('Falta el motivo (queda en el rastro)')
  const asientos = (db.prepare('SELECT COUNT(*) AS n FROM tesoro_asientos WHERE movimiento_id = ?').get(id) as { n: number }).n
  if (asientos) throw new Error(`El movimiento #${id} tiene ${asientos} asiento${asientos === 1 ? '' : 's'} en el Monedero: desarmalos ahí antes de anularlo`)
  db.exec('BEGIN')
  try {
    db.prepare('INSERT INTO movimientos_anulados (movimiento_id, huella, fila, motivo, quien, anulado_en) VALUES (?, ?, ?, ?, ?, ?)')
      .run(id, m.huella, JSON.stringify(m), por.slice(0, 300), quien, ahora)
    db.prepare('DELETE FROM movimientos WHERE id = ?').run(id)
    db.exec('COMMIT')
  } catch (e) { db.exec('ROLLBACK'); throw e }
  return { anulado: id, fecha: m.fecha, monto: m.monto, descripcion: m.descripcion, motivo: por }
}

/** Vuelve a poner un movimiento anulado, con su mismo id. */
export function restaurarMovimiento(db: Db, id: number, ahora = Date.now()) {
  const a = db.prepare('SELECT id, fila FROM movimientos_anulados WHERE movimiento_id = ? AND restaurado_en IS NULL ORDER BY id DESC LIMIT 1').get(id) as { id: number; fila: string } | undefined
  if (!a) throw new Error(`El movimiento #${id} no está anulado`)
  const m = JSON.parse(a.fila) as Record<string, unknown>
  const cols = Object.keys(m)
  db.exec('BEGIN')
  try {
    db.prepare(`INSERT INTO movimientos (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`).run(...(cols.map((c) => m[c]) as (string | number | null)[]))
    db.prepare('UPDATE movimientos_anulados SET restaurado_en = ? WHERE id = ?').run(ahora, a.id)
    db.exec('COMMIT')
  } catch (e) { db.exec('ROLLBACK'); throw e }
  return { restaurado: id }
}

export function corregirMovimiento(db: Db, id: number, c: { fecha?: unknown; monto?: unknown; categoria?: unknown; descripcion?: unknown }, motivo: string, quien = 'operador', ahora = Date.now()) {
  const m = fila(db, id)
  if (!m) throw new Error(`No existe el movimiento #${id}`)
  const por = String(motivo ?? '').trim()
  if (!por) throw new Error('Falta el motivo (queda en el rastro)')
  const nuevo: Record<string, string | number> = {}
  if (c.fecha != null) { if (!/^\d{4}-\d{2}-\d{2}$/.test(String(c.fecha))) throw new Error('La fecha va como AAAA-MM-DD'); nuevo.fecha = String(c.fecha) }
  if (c.monto != null) { const n = Number(c.monto); if (!Number.isFinite(n) || n === 0) throw new Error('El monto tiene que ser un número distinto de cero'); nuevo.monto = Math.round(n * 100) / 100 }
  if (c.categoria != null) { if (!(CATEGORIAS as readonly string[]).includes(String(c.categoria))) throw new Error(`Categoría: una de ${CATEGORIAS.join(', ')}`); nuevo.categoria = String(c.categoria) }
  if (c.descripcion != null && String(c.descripcion).trim()) nuevo.descripcion = String(c.descripcion).trim().slice(0, 200)
  const cambia = Object.keys(nuevo).filter((k) => nuevo[k] !== m[k])
  if (!cambia.length) throw new Error('No hay nada distinto para corregir')
  const antes = Object.fromEntries(cambia.map((k) => [k, m[k]]))
  const despues = Object.fromEntries(cambia.map((k) => [k, nuevo[k]]))
  db.prepare(`UPDATE movimientos SET ${cambia.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`).run(...cambia.map((k) => nuevo[k]), id)
  db.prepare('INSERT INTO movimientos_correcciones (movimiento_id, antes, despues, motivo, quien, en) VALUES (?, ?, ?, ?, ?, ?)').run(id, JSON.stringify(antes), JSON.stringify(despues), por.slice(0, 300), quien, ahora)
  return { corregido: id, antes, despues, motivo: por }
}

/** El rastro: lo anulado y lo corregido, lo último primero. */
export function rastroDelLibro(db: Db, limite = 30) {
  const anulados = (db.prepare('SELECT movimiento_id AS id, fila, motivo, quien, anulado_en AS en, restaurado_en AS restaurado FROM movimientos_anulados ORDER BY id DESC LIMIT ?').all(limite) as any[])
    .map((a) => { const m = JSON.parse(a.fila); return { id: a.id, fecha: m.fecha, monto: m.monto, descripcion: m.descripcion, motivo: a.motivo, quien: a.quien, en: a.en, restaurado: a.restaurado } })
  const correcciones = (db.prepare('SELECT movimiento_id AS id, antes, despues, motivo, quien, en FROM movimientos_correcciones ORDER BY id DESC LIMIT ?').all(limite) as any[])
    .map((c) => ({ ...c, antes: JSON.parse(c.antes), despues: JSON.parse(c.despues) }))
  return { anulados, correcciones }
}
