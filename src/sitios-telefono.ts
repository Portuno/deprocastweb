/**
 * Los sitios que visita en el teléfono (Mobile 2.17, APK 1.8.0). Android no da el historial de los navegadores: un
 * servicio de accesibilidad de la app (lo prende él en los ajustes de Android, una vez) lee la barra de direcciones de
 * Chrome, Brave, Firefox, Edge, Samsung, Opera, Vivaldi y DuckDuckGo cuando cambia, y anota cada visita (desde–hasta).
 * Lee solo esa barra: nunca lo que hay en la página, nunca lo que escribe.
 *
 * Acá se guarda cada visita (sin repetir si el teléfono reintenta: se estira el «hasta»), con la dirección limpia (sin los
 * parámetros de seguimiento ni de sesión; quedan los que dicen qué era: el video, la búsqueda) y su dominio. Sale en el
 * Diario del día (por hora, como los mensajes) y en Métricas (los dominios de hoy).
 */
import type { Db } from './db.ts'
import { fechaLocal } from './db.ts'

const MIN = 60_000
/** Una visita no cuenta más de esto (la pestaña quedó abierta con la pantalla prendida). */
const TOPE_VISITA = 30 * MIN
/** Los parámetros que dicen qué era (el video, la búsqueda, la lista); el resto (utm, sesión, tokens) se tira. */
const QUEDAN = new Set(['v', 'q', 'search_query', 'list', 'query', 'k', 'p', 'id'])

export type Sitio = { desde: number; hasta: number; url: string; dominio: string; navegador: string | null }

function asegurar(db: Db) {
  db.exec(`CREATE TABLE IF NOT EXISTS sitios_telefono (fuente TEXT NOT NULL, desde INTEGER NOT NULL, hasta INTEGER NOT NULL, url TEXT NOT NULL,
    dominio TEXT NOT NULL, navegador TEXT, recibido INTEGER NOT NULL, PRIMARY KEY (fuente, desde, url));
  CREATE INDEX IF NOT EXISTS sitios_telefono_desde ON sitios_telefono (desde);`)
}

/** Lo que muestra la barra («ejemplo.com/algo», con o sin https) como dirección limpia y su dominio. Si no es una dirección, null. */
export function limpiarUrl(crudo: string): { url: string; dominio: string } | null {
  let s = String(crudo ?? '').trim()
  if (!s || s.length > 4000 || /\s/.test(s)) return null
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(s)) s = `https://${s}`
  let u: URL
  try { u = new URL(s) } catch { return null }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return null
  const host = u.hostname.toLowerCase()
  if (!host.includes('.') || /^[\d.]+$/.test(host)) return null
  const q = [...u.searchParams].filter(([k]) => QUEDAN.has(k))
  const query = q.length ? `?${new URLSearchParams(q)}` : ''
  const camino = u.pathname === '/' ? '' : u.pathname
  return { url: `${u.protocol}//${host}${camino}${query}`.slice(0, 500), dominio: host.replace(/^(www|m|mobile)\./, '') }
}

/** Lo que manda el teléfono. Devuelve cuántas visitas nuevas (las repetidas solo estiran su «hasta»). */
export function recibirSitios(db: Db, fuente: string, sitios: unknown, ahora = Date.now()): number {
  asegurar(db)
  const ins = db.prepare(`INSERT OR IGNORE INTO sitios_telefono (fuente, desde, hasta, url, dominio, navegador, recibido) VALUES (?, ?, ?, ?, ?, ?, ?)`)
  const est = db.prepare(`UPDATE sitios_telefono SET hasta = MAX(hasta, ?) WHERE fuente = ? AND desde = ? AND url = ?`)
  let nuevos = 0
  db.exec('BEGIN')
  try {
    for (const x of (Array.isArray(sitios) ? sitios : []).slice(0, 5000) as any[]) {
      const l = limpiarUrl(x?.url)
      const desde = Number(x?.desde), hasta = Math.max(desde, Number(x?.hasta ?? desde))
      if (!l || !Number.isFinite(desde) || desde <= 0 || !Number.isFinite(hasta) || desde > ahora + 5 * MIN) continue
      const navegador = x?.navegador ? String(x.navegador).slice(0, 40) : null
      const r = ins.run(fuente, desde, hasta, l.url, l.dominio, navegador, ahora)
      if (Number(r.changes)) nuevos++
      else est.run(hasta, fuente, desde, l.url)
    }
    db.exec('COMMIT')
  } catch (e) { db.exec('ROLLBACK'); throw e }
  return nuevos
}

export function sitiosEntre(db: Db, a: number, b: number): Sitio[] {
  asegurar(db)
  return db.prepare(`SELECT desde, hasta, url, dominio, navegador FROM sitios_telefono WHERE desde >= ? AND desde < ? ORDER BY desde`).all(a, b) as Sitio[]
}

const minutosDe = (s: Sitio) => Math.min(TOPE_VISITA, Math.max(0, s.hasta - s.desde)) / MIN

/** Los dominios de una lista de visitas: cuántas veces y cuántos minutos, lo que más tiempo se llevó primero. */
export function dominiosDe(xs: Sitio[]): { dominio: string; veces: number; minutos: number }[] {
  const por = new Map<string, { dominio: string; veces: number; minutos: number }>()
  for (const s of xs) { const d = por.get(s.dominio) ?? por.set(s.dominio, { dominio: s.dominio, veces: 0, minutos: 0 }).get(s.dominio)!; d.veces++; d.minutos += minutosDe(s) }
  return [...por.values()].map((d) => ({ ...d, minutos: Math.round(d.minutos) })).sort((x, y) => y.minutos - x.minutos || y.veces - x.veces)
}

/** Un día: cuántas visitas, los minutos, los dominios y las últimas direcciones. */
export function sitiosDelDia(db: Db, fecha = fechaLocal()) {
  const a = new Date(`${fecha}T00:00:00`).getTime()
  const xs = sitiosEntre(db, a, a + 86_400_000)
  return {
    fecha,
    visitas: xs.length,
    minutos: Math.round(xs.reduce((s, x) => s + minutosDe(x), 0)),
    dominios: dominiosDe(xs).slice(0, 20),
    ultimas: xs.slice(-40).reverse().map((x) => ({ en: x.desde, url: x.url, dominio: x.dominio, minutos: Math.round(minutosDe(x)), navegador: x.navegador })),
  }
}

/** La última visita que llegó de un teléfono (para el estado). */
export function ultimoSitio(db: Db, fuente: string): number | null {
  asegurar(db)
  return (db.prepare(`SELECT MAX(recibido) AS n FROM sitios_telefono WHERE fuente = ?`).get(fuente) as { n: number | null }).n
}
