/**
 * Para dónde va cada propuesta de La Fragua (pedido del 2/12/2026): tres secciones separadas.
 * - web: este código (el servidor, la pantalla web, los datos, las rutinas). Se forja como siempre.
 * - movil: la app del teléfono, que vive en su propio repo. La Fragua no la forja (su copia no lleva ese código): se
 *   copia para Claude Code y se cierra sola cuando un commit del repo del móvil la nombra («Fragua #N»).
 * - desktop (22/12/2026): Deprocast Desktop, la app de escritorio (edificios, módulos apilables, la compu y la TV). La
 *   arma Cursor en su repo: no se forja acá, igual que el móvil.
 * - mastropiero: el cerebro (cómo piensa, habla y decide: prompt, voz, memoria, contexto, herramientas, modelos). Su
 *   código vive acá, así que se forja como la web, pero se lista aparte.
 * La que no dice su destino lo toma de su texto (y de su categoría); el cambio a mano queda registrado.
 *
 * Y tres tableros (18/12/2026), que no son código para forjar sino lo que sale de hablar con Mastropiero para que él lo
 * evalúe: proyectos (ideas de cada proyecto, por su nombre), humanas (lo que le toca hacer a él) y edificios (Academia,
 * La Fragua, el Panteón, Ludus…). Cada nota lleva «sobre» qué proyecto o edificio es; el texto nunca manda acá solo.
 */
import fs from 'node:fs'
import path from 'node:path'
import { ajuste, type Db } from './db.ts'

export const DESTINOS = [
  { id: 'web', nombre: 'Web', cubre: 'el servidor, la pantalla web, los datos, las rutinas y los conectores', forja: true, tablero: false },
  { id: 'movil', nombre: 'Móvil', cubre: 'la app del teléfono: pantallas, menú, botones, avisos, el APK', forja: false, tablero: false },
  { id: 'desktop', nombre: 'Desktop', cubre: 'Deprocast Desktop, la app de escritorio: edificios, módulos apilables, la compu y la TV', forja: false, tablero: false },
  { id: 'mastropiero', nombre: 'Mastropiero', cubre: 'el cerebro: cómo piensa, habla y decide (prompt, voz, memoria, contexto, herramientas, modelos)', forja: true, tablero: false },
  { id: 'proyectos', nombre: 'Proyectos', cubre: 'ideas y pendientes de cada proyecto, por su nombre', forja: false, tablero: true },
  { id: 'humanas', nombre: 'Tareas humanas', cubre: 'lo que te toca hacer a vos: revisar algo, mandar un correo, decidir', forja: false, tablero: true },
  { id: 'edificios', nombre: 'Edificios', cubre: 'Academia, La Fragua, el Panteón, Ludus y los que vengan', forja: false, tablero: true },
] as const
export type DestinoId = (typeof DESTINOS)[number]['id']
export const DESTINO_IDS = DESTINOS.map((d) => d.id) as DestinoId[]
export const esDestino = (x: unknown): x is DestinoId => DESTINO_IDS.includes(x as DestinoId)
/** Los tableros: notas para que él evalúe, no cambios de código. */
export const TABLEROS = DESTINOS.filter((d) => d.tablero).map((d) => d.id) as DestinoId[]
export const esTablero = (d: unknown) => TABLEROS.includes(d as DestinoId)

/** Los edificios que se conocen (el resto entra con el nombre que traiga). */
export const EDIFICIOS: [RegExp, string][] = [
  [/\bacademia\b/i, 'Academia'],
  [/\b(la )?fragua\b/i, 'La Fragua'],
  [/\b(el )?pante[oó]n\b/i, 'El Panteón'],
  [/\bludus\b/i, 'Ludus'],
]
const plano = (x: string) => x.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/\s+/g, ' ').trim()

/**
 * Sobre qué proyecto o edificio es una nota: el que dijo (con el nombre como está guardado, si ya existe) o el que
 * nombra su texto. Las tareas humanas no llevan (salvo que diga de qué proyecto son).
 */
export function sobreDe(db: Db, destino: DestinoId, sobre: unknown, texto = ''): string | null {
  const dicho = String(sobre ?? '').trim().slice(0, 80)
  if (destino === 'edificios') {
    for (const [re, nombre] of EDIFICIOS) if (re.test(dicho || texto)) return nombre
    return dicho || null
  }
  if (destino !== 'proyectos' && destino !== 'humanas') return null
  const proyectos = (db.prepare('SELECT nombre FROM proyectos').all() as { nombre: string }[]).map((p) => p.nombre)
  if (dicho) return proyectos.find((n) => plano(n) === plano(dicho)) ?? dicho
  // Sin decirlo: el proyecto que nombra el texto (el nombre más largo gana: «Corruptópolis 2» antes que «Corruptópolis»).
  const t = ` ${plano(texto)} `
  return proyectos.filter((n) => plano(n).length >= 3 && t.includes(` ${plano(n)}`)).sort((a, b) => b.length - a.length)[0] ?? null
}

/** Lo que es claramente de la app del teléfono (gana siempre: esa no se puede forjar acá). */
const MOVIL_FUERTE = /\b(apk|expo|depromobile|fragua mobile|deprocast mobile|app (m[oó]vil|del (tel[eé]fono|celu(lar)?))|android|ota)\b/i
/** Lo que suele ser del teléfono cuando habla de pantalla (botones, menú, galería y cámara). */
const DESKTOP = /\b(deprocast\s*desktop|desktop|app de escritorio)\b/i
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
  // Lo del escritorio, por el título (el detalle de Desktop nombra al móvil al pasar, y al revés).
  if (DESKTOP.test(texto.split('\n')[0])) return 'desktop'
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
  if (!esDestino(destino)) throw new Error(`El destino tiene que ser uno de estos: ${DESTINO_IDS.join(', ')}`)
  const p = db.prepare('SELECT destino, area, titulo, detalle FROM propuestas WHERE id = ?').get(id) as Fila | undefined
  if (!p) throw new Error(`No existe la propuesta ${id}`)
  const antes = destinoDeFila(p)
  if (p.destino === destino) return { id, destino, cambio: false }
  db.prepare('INSERT INTO propuestas_areas (propuesta_id, de, a, por, en) VALUES (?, ?, ?, ?, ?)').run(id, `destino:${antes}`, `destino:${destino}`, por, ahora)
  db.prepare('UPDATE propuestas SET destino = ? WHERE id = ?').run(destino, id)
  // Al pasar a un tablero, de qué proyecto o edificio es (lo dice su texto); al volver a código, no lleva.
  db.prepare('UPDATE propuestas SET sobre = ? WHERE id = ?').run(esTablero(destino) ? sobreDe(db, destino, null, `${p.titulo ?? ''}\n${p.detalle ?? ''}`) : null, id)
  return { id, destino, cambio: antes !== destino }
}

/** Por qué no se forja una propuesta por su destino (las del teléfono), o null. */
export function porQueNoSeForjaDestino(d: DestinoId): string | null {
  if (esTablero(d)) return 'Es una nota para que la evalúes vos, no un cambio de código. Si querés que se forje, pasala a Web o a Mastropiero.'
  if (d === 'desktop') return `Las de Desktop no se forjan acá: la app de escritorio la arma Cursor en su repo${repoDesktop() ? ` (${repoDesktop()})` : ''}. Pasásela a Cursor; cuando un commit de ese repo diga «Fragua #N», se cierra sola.`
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
/** El repo de Desktop: MASTRO_REPO_DEPROCASTDESKTOP o el ajuste fragua_repos; sin eso, no se inventa. */
export function repoDesktop(db?: Db): string {
  const env = process.env.MASTRO_REPO_DEPROCASTDESKTOP?.trim()
  if (env) return env
  if (!db) return ''
  try { return String(JSON.parse(ajuste(db, 'fragua_repos') ?? '{}')?.deprocastdesktop ?? '').trim() } catch { return '' }
}
const enlace = (r: string) => (r ? `https://github.com/${r}` : null)

/** Cada sección con cuántas abiertas y urgentes tiene, el link a su repo y (los tableros) cuántas por proyecto o edificio. */
export function destinosConCuenta(db: Db) {
  const filas = db.prepare(`SELECT destino, area, titulo, detalle, prioridad, sobre FROM propuestas WHERE estado = 'abierta'`).all() as (Fila & { prioridad: string | null; sobre: string | null })[]
  const cuenta = new Map<DestinoId, { n: number; altas: number; sobre: Map<string, number> }>()
  for (const p of filas) {
    const d = destinoDeFila(p)
    const c = cuenta.get(d) ?? { n: 0, altas: 0, sobre: new Map() }
    c.n++
    if (p.prioridad === 'alta') c.altas++
    if (p.sobre) c.sobre.set(p.sobre, (c.sobre.get(p.sobre) ?? 0) + 1)
    cuenta.set(d, c)
  }
  const repos: Record<DestinoId, string> = { web: repoWeb(), movil: repoMovil(), desktop: repoDesktop(db), mastropiero: repoWeb(), proyectos: '', humanas: '', edificios: '' }
  return DESTINOS.map((d) => ({
    ...d, abiertas: cuenta.get(d.id)?.n ?? 0, altas: cuenta.get(d.id)?.altas ?? 0, repo: repos[d.id], url: enlace(repos[d.id]),
    ...(d.tablero ? { porSobre: [...(cuenta.get(d.id)?.sobre ?? [])].map(([nombre, n]) => ({ nombre, n })).sort((a, b) => b.n - a.n || a.nombre.localeCompare(b.nombre)) } : {}),
  }))
}

/**
 * Anota en un tablero lo que salió de la charla (o a mano): una idea de un proyecto, una tarea suya, una idea para un
 * edificio. Si ya hay una abierta con el mismo título en ese tablero y sobre lo mismo, lo nuevo se suma a esa.
 */
export function anotarEnTablero(db: Db, b: { destino?: unknown; titulo?: unknown; detalle?: unknown; sobre?: unknown; prioridad?: unknown; conversacionId?: number | null; origen?: string; superficie?: string }, ahora = Date.now()) {
  const destino = String(b.destino ?? '').trim().toLowerCase()
  if (!esTablero(destino)) throw new Error(`El tablero tiene que ser uno de estos: ${TABLEROS.join(', ')}`)
  const titulo = String(b.titulo ?? '').trim().slice(0, 200)
  const detalle = String(b.detalle ?? '').trim()
  if (!titulo) throw new Error('Falta qué anotar')
  const sobre = sobreDe(db, destino as DestinoId, b.sobre, `${titulo}\n${detalle}`)
  const ya = (db.prepare(`SELECT id, titulo, detalle, sobre FROM propuestas WHERE estado = 'abierta' AND destino = ?`).all(destino) as { id: number; titulo: string; detalle: string; sobre: string | null }[])
    .find((p) => plano(p.titulo) === plano(titulo) && (p.sobre ?? '') === (sobre ?? ''))
  if (ya) {
    if (detalle && !ya.detalle.includes(detalle)) db.prepare('UPDATE propuestas SET detalle = ? WHERE id = ?').run(`${ya.detalle}\n\n${detalle}`.trim(), ya.id)
    return { id: ya.id, destino, sobre, sumada: true }
  }
  const prioridad = ['alta', 'media', 'baja'].includes(String(b.prioridad)) ? String(b.prioridad) : 'media'
  const r = db.prepare(`INSERT INTO propuestas (titulo, detalle, area, destino, sobre, prioridad, estado, conversacion_id, origen, superficie, creada_en) VALUES (?, ?, NULL, ?, ?, ?, 'abierta', ?, ?, ?, ?)`)
    .run(titulo, detalle, destino, sobre, prioridad, b.conversacionId ?? null, b.origen ?? 'mano', b.superficie ?? 'web', ahora)
  return { id: Number(r.lastInsertRowid), destino, sobre, sumada: false }
}

/**
 * Una propuesta escrita a mano en una sección de La Fragua (sobre todo la del móvil, que no se forja: queda anotada para
 * Claude Code y se cierra con su commit). La categoría sale del texto; si no encaja, la de su sección.
 */
export async function proponerAMano(db: Db, b: { titulo?: unknown; detalle?: unknown; destino?: unknown; prioridad?: unknown; sobre?: unknown }, ahora = Date.now()) {
  if (esTablero(String(b.destino ?? '').trim().toLowerCase())) return { ...anotarEnTablero(db, b, ahora), area: null }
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
