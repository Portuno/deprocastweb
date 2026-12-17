/**
 * Encargos a los artefactos (Fragua #416): la vía para que Mastropiero les mande órdenes a Slop or Not, Chwit, Morpheon
 * y los que vengan, desde el chat.
 * - Mastropiero deja la orden (encargar_a_artefacto) con su destino y su origen (el canal y la charla de donde salió).
 * - La app del artefacto, conectada en Apps conectadas con el permiso «encargos», la lee por la API
 *   (GET /api/apps/encargos), la toma (POST …/encargos/<id>/tomar) y la cierra con su respuesta (POST …/encargos/<id>).
 * - La respuesta vuelve a la charla de donde salió, como un mensaje de Mastropiero (y por sus canales).
 * Un artefacto sin app conectada no pierde la orden: queda en cola hasta que una se conecte y la lea.
 */
import type { Db } from './db.ts'
import type { App } from './apps.ts'
import { MODULOS, esModulo, modulosMencionados } from './fragua-modulos.ts'

export type EstadoEncargo = 'pendiente' | 'tomado' | 'hecho' | 'fallido' | 'cancelado'
export type Encargo = {
  id: number; destino: string; artefacto: string; orden: string; contexto: string | null; origen: string; conversacionId: number | null
  estado: EstadoEncargo; respuesta: string | null; app: string | null; creadoEn: number; tomadoEn: number | null; resueltoEn: number | null
}

/** El nombre de algo en minúsculas, sin tildes ni espacios: «Slop or Not» → «slopornot». */
export const clave = (x: string) => String(x ?? '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, '')

const ARTEFACTOS = MODULOS.filter((m) => m.artefacto)
const nombreDe = (destino: string, apps: { nombre: string }[] = []) =>
  ARTEFACTOS.find((m) => m.id === destino)?.nombre.replace(/\s*\(.*\)$/, '') ?? apps.find((a) => clave(a.nombre) === destino)?.nombre ?? destino

/** Las apps vivas que leen encargos (permiso «encargos»). */
function appsQueLeen(db: Db): { id: number; nombre: string }[] {
  return (db.prepare(`SELECT id, nombre, permisos FROM apps_conectadas WHERE revocada_en IS NULL`).all() as { id: number; nombre: string; permisos: string }[])
    .filter((a) => { try { return (JSON.parse(a.permisos) as string[]).includes('encargos') } catch { return false } })
}

/** Los destinos que lee una app: su propio nombre y el artefacto que su nombre dice («Slop or Not app» → slopornot). */
export function destinosDeApp(app: { nombre: string }): string[] {
  const propio = clave(app.nombre)
  const xs = new Set<string>([propio, ...modulosMencionados(app.nombre)])
  if (propio.length >= 4) for (const m of ARTEFACTOS) if (propio.startsWith(m.id) || clave(m.nombre).startsWith(propio)) xs.add(m.id)
  return [...xs].filter(Boolean)
}

/** El destino de un pedido: un artefacto conocido (por id o por nombre) o una app conectada con «encargos». */
export function destinoDe(db: Db, artefacto: string): { destino: string; nombre: string } {
  const x = String(artefacto ?? '').trim()
  const k = clave(x)
  if (!k) throw new Error('¿A qué artefacto va el encargo?')
  const apps = appsQueLeen(db)
  const m = esModulo(k) && ARTEFACTOS.some((a) => a.id === k) ? k : modulosMencionados(x)[0] ?? (k.length >= 4 ? ARTEFACTOS.find((a) => clave(a.nombre).startsWith(k) || k.startsWith(a.id))?.id : undefined)
  if (m) return { destino: m, nombre: nombreDe(m) }
  const app = apps.find((a) => destinosDeApp(a).includes(k))
  if (app) return { destino: clave(app.nombre), nombre: app.nombre }
  throw new Error(`No conozco el artefacto «${x}». Los que hay: ${[...ARTEFACTOS.map((a) => nombreDe(a.id)), ...apps.map((a) => a.nombre)].join(', ')}.`)
}

const deFila = (r: any): Encargo => ({
  id: r.id, destino: r.destino, artefacto: r.artefacto ?? nombreDe(r.destino), orden: r.orden, contexto: r.contexto, origen: r.origen, conversacionId: r.conversacion_id,
  estado: r.estado, respuesta: r.respuesta, app: r.app ?? null, creadoEn: r.creado_en, tomadoEn: r.tomado_en, resueltoEn: r.resuelto_en,
})
const SELECT = `SELECT e.*, a.nombre AS app FROM artefacto_encargos e LEFT JOIN apps_conectadas a ON a.id = e.app_id`
const leerUno = (db: Db, id: number) => { const r = db.prepare(`${SELECT} WHERE e.id = ?`).get(id); return r ? deFila(r) : null }

/** Deja una orden para un artefacto. Dice si hay una app conectada que la vaya a leer. */
export function encargar(db: Db, e: { artefacto: string; orden: string; contexto?: string | null; origen?: string | null; conversacionId?: number | null }, ahora = Date.now()): { encargo: Encargo; conectada: boolean; aviso?: string } {
  const { destino, nombre } = destinoDe(db, e.artefacto)
  const orden = String(e.orden ?? '').trim()
  if (orden.length < 3) throw new Error('¿Qué le pido? La orden vino vacía.')
  const id = Number(db.prepare(`INSERT INTO artefacto_encargos (destino, orden, contexto, origen, conversacion_id, estado, creado_en) VALUES (?, ?, ?, ?, ?, 'pendiente', ?)`)
    .run(destino, orden.slice(0, 4000), String(e.contexto ?? '').trim().slice(0, 8000) || null, String(e.origen ?? 'chat').slice(0, 40), e.conversacionId ?? null, ahora).lastInsertRowid)
  const conectada = appsQueLeen(db).some((a) => destinosDeApp(a).includes(destino))
  return {
    encargo: { ...leerUno(db, id)!, artefacto: nombre }, conectada,
    ...(conectada ? {} : { aviso: `${nombre} todavía no tiene una app conectada que lea encargos: queda en cola hasta que se conecte (Apps conectadas, permiso «encargos»).` }),
  }
}

/** Los encargos, los más nuevos primero (de un artefacto y en un estado, si se dice). */
export function listarEncargos(db: Db, o: { artefacto?: string | null; estado?: string | null; limite?: number } = {}): Encargo[] {
  const where: string[] = []
  const args: (string | number)[] = []
  if (o.artefacto) { where.push('e.destino = ?'); args.push(destinoDe(db, o.artefacto).destino) }
  if (o.estado) { where.push('e.estado = ?'); args.push(o.estado) }
  return (db.prepare(`${SELECT} ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY e.id DESC LIMIT ?`).all(...args, Math.min(Math.max(o.limite ?? 20, 1), 100)) as any[]).map(deFila)
}

/** Lo que una app tiene para hacer: lo pendiente de sus destinos y lo que ya tomó ella, los más viejos primero. */
export function encargosDeApp(db: Db, app: App): Encargo[] {
  const ds = destinosDeApp(app)
  return (db.prepare(`${SELECT} WHERE e.destino IN (${ds.map(() => '?').join(',')}) AND (e.estado = 'pendiente' OR (e.estado = 'tomado' AND e.app_id = ?)) ORDER BY e.id LIMIT 50`)
    .all(...ds, app.id) as any[]).map(deFila)
}

function deLaApp(db: Db, app: App, id: number): Encargo {
  const e = leerUno(db, id)
  if (!e || !destinosDeApp(app).includes(e.destino)) throw new Error(`No hay un encargo ${id} para ${app.nombre}`)
  return e
}

/** La app avisa que lo empezó (así no lo toma otra). */
export function tomarEncargo(db: Db, app: App, id: number, ahora = Date.now()): Encargo {
  const e = deLaApp(db, app, id)
  if (e.estado === 'tomado' && e.app === app.nombre) return e
  if (e.estado !== 'pendiente') throw new Error(`El encargo ${id} ya está ${e.estado}`)
  db.prepare(`UPDATE artefacto_encargos SET estado = 'tomado', app_id = ?, tomado_en = ? WHERE id = ? AND estado = 'pendiente'`).run(app.id, ahora, id)
  return leerUno(db, id)!
}

/** La app lo cierra (hecho o fallido) con su respuesta, que vuelve a la charla de donde salió la orden. */
export async function cerrarEncargo(db: Db, app: App, id: number, c: { estado?: string; respuesta?: string | null }, ahora = Date.now()): Promise<Encargo> {
  const e = deLaApp(db, app, id)
  const estado = c.estado === 'fallido' ? 'fallido' : 'hecho'
  if (!['pendiente', 'tomado'].includes(e.estado)) throw new Error(`El encargo ${id} ya está ${e.estado}`)
  if (e.estado === 'tomado' && e.app && e.app !== app.nombre) throw new Error(`El encargo ${id} lo tomó ${e.app}`)
  const respuesta = String(c.respuesta ?? '').trim().slice(0, 8000) || null
  db.prepare(`UPDATE artefacto_encargos SET estado = ?, respuesta = ?, app_id = ?, tomado_en = COALESCE(tomado_en, ?), resuelto_en = ? WHERE id = ?`).run(estado, respuesta, app.id, ahora, ahora, id)
  const chat = await import('./chat/index.ts')
  const cid = e.conversacionId && db.prepare('SELECT 1 FROM conversaciones WHERE id = ?').get(e.conversacionId) ? e.conversacionId : chat.conversacionHoy(db).id
  const orden = e.orden.length > 120 ? `${e.orden.slice(0, 117)}…` : e.orden
  chat.mensajeDeMastropiero(db, cid, `${estado === 'hecho' ? '✅' : '⚠️'} ${app.nombre} ${estado === 'hecho' ? 'hizo' : 'no pudo con'} el encargo #${id} («${orden}»)${respuesta ? `:\n\n${respuesta}` : '.'}`, { clave: `encargo:${id}` }, ahora)
  return leerUno(db, id)!
}

/** Él se arrepiente: lo que nadie cerró todavía se cancela. */
export function cancelarEncargo(db: Db, id: number, ahora = Date.now()): Encargo {
  const e = leerUno(db, id)
  if (!e) throw new Error(`No existe el encargo ${id}`)
  if (!['pendiente', 'tomado'].includes(e.estado)) throw new Error(`El encargo ${id} ya está ${e.estado}`)
  db.prepare(`UPDATE artefacto_encargos SET estado = 'cancelado', resuelto_en = ? WHERE id = ?`).run(ahora, id)
  return leerUno(db, id)!
}

/** Para ver_superficies: cuántos artefactos leen encargos y cuántos hay en cola. */
export function estadoEncargos(db: Db): { conectados: string[]; pendientes: number } {
  return {
    conectados: appsQueLeen(db).map((a) => a.nombre),
    pendientes: (db.prepare(`SELECT COUNT(*) AS n FROM artefacto_encargos WHERE estado IN ('pendiente', 'tomado')`).get() as { n: number }).n,
  }
}
