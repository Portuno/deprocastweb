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

/**
 * quien: quién lo construye hoy (10/12/2026): la web y Mastropiero, Claude; la desktop y Rust, Cursor; los artefactos
 * (apps aparte, con repo propio y conectadas a Deprocast: Slop or Not, Morpheon, el móvil), Grok. Es para el aviso, no
 * un candado. artefacto: una app aparte (Fragua #415): es destino por sí misma, no una subcarpeta de la web.
 */
export const MODULOS = [
  { id: 'deprocastweb', nombre: 'Deprocast web', aqui: true, quien: 'Claude', artefacto: false },
  { id: 'deprocastmobile', nombre: 'Deprocast móvil', aqui: false, quien: 'Grok', artefacto: false },
  { id: 'deprocastdesktop', nombre: 'Deprocast Desktop', aqui: false, quien: 'Cursor', artefacto: false },
  { id: 'deprocastrust', nombre: 'Deprocast Rust', aqui: false, quien: 'Cursor', artefacto: false },
  { id: 'mastropiero', nombre: 'Mastropiero + Panteón', aqui: true, quien: 'Claude', artefacto: false },
  { id: 'academia', nombre: 'Academia', aqui: true, quien: 'Claude', artefacto: false },
  { id: 'chwit', nombre: 'Chwit', aqui: false, quien: 'Grok', artefacto: true },
  { id: 'slopornot', nombre: 'Slop or Not (Slop Curator)', aqui: false, quien: 'Grok', artefacto: true },
  { id: 'morpheon', nombre: 'Morpheon', aqui: false, quien: 'Grok', artefacto: true },
  { id: 'corruptopolis', nombre: 'Corruptópolis', aqui: false, quien: 'Claude', artefacto: true },
  { id: 'terreta', nombre: 'Terreta Hub', aqui: false, quien: 'Grok', artefacto: true },
] as const
export type ModuloId = (typeof MODULOS)[number]['id']
export const esModulo = (x: unknown): x is ModuloId => MODULOS.some((m) => m.id === x)
const modulo = (id: ModuloId) => MODULOS.find((m) => m.id === id)!

/** Lo que el título dice del módulo (solo el título: el detalle nombra proyectos al pasar). */
const POR_TITULO: [RegExp, ModuloId][] = [
  [/\bchwit\b/i, 'chwit'],
  [/\bslop\s*(or\s*not|curator|stop)\b|\bdeproslop\b/i, 'slopornot'],
  [/\bmorpheon\b/i, 'morpheon'],
  [/\bcorrupt[oó]polis\b/i, 'corruptopolis'],
  [/\bterreta\s*hub\b/i, 'terreta'],
  [/\b(deprocast\s*desktop|desktop|app de escritorio)\b/i, 'deprocastdesktop'],
  [/\b(rust|deprocastrust|versi[oó]n nativa)\b/i, 'deprocastrust'],
  [/\bpante[oó]n\b/i, 'mastropiero'],
  [/\bacademia\b/i, 'academia'],
]
// Los tableros (proyectos, tareas humanas, edificios) no se forjan: su módulo no importa, queda el de la web.
const POR_DESTINO: Record<DestinoId, ModuloId> = { web: 'deprocastweb', movil: 'deprocastmobile', desktop: 'deprocastdesktop', mastropiero: 'mastropiero', proyectos: 'deprocastweb', humanas: 'deprocastweb', edificios: 'deprocastweb' }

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
  if (conf[id]) return String(conf[id]).trim()
  // Los que se sabe dónde viven (sus remotos, 10/12/2026), del mismo dueño que la web. Slop or Not no: desde el 17/12 es
  // una app aparte que arma con Grok (Grok le trae los posteos de los sitios que elige y él los criba); Deproslop es Mesa.
  const dueno = repoWeb().split('/')[0]
  const conocido: Partial<Record<ModuloId, string>> = { chwit: 'chwit' }
  return dueno && conocido[id] ? `${dueno}/${conocido[id]}` : ''
}

/**
 * Los artefactos y proyectos con repo propio que nombra un texto (título y detalle). Si el título no decidió y el
 * detalle nombra alguno, no se archiva en la web en silencio: se pregunta (Fragua #415).
 */
export function modulosMencionados(texto: string): ModuloId[] {
  const out = new Set<ModuloId>()
  for (const [re, m] of POR_TITULO) if (re.test(texto) && !modulo(m).aqui) out.add(m)
  return [...out]
}

/** La pregunta para cuando la propuesta cayó en un módulo de acá pero su texto nombra otro con repo propio, o null. */
export function preguntaDeModulo(p: Fila): string | null {
  const m = moduloDeFila(p)
  if (!modulo(m).aqui) return null
  const otros = modulosMencionados(`${p.titulo ?? ''}\n${p.detalle ?? ''}`)
  if (!otros.length) return null
  return `Quedó en ${modulo(m).nombre}, pero nombra ${otros.map((o) => modulo(o).nombre).join(' y ')}: ¿va ${otros.length === 1 ? 'ahí' : 'a alguno de esos'}? Si es así, cambiá su módulo.`
}

export const quienConstruye = (id: ModuloId) => modulo(id).quien
export const nombreDeModulo = (id: ModuloId) => modulo(id).nombre

/** Por qué un módulo no se forja acá (vive en otro repo), o null. */
export function porQueNoSeForjaModulo(db: Db | null, id: ModuloId): string | null {
  const m = modulo(id)
  if (m.aqui) return null
  const repo = repoDeModulo(db, id)
  return `${m.nombre} vive en su propio repo${repo ? ` (${repo})` : ''} y lo construye ${m.quien}: no se forja acá. Pasásela a ${m.quien}; cuando un commit de ese repo diga «Fragua #N», se cierra sola.`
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
