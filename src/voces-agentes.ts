/**
 * El gestor de voces (Fragua #458). Cada agente o arquetipo tiene su voz, siempre la misma, con el mismo ritmo:
 * - en el teléfono, una voz del motor del teléfono (su id, sin red);
 * - en la nube, una de kokoro (VOCES_MASTROPIERO), la que usan los audios de WhatsApp y Telegram;
 * - en la llamada en tiempo real, una de Gemini Live (VOCES_VIVO);
 * - velocidad y tono (0,5 a 2), el idioma o acento para el que se elige («es-AR» para Mastropiero) y si lee las citas
 *   [#id] («pieza 123») o se las saltea;
 * - el timbre (Fragua #477): lo que se le hace encima a cualquiera de esas voces para que suene a máquina (src/timbres.ts),
 *   con su intensidad (0 a 1). Va en los audios de la nube y en la llamada; la voz del motor del teléfono no lo lleva.
 * La asignación vive en la nube (un ajuste): el teléfono la trae y la usa en las llamadas y en lo que lee en voz alta.
 * Cada voz tiene su tarjeta: nombre · para qué · input · procesamiento · output · qué hizo hoy.
 */
import { ajuste, fechaLocal, fijarAjuste, type Db } from './db.ts'

export type VozAgente = { telefono: string | null; nube: string | null; vivo: string | null; velocidad: number; tono: number; idioma: string; citas: boolean; timbre: string; intensidad: number }
export type Tarjeta = { clave: string; nombre: string; para: string; input: string; proceso: string; output: string; hoy: string; voz: VozAgente }

const CLAVE = 'voces_agentes'
export const DEFECTO: VozAgente = { telefono: null, nube: null, vivo: null, velocidad: 1, tono: 1, idioma: 'es-AR', citas: false, timbre: 'natural', intensidad: 1 }

export function vocesAsignadas(db: Db): Record<string, VozAgente> {
  try {
    const v = JSON.parse(ajuste(db, CLAVE) ?? '{}')
    return v && typeof v === 'object' ? v : {}
  } catch { return {} }
}
export const vozDe = (db: Db, clave: string): VozAgente => ({ ...DEFECTO, ...(vocesAsignadas(db)[clave] ?? {}) })

const entre = (x: unknown, d: number) => { const n = Number(x); return Number.isFinite(n) ? Math.min(2, Math.max(0.5, Math.round(n * 100) / 100)) : d }

/** Asigna (o cambia) la voz de un agente. Lo que no viene queda como estaba. */
export async function asignarVoz(db: Db, clave: string, v: Partial<Record<keyof VozAgente, unknown>>): Promise<VozAgente> {
  if (!/^(mastropiero|arquetipo:\d{1,2})$/.test(clave)) throw new Error(`No conozco al agente «${clave}»`)
  const { VOCES_MASTROPIERO } = await import('./voz.ts')
  const antes = vozDe(db, clave)
  const { vozVivoValida } = await import('./llamadas-vivo.ts')
  if (v.vivo != null && v.vivo !== '' && !vozVivoValida(v.vivo)) throw new Error(`No hay una voz «${v.vivo}» para las llamadas`)
  const { timbreValido, TIMBRES } = await import('./timbres.ts')
  if (v.timbre != null && v.timbre !== '' && !timbreValido(v.timbre)) throw new Error(`No hay un timbre «${v.timbre}» (hay: ${TIMBRES.map((t) => t.id).join(', ')})`)
  if (v.nube != null && v.nube !== '' && !VOCES_MASTROPIERO[String(v.nube)]) throw new Error(`No hay una voz «${v.nube}» en la nube (hay: ${Object.keys(VOCES_MASTROPIERO).join(', ')})`)
  const nueva: VozAgente = {
    telefono: v.telefono === undefined ? antes.telefono : v.telefono ? String(v.telefono).slice(0, 200) : null,
    nube: v.nube === undefined ? antes.nube : v.nube ? String(v.nube) : null,
    vivo: v.vivo === undefined ? antes.vivo ?? null : v.vivo ? vozVivoValida(v.vivo) : null,
    velocidad: v.velocidad === undefined ? antes.velocidad : entre(v.velocidad, antes.velocidad),
    tono: v.tono === undefined ? antes.tono : entre(v.tono, antes.tono),
    idioma: v.idioma === undefined ? antes.idioma : /^[a-z]{2}(-[A-Za-z]{2,4})?$/.test(String(v.idioma)) ? String(v.idioma) : antes.idioma,
    citas: v.citas === undefined ? antes.citas : !!v.citas,
    timbre: v.timbre === undefined ? antes.timbre : v.timbre ? String(v.timbre).toLowerCase() : 'natural',
    intensidad: v.intensidad === undefined ? antes.intensidad : Number.isFinite(Number(v.intensidad)) ? Math.min(1, Math.max(0, Math.round(Number(v.intensidad) * 100) / 100)) : antes.intensidad,
  }
  fijarAjuste(db, CLAVE, JSON.stringify({ ...vocesAsignadas(db), [clave]: nueva }))
  return nueva
}

const cuenta = (n: number, uno: string, varios: string) => (n ? `${n} ${n === 1 ? uno : varios} hoy` : 'Nada hoy')

/** Las tarjetas: Mastropiero y los arquetipos con nombre propio (el plantel). */
export async function tarjetas(db: Db, ahora = Date.now()): Promise<Tarjeta[]> {
  const asignadas = vocesAsignadas(db)
  const voz = (k: string) => ({ ...DEFECTO, ...(asignadas[k] ?? {}) })
  const desde = new Date(`${fechaLocal(ahora)}T00:00:00`).getTime()
  let respuestas = 0
  try { respuestas = (db.prepare(`SELECT COUNT(*) AS n FROM mensajes WHERE rol = 'asistente' AND en >= ?`).get(desde) as { n: number }).n } catch { /* sin chat todavía */ }
  const out: Tarjeta[] = [{
    clave: 'mastropiero', nombre: 'Mastropiero', para: 'El maestro: la charla de Hoy, las llamadas y los audios',
    input: 'Lo que decís, escribís y mandás', proceso: 'Piensa con tu corpus y sus herramientas', output: 'Respuestas, notas, tareas y audios',
    hoy: cuenta(respuestas, 'respuesta', 'respuestas'), voz: voz('mastropiero'),
  }]
  try {
    const { plantel } = await import('./arquetipos.ts')
    const bandas = new Map<number, number>()
    try { for (const r of db.prepare('SELECT n, COUNT(*) AS c FROM arquetipo_bitacora WHERE en >= ? GROUP BY n').all(desde) as { n: number; c: number }[]) bandas.set(r.n, r.c) } catch { /* sin bitácora */ }
    for (const f of plantel(db).plantel) {
      out.push({
        clave: `arquetipo:${f.n}`, nombre: f.oficio ? `${f.nombre}, ${f.oficio}` : f.nombre!, para: f.maneja ?? f.oficio ?? 'Sin oficio todavía',
        input: 'Las bandas que le carga Mastropiero', proceso: f.maneja ?? '—', output: f.ejemplo ?? '—',
        hoy: cuenta(bandas.get(f.n) ?? 0, 'banda', 'bandas'), voz: voz(`arquetipo:${f.n}`),
      })
    }
  } catch { /* sin arquetipos */ }
  return out
}

/** Las voces de las llamadas, con cómo suenan (de Google, guardado un día; sin red, solo los nombres). */
let catalogo: { en: number; voces: { id: string; nombre: string; genero: string | null; tono: string | null; descripcion: string | null }[] } | null = null
export async function vocesVivo(ahora = Date.now()) {
  const { VOCES_VIVO } = await import('./llamadas-vivo.ts')
  if (catalogo && ahora - catalogo.en < 86_400_000) return catalogo.voces
  const solo = VOCES_VIVO.map((v) => ({ id: v, nombre: v, genero: null, tono: null, descripcion: null }))
  const clave = process.env.GEMINI_API_KEY?.trim()
  if (!clave) return solo
  try {
    const r = await fetch('https://generativelanguage.googleapis.com/v1beta/voices?type=prebuilt&pageSize=500', { headers: { 'x-goog-api-key': clave }, signal: AbortSignal.timeout(8000) })
    const j = await r.json() as { voces?: never; voices?: { id: string; display_name?: string; gender?: string; pitch?: string; description?: string }[] }
    const porId = new Map((j.voices ?? []).map((x) => [x.id.toLowerCase(), x]))
    const voces = VOCES_VIVO.map((v) => { const x = porId.get(v.toLowerCase()); return { id: v, nombre: v, genero: x?.gender ?? null, tono: x?.pitch ?? null, descripcion: x?.description ?? null } })
    catalogo = { en: ahora, voces }
    return voces
  } catch { return solo }
}
