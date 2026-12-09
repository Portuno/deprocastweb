/**
 * Fragua #384: las tareas del plan (sus misiones con fecha: lo que el parte avisa como «vencido») se sueltan o se corren
 * de fecha desde el chat, por id, por título o todas las de un proyecto, con su motivo. El parte solo mira las activas,
 * así que lo soltado no vuelve, y lo corrido sale de nuevo recién con la fecha nueva.
 */
import { fechaLocal, type Db } from './db.ts'
import { actualizarMision, leerMision, listarMisiones, type Mision } from './misiones.ts'

const norm = (s: string) => s.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9ñ ]+/g, ' ').replace(/\s+/g, ' ').trim()
const palabras = (s: string) => norm(s).split(' ').filter((w) => w.length >= 3)

export type BusquedaTarea = { id?: number | null; titulo?: string | null; proyecto?: number | null }
export type Tarea = { id: number; titulo: string; vence: string | null; estado: string }
export type ResultadoTareas = { tareas: Tarea[] } | { ambiguas: Tarea[]; aviso: string }

const corta = (m: Mision): Tarea => ({ id: m.id, titulo: m.titulo, vence: m.vence, estado: m.estado })

/**
 * Las tareas que nombra: el id manda; si no, el título (igual, contenido o con la mayoría de sus palabras); con un
 * proyecto, todas las suyas con fecha que vencen hasta pasado mañana («soltá todo lo de X»). Solo las activas del jugador
 * y nunca la principal.
 */
export function buscarTareasPlan(db: Db, b: BusquedaTarea, ahora = Date.now()): ResultadoTareas {
  if (b.id) {
    const m = leerMision(db, b.id)
    if (!m || m.personaje !== 'jugador') throw new Error(`No existe la tarea ${b.id}`)
    if (m.nivel === 'principal') throw new Error('La principal no se suelta ni se corre desde acá')
    return { tareas: [corta(m)] }
  }
  let activas = listarMisiones(db, { personaje: 'jugador', estados: ['activa'] }).filter((m) => m.nivel !== 'principal')
  if (b.proyecto) {
    activas = activas.filter((m) => m.entidadId === b.proyecto)
    if (!b.titulo?.trim()) {
      const tope = fechaLocal(ahora + 2 * 86_400_000)
      return { tareas: activas.filter((m) => m.vence && m.vence <= tope).map(corta) }
    }
  }
  const q = norm(b.titulo ?? '')
  if (!q) throw new Error('Decime cuál: id, título o proyecto')
  const exactas = activas.filter((m) => norm(m.titulo) === q)
  if (exactas.length) return elegir(exactas)
  const contienen = activas.filter((m) => { const t = norm(m.titulo); return t.includes(q) || (q.length >= 8 && q.includes(t)) })
  if (contienen.length) return elegir(contienen)
  const pq = palabras(q)
  const parecidas = pq.length ? activas.filter((m) => { const pt = new Set(palabras(m.titulo)); return pq.filter((w) => pt.has(w)).length / pq.length >= 0.6 }) : []
  if (parecidas.length) return elegir(parecidas)
  throw new Error(`No encuentro una tarea activa «${b.titulo}» (ver_misiones lista las que hay)`)
}

/** Si hay una sola, esa; si hay varias, primero las que tienen fecha (las del parte); si siguen siendo varias, pregunta. */
function elegir(ms: Mision[]): ResultadoTareas {
  const conFecha = ms.filter((m) => m.vence)
  const pool = conFecha.length ? conFecha : ms
  if (pool.length === 1) return { tareas: [corta(pool[0])] }
  return { ambiguas: pool.slice(0, 8).map(corta), aviso: 'Hay varias que encajan: preguntale cuál (o pasá el id).' }
}

/** Lo que se avisó de una tarea ya no cuenta: al correrla de fecha vuelve a poder avisarse cuando llegue. */
const olvidarAvisos = (db: Db, id: number) => db.prepare(`DELETE FROM alertas WHERE clave LIKE ?`).run(`vence:${id}:%`)

export function descartarTareasPlan(db: Db, b: BusquedaTarea, motivo: string | null, o: { ahora?: number; por?: string } = {}): ResultadoTareas {
  const r = buscarTareasPlan(db, b, o.ahora)
  if ('ambiguas' in r) return r
  const nota = motivo?.trim() ? `Soltada: ${motivo.trim()}` : 'Soltada'
  return { tareas: r.tareas.map((t) => corta(actualizarMision(db, t.id, { estado: 'descartada', feedback: nota }, { por: o.por ?? 'mastropiero', ahora: o.ahora }))) }
}

export function moverTareasPlan(db: Db, b: BusquedaTarea, fecha: string, o: { ahora?: number; por?: string; motivo?: string | null } = {}): ResultadoTareas {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(fecha) || Number.isNaN(Date.parse(`${fecha}T12:00:00`))) throw new Error(`Fecha inválida: «${fecha}» (YYYY-MM-DD)`)
  const r = buscarTareasPlan(db, b, o.ahora)
  if ('ambiguas' in r) return r
  return {
    tareas: r.tareas.map((t) => {
      olvidarAvisos(db, t.id)
      const c = o.motivo?.trim() ? { vence: fecha, feedback: `Corrida al ${fecha}: ${o.motivo.trim()}` } : { vence: fecha }
      return corta(actualizarMision(db, t.id, c, { por: o.por ?? 'mastropiero', ahora: o.ahora }))
    }),
  }
}
