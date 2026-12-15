/**
 * Todas las misiones a una planilla, de una pasada (Fragua #433): las filas se arman en el servidor y a Sheets va la
 * planilla entera, así no depende de que la lista entre en una respuesta del modelo (antes quedaba en 205 de ~821).
 */
import { fechaLocal, type Db } from './db.ts'
import { listarMisiones, type Mision } from './misiones.ts'
import { personaje } from './personajes.ts'

export const COLUMNAS_MISIONES = ['id', 'personaje', 'nivel', 'título', 'estado', 'vencimiento', 'categoría', 'semana', 'motivo de poda', 'padre', 'run', 'creada', 'cerrada', 'detalle']
const ORDEN_NIVEL: Record<string, number> = { principal: 0, primaria: 1, secundaria: 2, terciaria: 3 }

/** Las filas (sin encabezado): por nivel, primero las suyas y después las de sus ayudantes, y por id. */
export function filasDeMisiones(db: Db, f: { personaje?: string; abiertas?: boolean } = {}): (string | number)[][] {
  const ms: Mision[] = listarMisiones(db, { personaje: f.personaje, abiertas: f.abiertas, desdeId: 0, limite: 1_000_000 })
  const nombres = new Map<string, string>()
  const nombreDe = (clave: string) => {
    if (!nombres.has(clave)) { let n = clave; try { n = personaje(db, clave).nombre ?? clave } catch { /* clave suelta */ } nombres.set(clave, n) }
    return nombres.get(clave)!
  }
  const fecha = (ms: number | null | undefined) => (ms ? fechaLocal(ms) : '')
  // Sheets toma como fórmula lo que empieza con = + - @: el texto va tal cual.
  const texto = (t: string | null | undefined) => (t && /^[=+\-@]/.test(t) ? `'${t}` : t ?? '')
  return ms
    .sort((a, b) => (ORDEN_NIVEL[a.nivel] ?? 9) - (ORDEN_NIVEL[b.nivel] ?? 9) || Number(b.personaje === 'jugador') - Number(a.personaje === 'jugador') || a.id - b.id)
    .map((m) => [
      m.id, nombreDe(m.personaje), m.nivel, texto(m.titulo), m.estado, m.vence ?? '', m.categoria ?? '', m.semana ?? '',
      // Lo podado (descartada o «no») lleva su porqué; lo demás, vacío.
      m.estado === 'descartada' || m.estado === 'no' ? texto(m.feedback) : '',
      m.padreId ?? '', m.runId ?? '', fecha(m.creadaEn), fecha(m.cerradaEn), texto((m.detalle ?? '').slice(0, 500)),
    ])
}

/** La planilla nueva en su Drive, con todas: devuelve el link y cuántas fueron. */
export async function exportarMisiones(db: Db, o: { titulo?: string; personaje?: string; abiertas?: boolean } = {}) {
  const filas = filasDeMisiones(db, o)
  const titulo = o.titulo?.trim() || `Misiones · ${fechaLocal()}`
  const r = await (await import('./google/sheets.ts')).crearHoja(db, titulo, [COLUMNAS_MISIONES, ...filas])
  return { link: r.link, titulo: r.titulo, misiones: filas.length }
}
