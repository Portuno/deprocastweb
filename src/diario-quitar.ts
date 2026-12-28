/**
 * Sacar cosas del Diario del día (Fragua #375, Mobile 2.21).
 * - «Ocultar»: queda registrado donde está (salud, plata, el corpus, el recorrido), pero no se ve más en el Diario.
 * - «Borrar»: además se borra en su origen, y se dice qué: el registro de salud, el gasto (anulado, con su rastro en
 *   Plata), la foto y su pieza del corpus, el sueño y su pieza, lo transcripto de una charla (entera o un turno), los
 *   puntos del recorrido de una parada o un trayecto, las visitas a sitios. Lo que vive afuera (la agenda de Google,
 *   las llamadas, los mensajes, la música, el Bluetooth) solo se oculta.
 * - Lo sacado no vuelve con la próxima sincronización: el Diario filtra por la clave (y, en lo que se recalcula como
 *   las paradas, por el tramo de tiempo que se solapa).
 * - Lo oculto se puede devolver.
 */
import type { Db } from './db.ts'

export type Como = 'ocultar' | 'borrar'
export type Oculto = { clave: string; fecha: string; tipo: string; titulo: string; como: Como; desde: number | null; hasta: number | null; en: number }

const ESQUEMA = `CREATE TABLE IF NOT EXISTS diario_oculto (
  clave TEXT PRIMARY KEY,
  fecha TEXT NOT NULL,
  tipo TEXT NOT NULL,
  titulo TEXT NOT NULL DEFAULT '',
  como TEXT NOT NULL,                 -- ocultar | borrar
  desde INTEGER,
  hasta INTEGER,
  en INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS diario_oculto_fecha ON diario_oculto (fecha);`
const hecho = new WeakSet<object>()
function esquema(db: Db) { if (hecho.has(db)) return; db.exec(ESQUEMA); hecho.add(db) }

/** Los tipos que se recalculan (paradas, tandas, charlas por hora): se reconocen por el tramo, no solo por la clave. */
const POR_TRAMO = new Set(['parada', 'trayecto', 'charla', 'musica', 'bluetooth', 'mensajes', 'sitios'])

/** Lo que borra «Borrar» además de sacarlo del Diario (null: solo se puede ocultar). */
export function queBorra(clave: string): string | null {
  const t = clave.split(':')[0]
  return ({
    salud: 'el registro de salud', suenos: 'el sueño anotado y su pieza del corpus', corpus: 'la foto y su pieza del corpus',
    voz: 'lo escuchado en esa charla: el texto, sus piezas y sus audios', voz_turno: 'ese turno transcripto', movimientos: 'el gasto en Plata (queda anulado, con su rastro)',
    parada: 'los puntos del recorrido de esa parada', marca: 'la marca', llamada_vivo: 'la llamada entera: el registro, su pieza y su PDF', trayecto: 'los puntos del recorrido de ese trayecto', sitios: 'esas visitas a sitios',
  } as Record<string, string>)[t] ?? null
}

export function ocultosDe(db: Db, fecha: string): Oculto[] {
  esquema(db)
  return db.prepare('SELECT clave, fecha, tipo, titulo, como, desde, hasta, en FROM diario_oculto WHERE fecha = ? ORDER BY en DESC').all(fecha) as Oculto[]
}

/** ¿Este momento del Diario está sacado? Por la clave o, en lo que se recalcula, por el tramo (se solapa la mitad). */
export function filtroOcultos(db: Db, fecha: string): (m: { clave?: string; tipo: string; en: number; hasta?: number | null }) => boolean {
  const xs = ocultosDe(db, fecha)
  if (!xs.length) return () => false
  const claves = new Set(xs.map((x) => x.clave))
  const tramos = xs.filter((x) => POR_TRAMO.has(x.tipo) && x.desde != null && x.hasta != null)
  return (m) => {
    if (m.clave && claves.has(m.clave)) return true
    if (!POR_TRAMO.has(m.tipo) || m.hasta == null) return false
    return tramos.some((x) => {
      if (x.tipo !== m.tipo) return false
      const solapa = Math.min(x.hasta!, m.hasta!) - Math.max(x.desde!, m.en)
      const corto = Math.max(1, Math.min(x.hasta! - x.desde!, m.hasta! - m.en))
      return solapa >= corto / 2 || (x.desde === m.en && x.hasta === m.hasta)
    })
  }
}
export const turnoOculto = (db: Db, fecha: string) => { const s = new Set(ocultosDe(db, fecha).map((x) => x.clave)); return (id: number) => s.has(`voz_turno:${id}`) }

function borrarPieza(db: Db, id: number): boolean {
  try {
    db.prepare(`DELETE FROM tareas WHERE corpus_id = ? AND estado IN ('pendiente', 'asignada')`).run(id)
    db.prepare('UPDATE tareas SET corpus_id = NULL WHERE corpus_id = ?').run(id)
    return db.prepare('DELETE FROM corpus WHERE id = ?').run(id).changes > 0
  } catch { return false }
}
const existe = (db: Db, tabla: string) => !!db.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?`).get(tabla)

/** Borra en su origen lo que dice la clave. Devuelve qué borró (en palabras). */
async function borrarOrigen(db: Db, clave: string): Promise<string[]> {
  const [t, a, b] = clave.split(':')
  const id = Number(a), desde = Number(a), hasta = Number(b)
  const out: string[] = []
  if (t === 'salud' && db.prepare('DELETE FROM salud WHERE id = ?').run(id).changes) out.push('el registro de salud')
  if (t === 'suenos') {
    const s = db.prepare('SELECT pieza_id FROM suenos WHERE id = ?').get(id) as { pieza_id: number | null } | undefined
    if (s && db.prepare('DELETE FROM suenos WHERE id = ?').run(id).changes) out.push('el sueño')
    if (s?.pieza_id) out.push(borrarPieza(db, s.pieza_id) ? 'su pieza del corpus' : 'su pieza del corpus no (está ligada a otras cosas)')
  }
  if (t === 'corpus') out.push(borrarPieza(db, id) ? 'la foto y su pieza del corpus' : 'la pieza no (está ligada a otras cosas)')
  if (t === 'voz' && Number.isFinite(desde) && Number.isFinite(hasta)) {
    out.push(...(await (await import('./grabacion.ts')).borrarGrabacion(db, `escucha:${desde}-${hasta}`)).borrado)
    const n = db.prepare('DELETE FROM voz_turnos WHERE inicio >= ? AND inicio <= ?').run(desde, hasta).changes
    if (n) out.push(`${n} turno${n === 1 ? '' : 's'} transcripto${n === 1 ? '' : 's'}`)
  }
  if (t === 'voz_turno' && db.prepare('DELETE FROM voz_turnos WHERE id = ?').run(id).changes) out.push('el turno transcripto')
  if (t === 'movimientos') {
    const { anularMovimiento } = await import('./libro-correcciones.ts')
    try { anularMovimiento(db, id, 'Borrado desde el Diario'); out.push('el gasto (anulado en Plata)') } catch (e) { out.push(`el gasto no: ${e instanceof Error ? e.message : String(e)}`) }
  }
  if ((t === 'parada' || t === 'trayecto') && Number.isFinite(desde) && Number.isFinite(hasta)) {
    let n = existe(db, 'recorrido_puntos') ? Number(db.prepare('DELETE FROM recorrido_puntos WHERE en >= ? AND en <= ?').run(desde, hasta).changes) : 0
    if (existe(db, 'capas_minuto')) n += Number(db.prepare('UPDATE capas_minuto SET lat = NULL, lon = NULL WHERE minuto >= ? AND minuto <= ? AND lat IS NOT NULL').run(desde, hasta).changes)
    if (n) out.push(`${n} punto${n === 1 ? '' : 's'} del recorrido`)
  }
  if (t === 'marca' && existe(db, 'voz_marcas') && db.prepare('DELETE FROM voz_marcas WHERE id = ?').run(id).changes) out.push('la marca')
  if (t === 'llamada_vivo' && Number.isFinite(id)) out.push(...(await (await import('./grabacion.ts')).borrarGrabacion(db, `llamada:${id}`)).borrado)
  if (t === 'sitios' && existe(db, 'sitios_telefono') && Number.isFinite(desde) && Number.isFinite(hasta)) {
    const n = db.prepare('DELETE FROM sitios_telefono WHERE desde >= ? AND desde <= ?').run(desde, hasta).changes
    if (n) out.push(`${n} visita${n === 1 ? '' : 's'} a sitios`)
  }
  return out
}

/** Sacar un momento del Diario: ocultarlo o borrarlo (también en su origen). */
export async function quitarDelDiario(db: Db, b: { clave?: unknown; como?: unknown; fecha?: unknown; tipo?: unknown; titulo?: unknown; desde?: unknown; hasta?: unknown }, ahora = Date.now()) {
  esquema(db)
  const clave = String(b.clave ?? '').trim()
  if (!/^[a-z_]+:/.test(clave)) throw new Error('Falta la clave del momento')
  const como: Como = b.como === 'borrar' ? 'borrar' : 'ocultar'
  const fecha = String(b.fecha ?? '')
  if (!/^\d{4}-\d{2}-\d{2}$/.test(fecha)) throw new Error('La fecha va como AAAA-MM-DD')
  if (como === 'borrar' && !queBorra(clave)) throw new Error('Eso vive afuera de Deprocast: solo se puede ocultar del Diario')
  const n = (x: unknown) => (Number.isFinite(Number(x)) && x != null ? Number(x) : null)
  db.prepare(`INSERT INTO diario_oculto (clave, fecha, tipo, titulo, como, desde, hasta, en) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(clave) DO UPDATE SET como = excluded.como, en = excluded.en`)
    .run(clave, fecha, String(b.tipo ?? clave.split(':')[0]).slice(0, 30), String(b.titulo ?? '').slice(0, 200), como, n(b.desde), n(b.hasta), ahora)
  const borrado = como === 'borrar' ? await borrarOrigen(db, clave) : []
  return { clave, como, borrado }
}

/** Devolver al Diario algo oculto (lo borrado ya no tiene de dónde volver: se saca del filtro igual). */
export function devolverAlDiario(db: Db, clave: string) {
  esquema(db)
  const r = db.prepare('DELETE FROM diario_oculto WHERE clave = ?').run(String(clave))
  return { clave, devuelto: r.changes > 0 }
}
