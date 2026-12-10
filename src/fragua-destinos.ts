/**
 * Para dónde va cada propuesta de La Fragua (pedido del 2/12/2026): tres secciones separadas.
 * - web: este código (el servidor, la pantalla web, los datos, las rutinas). Se forja como siempre.
 * - movil: la app del teléfono, que vive en su propio repo. La Fragua no la forja (su copia no lleva ese código): se
 *   copia para Claude Code y se cierra sola cuando un commit del repo del móvil la nombra («Fragua #N»).
 * - mastropiero: el cerebro (cómo piensa, habla y decide: prompt, voz, memoria, contexto, herramientas, modelos). Su
 *   código vive acá, así que se forja como la web, pero se lista aparte.
 * La que no dice su destino lo toma de su texto (y de su categoría); el cambio a mano queda registrado.
 */
import fs from 'node:fs'
import path from 'node:path'
import type { Db } from './db.ts'

export const DESTINOS = [
  { id: 'web', nombre: 'Web', cubre: 'el servidor, la pantalla web, los datos, las rutinas y los conectores', forja: true },
  { id: 'movil', nombre: 'Móvil', cubre: 'la app del teléfono: pantallas, menú, botones, avisos, el APK', forja: false },
  { id: 'mastropiero', nombre: 'Mastropiero', cubre: 'el cerebro: cómo piensa, habla y decide (prompt, voz, memoria, contexto, herramientas, modelos)', forja: true },
] as const
export type DestinoId = (typeof DESTINOS)[number]['id']
export const DESTINO_IDS = DESTINOS.map((d) => d.id) as DestinoId[]
export const esDestino = (x: unknown): x is DestinoId => DESTINO_IDS.includes(x as DestinoId)

/** Lo que es claramente de la app del teléfono (gana siempre: esa no se puede forjar acá). */
const MOVIL_FUERTE = /\b(apk|expo|depromobile|fragua mobile|deprocast mobile|app (m[oó]vil|del (tel[eé]fono|celu(lar)?))|android|ota)\b/i
/** Lo que suele ser del teléfono cuando habla de pantalla (botones, menú, galería y cámara). */
const MOVIL = /\b(m[oó]vil|celu(lar)?|tel[eé]fono|mobile|galer[ií]a\s*·\s*c[aá]mara|pantalla chica|widget)\b/i
/** Lo que es del cerebro: cómo contesta, qué trae al contexto, su memoria, sus modelos, sus herramientas. */
const CEREBRO = /\bmastropiero\b|\bprompt|personalidad|\bsu voz\b|\btono\b|\bcontest(a|e|ar)\b|\brespuestas?\b|razona|memoria|alucin|invent(a|ó)|\bmcp\b|contextualiz|lineamientos|de usted|proponer_mejora|pedir_herramientas|herramientas? del chat|el chat\b/i

/**
 * El destino de una propuesta: el que dijo (si es uno de los tres), o el de su texto. Lo del teléfono va primero (no
 * se forja acá); lo de la categoría «chat» (Mastropiero, su voz) o lo que en el título habla de cómo piensa y contesta, al
 * cerebro;
 * lo demás, a la web.
 */
export function destinoDe(destino: unknown, area: string | null | undefined, texto = ''): DestinoId {
  const d = String(destino ?? '').trim().toLowerCase().replace('móvil', 'movil')
  if (esDestino(d)) return d
  if (MOVIL_FUERTE.test(texto)) return 'movil'
  // Por el título nomás: el detalle de casi todas nombra a Mastropiero (es quien las escribe).
  if (area === 'chat' || CEREBRO.test(texto.split('\n')[0])) return 'mastropiero'
  if (area === 'pantalla' && MOVIL.test(texto)) return 'movil'
  return 'web'
}

type Fila = { destino?: string | null; area?: string | null; titulo?: string | null; detalle?: string | null }
/** El destino de una fila de propuestas (la guardada, o la de su texto). */
export const destinoDeFila = (p: Fila): DestinoId => destinoDe(p.destino, p.area, `${p.titulo ?? ''}\n${p.detalle ?? ''}`)

/** Cambia el destino dejando registro del anterior (en propuestas_areas, con «destino:» delante). */
export function cambiarDestino(db: Db, id: number, destino: string, por: string, ahora = Date.now()) {
  if (!esDestino(destino)) throw new Error(`El destino tiene que ser uno de los tres: ${DESTINO_IDS.join(', ')}`)
  const p = db.prepare('SELECT destino, area, titulo, detalle FROM propuestas WHERE id = ?').get(id) as Fila | undefined
  if (!p) throw new Error(`No existe la propuesta ${id}`)
  const antes = destinoDeFila(p)
  if (p.destino === destino) return { id, destino, cambio: false }
  db.prepare('INSERT INTO propuestas_areas (propuesta_id, de, a, por, en) VALUES (?, ?, ?, ?, ?)').run(id, `destino:${antes}`, `destino:${destino}`, por, ahora)
  db.prepare('UPDATE propuestas SET destino = ? WHERE id = ?').run(destino, id)
  return { id, destino, cambio: antes !== destino }
}

/** Por qué no se forja una propuesta por su destino (las del teléfono), o null. */
export function porQueNoSeForjaDestino(d: DestinoId): string | null {
  return d === 'movil' ? `Las del móvil no se forjan acá: la app vive en su propio repo (${repoMovil() || 'el del móvil'}). Copiala para Claude Code; cuando el commit diga «Fragua #N», se cierra sola.` : null
}

/** El repo de la web: MASTRO_REPO, o el origin de este checkout (leído de .git/config, sin lanzar git). */
export function repoWeb(dir = process.cwd()): string {
  const env = process.env.MASTRO_REPO?.trim()
  if (env) return env
  try {
    const conf = fs.readFileSync(path.join(dir, '.git', 'config'), 'utf8')
    const m = /\[remote "origin"\][^[]*?url\s*=\s*(?:https:\/\/github\.com\/|git@github\.com:)([^\s]+?)(?:\.git)?\s*$/m.exec(conf)
    return m?.[1] ?? ''
  } catch { return '' }
}
/** El repo del móvil: MASTRO_REPO_MOVIL, o el del mismo dueño que la web. */
export function repoMovil(): string {
  const env = process.env.MASTRO_REPO_MOVIL?.trim()
  if (env) return env
  const dueno = repoWeb().split('/')[0]
  return dueno ? `${dueno}/depromobile` : ''
}
const enlace = (r: string) => (r ? `https://github.com/${r}` : null)

/** Los tres con cuántas abiertas y urgentes tiene cada uno, y el link a su repo. */
export function destinosConCuenta(db: Db) {
  const filas = db.prepare(`SELECT destino, area, titulo, detalle, prioridad FROM propuestas WHERE estado = 'abierta'`).all() as (Fila & { prioridad: string | null })[]
  const cuenta = new Map<DestinoId, { n: number; altas: number }>()
  for (const p of filas) {
    const d = destinoDeFila(p)
    const c = cuenta.get(d) ?? { n: 0, altas: 0 }
    c.n++
    if (p.prioridad === 'alta') c.altas++
    cuenta.set(d, c)
  }
  const repos: Record<DestinoId, string> = { web: repoWeb(), movil: repoMovil(), mastropiero: repoWeb() }
  return DESTINOS.map((d) => ({ ...d, abiertas: cuenta.get(d.id)?.n ?? 0, altas: cuenta.get(d.id)?.altas ?? 0, repo: repos[d.id], url: enlace(repos[d.id]) }))
}

/**
 * Una propuesta escrita a mano en una sección de La Fragua (sobre todo la del móvil, que no se forja: queda anotada para
 * Claude Code y se cierra con su commit). La categoría sale del texto; si no encaja, la de su sección.
 */
export async function proponerAMano(db: Db, b: { titulo?: unknown; detalle?: unknown; destino?: unknown; prioridad?: unknown }, ahora = Date.now()) {
  const titulo = String(b.titulo ?? '').trim().slice(0, 200)
  const detalle = String(b.detalle ?? '').trim()
  if (!titulo) throw new Error('Falta qué cambiar')
  const destino = destinoDe(b.destino, null, `${titulo}\n${detalle}`)
  const { areaOPorOrigen } = await import('./fragua-areas.ts')
  const area = areaOPorOrigen(null, `${titulo}\n${detalle}`, destino === 'mastropiero' ? 'chat' : 'pantalla')
  const prioridad = ['alta', 'media', 'baja'].includes(String(b.prioridad)) ? String(b.prioridad) : 'media'
  const r = db.prepare(`INSERT INTO propuestas (titulo, detalle, area, destino, prioridad, estado, origen, superficie, creada_en) VALUES (?, ?, ?, ?, ?, 'abierta', 'mano', 'web', ?)`).run(titulo, detalle, area, destino, prioridad, ahora)
  return { id: Number(r.lastInsertRowid), destino, area }
}

/** Por qué no se forja la propuesta id por su sección (para avisar en el momento, antes de largar la forja), o null. */
export function noSeForjaPropuesta(db: Db, id: number | null | undefined): string | null {
  if (!id) return null
  const p = db.prepare('SELECT destino, area, titulo, detalle FROM propuestas WHERE id = ?').get(id) as Fila | undefined
  return p ? porQueNoSeForjaDestino(destinoDeFila(p)) : null
}
