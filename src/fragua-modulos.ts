/**
 * Las forjas por módulo (Fragua #366): cada propuesta y cada forja dicen a qué módulo van, y la Forja las muestra
 * juntas por módulo.
 * - Los que viven en este repo (la web, Mastropiero con el Panteón, la Academia) se forjan acá, en su rama fragua/<n>.
 * - Los que tienen su propio repo (el móvil, la versión en Rust, Chwit, Corruptópolis, Terreta Hub) no se forjan acá: la
 *   copia de este código no los lleva. Se copian para Claude Code en su repo y se cierran con el commit «Fragua #N».
 * El repo de cada uno sale de MASTRO_REPO_<ID> o del ajuste fragua_repos ({"chwit": "dueño/repo"}); sin eso, no se
 * inventa.
 * El módulo de una propuesta es el que se eligió (queda registro del anterior). Si no se eligió, sale del título; si el
 * título no lo dice, sale de su sección.
 */
import type { Db } from './db.ts'
import { ajuste, json } from './db.ts'
import { destinoDeFila, repoMovil, repoWeb, type DestinoId } from './fragua-destinos.ts'

export const MODULOS = [
  { id: 'deprocastweb', nombre: 'Deprocast web', aqui: true },
  { id: 'deprocastmobile', nombre: 'Deprocast móvil', aqui: false },
  { id: 'deprocastrust', nombre: 'Deprocast Rust', aqui: false },
  { id: 'mastropiero', nombre: 'Mastropiero + Panteón', aqui: true },
  { id: 'academia', nombre: 'Academia', aqui: true },
  { id: 'chwit', nombre: 'Chwit', aqui: false },
  { id: 'corruptopolis', nombre: 'Corruptópolis', aqui: false },
  { id: 'terreta', nombre: 'Terreta Hub', aqui: false },
] as const
export type ModuloId = (typeof MODULOS)[number]['id']
export const esModulo = (x: unknown): x is ModuloId => MODULOS.some((m) => m.id === x)
const modulo = (id: ModuloId) => MODULOS.find((m) => m.id === id)!

/** Lo que el título dice del módulo (solo el título: el detalle nombra proyectos al pasar). */
const POR_TITULO: [RegExp, ModuloId][] = [
  [/\bchwit\b/i, 'chwit'],
  [/\bcorrupt[oó]polis\b/i, 'corruptopolis'],
  [/\bterreta\s*hub\b/i, 'terreta'],
  [/\b(rust|deprocastrust|versi[oó]n nativa)\b/i, 'deprocastrust'],
  [/\bpante[oó]n\b/i, 'mastropiero'],
  [/\bacademia\b/i, 'academia'],
]
const POR_DESTINO: Record<DestinoId, ModuloId> = { web: 'deprocastweb', movil: 'deprocastmobile', mastropiero: 'mastropiero' }

type Fila = { modulo?: string | null; destino?: string | null; area?: string | null; titulo?: string | null; detalle?: string | null }

/** El módulo de una propuesta: el elegido, el que dice su título, o el de su sección. */
export function moduloDeFila(p: Fila): ModuloId {
  if (esModulo(p.modulo)) return p.modulo
  const titulo = String(p.titulo ?? '').split('\n')[0]
  for (const [re, m] of POR_TITULO) if (re.test(titulo)) return m
  return POR_DESTINO[destinoDeFila(p)]
}

/** El repo de un módulo (dueño/nombre), o '' si no está dicho. */
export function repoDeModulo(db: Db | null, id: ModuloId): string {
  if (id === 'deprocastweb' || id === 'mastropiero' || id === 'academia') return repoWeb()
  if (id === 'deprocastmobile') return repoMovil()
  const env = process.env[`MASTRO_REPO_${id.toUpperCase()}`]?.trim()
  if (env) return env
  const conf = db ? json<Record<string, string>>(ajuste(db, 'fragua_repos'), {}) ?? {} : {}
  return String(conf[id] ?? '').trim()
}

/** Por qué un módulo no se forja acá (vive en otro repo), o null. */
export function porQueNoSeForjaModulo(db: Db | null, id: ModuloId): string | null {
  const m = modulo(id)
  if (m.aqui) return null
  const repo = repoDeModulo(db, id)
  return `${m.nombre} vive en su propio repo${repo ? ` (${repo})` : ''}: no se forja acá. Copiala para Claude Code; cuando el commit diga «Fragua #N», se cierra sola.`
}

/** Cambia el módulo dejando registro del anterior (en propuestas_areas, con «modulo:» delante). */
export function cambiarModulo(db: Db, id: number, m: string, por: string, ahora = Date.now()) {
  if (!esModulo(m)) throw new Error(`El módulo tiene que ser uno de: ${MODULOS.map((x) => x.id).join(', ')}`)
  const p = db.prepare('SELECT modulo, destino, area, titulo, detalle FROM propuestas WHERE id = ?').get(id) as Fila | undefined
  if (!p) throw new Error(`No existe la propuesta ${id}`)
  const antes = moduloDeFila(p)
  if (p.modulo === m) return { id, modulo: m, cambio: false }
  db.prepare('INSERT INTO propuestas_areas (propuesta_id, de, a, por, en) VALUES (?, ?, ?, ?, ?)').run(id, `modulo:${antes}`, `modulo:${m}`, por, ahora)
  db.prepare('UPDATE propuestas SET modulo = ? WHERE id = ?').run(m, id)
  return { id, modulo: m, cambio: antes !== m }
}

/** El módulo de una forja: el de su propuesta, o el que dice su pedido. */
export function moduloDeForja(db: Db, f: { propuestaId: number | null; pedido: string }): ModuloId {
  const p = f.propuestaId ? (db.prepare('SELECT modulo, destino, area, titulo, detalle FROM propuestas WHERE id = ?').get(f.propuestaId) as Fila | undefined) : undefined
  return moduloDeFila(p ?? { titulo: f.pedido.split('\n')[0], detalle: f.pedido })
}

/** Los módulos con su repo, si se forjan acá y cuántas propuestas abiertas tiene cada uno. */
export function modulosConCuenta(db: Db) {
  const n = new Map<ModuloId, number>()
  for (const p of db.prepare(`SELECT modulo, destino, area, titulo, detalle FROM propuestas WHERE estado = 'abierta'`).all() as Fila[]) {
    const m = moduloDeFila(p)
    n.set(m, (n.get(m) ?? 0) + 1)
  }
  return MODULOS.map((m) => { const repo = repoDeModulo(db, m.id); return { ...m, repo, url: repo ? `https://github.com/${repo}` : null, abiertas: n.get(m.id) ?? 0 } })
}

/** Si una propuesta no se forja por su módulo (para decirlo antes de largar la forja), o null. */
export function noSeForjaPorModulo(db: Db, id: number | null | undefined): string | null {
  if (!id) return null
  const p = db.prepare('SELECT modulo, destino, area, titulo, detalle FROM propuestas WHERE id = ?').get(id) as Fila | undefined
  return p ? porQueNoSeForjaModulo(db, moduloDeFila(p)) : null
}
