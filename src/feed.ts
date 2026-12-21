/**
 * Tu feed, con tope (plan v38, fase 5: Fragua #153 y #160). Lo mejor de las redes sin quedar atrapado:
 * - Fuentes que él elige: cuentas de X, subreddits y canales de YouTube. Se recolectan solas (sin cuenta, con lo que ya
 *   trae el explorador: búsqueda pública en X, RSS en Reddit, la pestaña de videos o el RSS en YouTube).
 * - #160 X como fuente: lo que publican sus cuentas de X entra además al corpus, como un pozo propio («X»), sin duplicados.
 * - #153 El feed: una cantidad FIJA por día y por plataforma (15 de X, 5 de YouTube, 5 de Reddit, ajustables); al
 *   llegar al tope, se termina. Sin scroll infinito.
 * - Se criba como el Diario: importa / no. Su criterio se aprende por fuente y ordena lo que viene (lo que suele importarle,
 *   primero). Lo que importa de YouTube va a la cola de transcripción; lo de Reddit, al corpus.
 */
import { ajuste, fechaLocal, fijarAjuste, type Db } from './db.ts'

export const PLATAFORMAS = ['x', 'youtube', 'reddit'] as const
export type Plataforma = (typeof PLATAFORMAS)[number]
const TOPE_DEFECTO: Record<Plataforma, number> = { x: 15, youtube: 5, reddit: 5 }
export type Fuente = { id: number; plataforma: Plataforma; ref: string; nombre: string; activa: boolean; ultima: number | null; error: string | null }
export type ItemFeed = { id: number; plataforma: Plataforma; fuenteId: number; url: string; titulo: string; texto: string | null; autor: string | null; fecha: string | null; voto: 0 | 1 | null; sugerido: number; piezaId: number | null; creado: number; puntaje: number | null; categoria: string | null; razon: string | null; valor: number | null; signo: number | null; tags: string[]; efecto: string | null }
const deFuente = (r: any): Fuente => ({ id: r.id, plataforma: r.plataforma, ref: r.ref, nombre: r.nombre, activa: !!r.activa, ultima: r.ultima, error: r.error })
const deItem = (r: any): ItemFeed => ({ id: r.id, plataforma: r.plataforma, fuenteId: r.fuente_id, url: r.url, titulo: r.titulo, texto: r.texto, autor: r.autor, fecha: r.fecha, voto: r.voto, sugerido: r.sugerido ?? 0.5, piezaId: r.pieza_id, creado: r.creado, puntaje: r.puntaje ?? null, categoria: r.categoria ?? null, razon: r.razon ?? null, valor: r.valor ?? null, signo: r.signo ?? null, tags: (() => { try { return r.tags ? JSON.parse(r.tags) : [] } catch { return [] } })(), efecto: r.efecto ?? null })

/** Cómo lo nombra él → la plataforma y la referencia («@pg», «r/typescript», un link de canal). */
export function interpretarFuente(texto: string): { plataforma: Plataforma; ref: string; nombre: string } {
  const t = texto.trim()
  let m = /^(?:https?:\/\/)?(?:www\.)?(?:x|twitter)\.com\/(\w{1,15})\/?$/i.exec(t) ?? /^@(\w{1,15})$/.exec(t)
  if (m) return { plataforma: 'x', ref: m[1], nombre: `@${m[1]}` }
  m = /^(?:https?:\/\/)?(?:www\.)?reddit\.com\/r\/(\w{2,30})\/?$/i.exec(t) ?? /^\/?r\/(\w{2,30})$/i.exec(t)
  if (m) return { plataforma: 'reddit', ref: m[1], nombre: `r/${m[1]}` }
  m = /^(?:https?:\/\/)?(?:www\.)?youtube\.com\/((?:@[\w.-]+)|(?:channel\/UC[\w-]+))\/?/i.exec(t)
  if (m) return { plataforma: 'youtube', ref: m[1], nombre: m[1].startsWith('@') ? m[1] : 'canal de YouTube' }
  throw new Error('No reconozco la fuente: «@cuenta» o un link de X, «r/subreddit», o el link de un canal de YouTube (@nombre o /channel/UC…)')
}

export function sumarFuente(db: Db, texto: string, ahora = Date.now()): Fuente {
  const f = interpretarFuente(texto)
  db.prepare(`INSERT INTO feed_fuentes (plataforma, ref, nombre, activa, creada) VALUES (?, ?, ?, 1, ?) ON CONFLICT (plataforma, ref) DO UPDATE SET activa = 1`).run(f.plataforma, f.ref, f.nombre, ahora)
  return deFuente(db.prepare('SELECT * FROM feed_fuentes WHERE plataforma = ? AND ref = ?').get(f.plataforma, f.ref))
}
export const fuentes = (db: Db) => (db.prepare('SELECT * FROM feed_fuentes ORDER BY plataforma, nombre').all() as any[]).map(deFuente)
export function quitarFuente(db: Db, id: number) { db.prepare('UPDATE feed_fuentes SET activa = 0 WHERE id = ?').run(id); return { ok: true } }

export function topes(db: Db): Record<Plataforma, number> {
  try { return { ...TOPE_DEFECTO, ...JSON.parse(ajuste(db, 'feed_topes') ?? '{}') } } catch { return { ...TOPE_DEFECTO } }
}
export function fijarTope(db: Db, plataforma: Plataforma, n: number) {
  if (!PLATAFORMAS.includes(plataforma)) throw new Error('Plataforma desconocida')
  fijarAjuste(db, 'feed_topes', JSON.stringify({ ...topes(db), [plataforma]: Math.max(1, Math.min(50, Math.round(n))) }))
  return topes(db)
}

/**
 * Cuánto le importa lo de cada fuente (con suavizado: sin votos, 0,5). Con puntajes (1 a 6) pesa cuánto, no solo si
 * importa: un 6 vale 1, un 1 vale 0, y el voto de antes (importa / no) vale 1 o 0.
 */
export function sugerido(db: Db, fuenteId: number): number {
  const r = db.prepare('SELECT SUM(CASE WHEN puntaje IS NOT NULL THEN (puntaje - 1) / 5.0 ELSE voto END) AS si, COUNT(*) AS n FROM feed_items WHERE fuente_id = ? AND voto IS NOT NULL').get(fuenteId) as { si: number | null; n: number }
  return Math.round((((r.si ?? 0) + 1) / (r.n + 2)) * 100) / 100
}

// ─── recolectar ─────────────────────────────────────────────────────────

type Traido = { url: string; titulo: string; texto?: string | null; autor?: string | null; fecha?: string | null }
/** Lo que trae cada fuente (inyectable: en los tests no hay red). */
let traer = async (db: Db, f: Fuente): Promise<Traido[]> => {
  const ex = await import('./explorar/index.ts')
  if (f.plataforma === 'reddit') return (await ex.listar(db, 'reddit', 'subreddit', f.ref, { n: 25 })).items
  if (f.plataforma === 'x') {
    // Sin cuenta no hay perfiles: la búsqueda pública de sus tweets, y solo los que son de esa cuenta.
    const b = await ex.buscar(db, 'x', `from:${f.ref} OR @${f.ref}`, { n: 20 })
    return b.items.filter((i) => new RegExp(`(x|twitter)\\.com/${f.ref}/status/`, 'i').test(i.url))
  }
  try { return (await ex.listar(db, 'youtube', 'canal', f.ref, { n: 10 })).items } catch (e) {
    // YouTube suele bloquear a la nube: con el id del canal, el RSS.
    const id = /channel\/(UC[\w-]+)/.exec(f.ref)?.[1]
    if (!id) throw e
    const xml = await (await fetch(`https://www.youtube.com/feeds/videos.xml?channel_id=${id}`, { signal: AbortSignal.timeout(20_000) })).text()
    return [...xml.matchAll(/<entry>[\s\S]*?<title>([^<]*)<\/title>[\s\S]*?<link rel="alternate" href="([^"]+)"[\s\S]*?<published>([^<]+)<\/published>[\s\S]*?<\/entry>/g)].slice(0, 10).map((m) => ({ titulo: m[1], url: m[2], fecha: m[3].slice(0, 10) }))
  }
}
export function _probarFeed(f: typeof traer) { traer = f }

/** Recorre las fuentes activas y guarda lo nuevo. Lo de X entra además al corpus (el pozo, #160). */
export async function recolectar(db: Db, ahora = Date.now()): Promise<{ nuevos: number; errores: number }> {
  let nuevos = 0
  let errores = 0
  for (const f of fuentes(db).filter((x) => x.activa)) {
    try {
      const items = await traer(db, f)
      for (const it of items) {
        if (!it.url || db.prepare('SELECT 1 FROM feed_items WHERE url = ?').get(it.url)) continue
        // La cuenta que él silenció con un 1 a 3 (Fragua #449) no vuelve a entrar.
        if (silenciada(db, f.plataforma, it.autor ?? f.nombre)) continue
        let piezaId: number | null = null
        if (f.plataforma === 'x' && (it.texto || it.titulo)) {
          const { asegurarFuente } = await import('./corpus.ts')
          const { ingerir } = await import('./mastropiero.ts')
          asegurarFuente(db, { id: 'x', nombre: 'X (sus cuentas)', nivel: 'primaria', descripcion: 'Lo que publican las cuentas de X que él sigue en su feed.' })
          piezaId = ingerir(db, { fuente: 'x', titulo: `${f.nombre}: ${(it.titulo || it.texto || '').slice(0, 80)}`, contenido: [it.titulo, it.texto].filter(Boolean).join('\n\n'), url: it.url, fecha: it.fecha ?? fechaLocal(ahora), origenId: `x:${it.url}`, meta: { x: { cuenta: f.ref } }, por: 'feed' }, ahora).corpusId ?? null
        }
        db.prepare(`INSERT INTO feed_items (plataforma, fuente_id, url, titulo, texto, autor, fecha, sugerido, pieza_id, creado) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
          .run(f.plataforma, f.id, it.url, (it.titulo || it.url).slice(0, 300), it.texto?.slice(0, 4000) ?? null, it.autor ?? null, it.fecha ?? null, sugerido(db, f.id), piezaId, ahora)
        nuevos++
      }
      db.prepare('UPDATE feed_fuentes SET ultima = ?, error = NULL WHERE id = ?').run(ahora, f.id)
    } catch (e) {
      errores++
      db.prepare('UPDATE feed_fuentes SET ultima = ?, error = ? WHERE id = ?').run(ahora, (e instanceof Error ? e.message : String(e)).slice(0, 200), f.id)
    }
  }
  return { nuevos, errores }
}

// ─── el feed del día, con tope ──────────────────────────────────────────

/**
 * Lo de hoy por plataforma: lo ya visto hoy (marcado) cuenta para el tope; lo que falta se completa con lo pendiente más
 * probable de importarle. Cuando lo visto llega al tope, «se terminó por hoy».
 */
export function feedDe(db: Db, ahora = Date.now()) {
  const hoy = fechaLocal(ahora)
  const t = topes(db)
  return PLATAFORMAS.map((p) => {
    const vistos = (db.prepare(`SELECT * FROM feed_items WHERE plataforma = ? AND votado_dia = ? ORDER BY votado_en`).all(p, hoy) as any[]).map(deItem)
    const quedan = Math.max(0, t[p] - vistos.length)
    const pendientes = quedan ? (db.prepare(`SELECT * FROM feed_items WHERE plataforma = ? AND voto IS NULL ORDER BY sugerido DESC, creado DESC LIMIT ?`).all(p, quedan) as any[]).map(deItem) : []
    return { plataforma: p, tope: t[p], vistos: vistos.length, terminado: quedan === 0, items: [...pendientes, ...vistos] }
  })
}

/** Importa (1) o no (0). Lo que importa de YouTube va a la cola de transcripción; lo de Reddit, al corpus. */
export async function votarItem(db: Db, id: number, voto: 0 | 1, ahora = Date.now()) {
  const r = db.prepare('SELECT * FROM feed_items WHERE id = ?').get(id)
  if (!r) throw new Error(`No existe el ítem ${id}`)
  const it = deItem(r)
  db.prepare('UPDATE feed_items SET voto = ?, votado_dia = ?, votado_en = ? WHERE id = ?').run(voto, fechaLocal(ahora), ahora, id)
  for (const x of db.prepare('SELECT id FROM feed_items WHERE fuente_id = ? AND voto IS NULL').all(it.fuenteId) as { id: number }[]) db.prepare('UPDATE feed_items SET sugerido = ? WHERE id = ?').run(sugerido(db, it.fuenteId), x.id)
  if (voto === 1 && !it.piezaId) {
    if (it.plataforma === 'youtube') void import('./youtube.ts').then((y) => y.encolarYoutube(db, it.url, { nota: 'del feed' })).catch(() => {})
    if (it.plataforma === 'reddit') {
      const { asegurarFuente } = await import('./corpus.ts')
      const { ingerir } = await import('./mastropiero.ts')
      asegurarFuente(db, { id: 'reddit', nombre: 'Reddit', nivel: 'primaria', descripcion: 'Hilos de Reddit que le importaron en su feed.' })
      const p = ingerir(db, { fuente: 'reddit', titulo: it.titulo, contenido: [it.titulo, it.texto].filter(Boolean).join('\n\n'), url: it.url, fecha: it.fecha ?? fechaLocal(ahora), origenId: `reddit:${it.url}`, por: 'feed' }, ahora).corpusId ?? null
      if (p) db.prepare('UPDATE feed_items SET pieza_id = ? WHERE id = ?').run(p, id)
    }
  }
  return deItem(db.prepare('SELECT * FROM feed_items WHERE id = ?').get(id))
}

// ─── el cribado en vivo: puntaje, ranking de cuentas y muteo (Fragua #253) ──

/**
 * Lo puntúa del 1 al 6 mientras lo lee (en la pantalla, o respondiendo por Telegram o WhatsApp), con su categoría y su
 * razón si las da. Del 4 al 6 «importa» (y hace lo de siempre: YouTube a transcribir, Reddit al corpus); del 1 al 3, no.
 */
export async function puntuarItem(db: Db, id: number, puntaje: number, o: { categoria?: string | null; razon?: string | null } = {}, ahora = Date.now()) {
  const p = Math.round(Number(puntaje))
  if (!(p >= 1 && p <= 6)) throw new Error('El puntaje va del 1 al 6.')
  if (!db.prepare('SELECT 1 FROM feed_items WHERE id = ?').get(id)) throw new Error(`No existe el ítem ${id}`)
  db.prepare('UPDATE feed_items SET puntaje = ?, categoria = COALESCE(?, categoria), razon = COALESCE(?, razon) WHERE id = ?').run(p, o.categoria?.trim().slice(0, 60) || null, o.razon?.trim().slice(0, 400) || null, id)
  return votarItem(db, id, p >= 4 ? 1 : 0, ahora)
}

/** Quién es «la cuenta» de un ítem: su autor si lo tiene (Reddit, YouTube), si no la fuente que lo trajo (la cuenta de X). */
const CUENTA = `COALESCE(NULLIF(TRIM(i.autor), ''), f.nombre)`

/**
 * El ranking de cuentas por su puntaje acumulado: promedio, cuántos votos, esta semana contra la anterior (para comparar
 * el cribado entre semanas) y la sugerencia de silenciar las que caen siempre abajo (5 votos o más, promedio de 2 o menos).
 */
export function rankingCuentas(db: Db, ahora = Date.now()) {
  const semana = 7 * 86_400_000
  const filas = db.prepare(`SELECT ${CUENTA} AS cuenta, i.plataforma, i.fuente_id AS fuenteId, f.activa, ROUND(AVG(i.puntaje), 2) AS promedio, COUNT(*) AS votos,
      ROUND(AVG(CASE WHEN i.votado_en >= ? THEN i.puntaje END), 2) AS estaSemana,
      ROUND(AVG(CASE WHEN i.votado_en >= ? AND i.votado_en < ? THEN i.puntaje END), 2) AS semanaPasada,
      MAX(i.votado_en) AS ultimo
    FROM feed_items i JOIN feed_fuentes f ON f.id = i.fuente_id WHERE i.puntaje IS NOT NULL
    GROUP BY cuenta, i.plataforma ORDER BY promedio DESC, votos DESC`).all(ahora - semana, ahora - 2 * semana, ahora - semana) as any[]
  return filas.map((r) => ({ ...r, activa: r.activa === 1, silenciar: r.votos >= 5 && r.promedio <= 2 && r.activa === 1 }))
}

/** Lo próximo para puntuar (para mandarlo por Telegram o WhatsApp): lo pendiente más probable de importarle. */
export function siguientePendiente(db: Db): ItemFeed | null {
  const r = db.prepare('SELECT * FROM feed_items WHERE voto IS NULL ORDER BY sugerido DESC, creado DESC LIMIT 1').get()
  return r ? deItem(r) : null
}

/** «5», «2 ruido», «6 #ia muy bueno»: el puntaje, la categoría (#algo) y la razón. null si no empieza con 1 a 6. */
export function leerPuntaje(texto: string): { puntaje: number; categoria: string | null; razon: string | null } | null {
  const m = /^\s*([1-6])(?!\d)\s*[-–:.,]?\s*(.*)$/s.exec(texto)
  if (!m) return null
  const cat = /#([\p{L}\d_-]+)/u.exec(m[2])
  const razon = m[2].replace(/#[\p{L}\d_-]+/gu, '').trim()
  return { puntaje: Number(m[1]), categoria: cat?.[1] ?? null, razon: razon || null }
}

// ─── la criba 1–12 del feed (Fragua #449) ────────────────────────────────

/**
 * La misma escala que la criba del corpus, del 1 al 12, con lo que hace cada tramo:
 * - 1 a 3, slop: la cuenta se silencia (no entra más; si la fuente es esa cuenta, se deja de seguir). Se puede devolver.
 * - 4 a 6, ok: se guarda en el corpus, sin más.
 * - 7 a 9, con audio: si tiene audio (un video), se baja, se transcribe y entra al corpus; si no, se guarda.
 * - 10 a 12, acción fuerte: se guarda (y se transcribe si tiene audio) y queda en Tareas humanas qué hacer con eso
 *   (seguir, sumar a una lista, compartir, comentar o derivar a un agente). Nada se publica ni se sigue solo: eso lo hace
 *   él, desde su cuenta (Fragua #454: los agentes no actúan en redes en su nombre).
 * Además, positivo o negativo, un comentario y tags de proyecto. El puntaje de 1 a 6 se sigue llenando (la mitad, para
 * arriba) para que el ranking de cuentas y lo que se aprende por fuente no se corten.
 */
export type Tramo = 'slop' | 'ok' | 'audio' | 'accion'
export const tramoDe = (valor: number): Tramo => (valor <= 3 ? 'slop' : valor <= 6 ? 'ok' : valor <= 9 ? 'audio' : 'accion')

function asegurarSilenciadas(db: Db) {
  db.exec('CREATE TABLE IF NOT EXISTS feed_silenciadas (plataforma TEXT NOT NULL, cuenta TEXT NOT NULL, en INTEGER NOT NULL, item_id INTEGER, fuente_id INTEGER, PRIMARY KEY (plataforma, cuenta))')
}
const claveCuenta = (c: string) => c.trim().replace(/^[@/]+|^u\//i, '').toLowerCase()
export function silenciada(db: Db, plataforma: string, cuenta: string | null | undefined): boolean {
  if (!cuenta?.trim()) return false
  asegurarSilenciadas(db)
  return !!db.prepare('SELECT 1 FROM feed_silenciadas WHERE plataforma = ? AND cuenta = ?').get(plataforma, claveCuenta(cuenta))
}
export function silenciadas(db: Db) {
  asegurarSilenciadas(db)
  return db.prepare('SELECT plataforma, cuenta, en, fuente_id AS fuenteId FROM feed_silenciadas ORDER BY en DESC').all() as { plataforma: string; cuenta: string; en: number; fuenteId: number | null }[]
}
/** Devolver una cuenta silenciada (y, si se había dejado de seguir su fuente por eso, volver a seguirla). */
export function devolverCuenta(db: Db, plataforma: string, cuenta: string) {
  asegurarSilenciadas(db)
  const k = claveCuenta(cuenta)
  const r = db.prepare('SELECT fuente_id FROM feed_silenciadas WHERE plataforma = ? AND cuenta = ?').get(plataforma, k) as { fuente_id: number | null } | undefined
  if (!r) return { ok: false }
  db.prepare('DELETE FROM feed_silenciadas WHERE plataforma = ? AND cuenta = ?').run(plataforma, k)
  if (r.fuente_id) db.prepare('UPDATE feed_fuentes SET activa = 1 WHERE id = ?').run(r.fuente_id)
  return { ok: true }
}

/** Lo guarda en el corpus tal cual (título, texto y link), sin transcribir: lo de X ya estaba. */
async function guardarEnCorpus(db: Db, it: ItemFeed, ahora: number): Promise<number | null> {
  if (it.piezaId) return it.piezaId
  const { asegurarFuente } = await import('./corpus.ts')
  const { ingerir } = await import('./mastropiero.ts')
  const fuente = it.plataforma === 'youtube' ? { id: 'youtube-feed', nombre: 'YouTube (su feed)', nivel: 'primaria' as const, descripcion: 'Videos de su feed que guardó sin transcribir.' } : { id: 'reddit', nombre: 'Reddit', nivel: 'primaria' as const, descripcion: 'Hilos de Reddit que le importaron en su feed.' }
  asegurarFuente(db, fuente)
  const p = ingerir(db, { fuente: fuente.id, titulo: it.titulo, contenido: [it.titulo, it.texto, it.url].filter(Boolean).join('\n\n'), url: it.url, fecha: it.fecha ?? fechaLocal(ahora), origenId: `${fuente.id}:${it.url}`, por: 'feed' }, ahora).corpusId ?? null
  if (p) db.prepare('UPDATE feed_items SET pieza_id = ? WHERE id = ?').run(p, it.id)
  return p
}

export async function cribarItem(db: Db, id: number, b: { valor: number; signo?: number | string | null; comentario?: string | null; tags?: string[] | string | null; agente?: string | null }, ahora = Date.now()) {
  const valor = Math.round(Number(b.valor))
  if (!(valor >= 1 && valor <= 12)) throw new Error('El valor va del 1 al 12.')
  const r = db.prepare('SELECT * FROM feed_items WHERE id = ?').get(id)
  if (!r) throw new Error(`No existe el ítem ${id}`)
  const it = deItem(r)
  const signo = b.signo === -1 || b.signo === '-1' || b.signo === '-' || b.signo === 'negativo' ? -1 : 1
  const comentario = String(b.comentario ?? '').trim().slice(0, 1000) || null
  const tags = [...new Set((Array.isArray(b.tags) ? b.tags : String(b.tags ?? '').split(String(b.tags ?? '').includes('#') ? /[#,]/ : /,/)).map((t) => String(t).trim().replace(/^#/, '')).filter(Boolean))].slice(0, 8)
  const tramo = tramoDe(valor)
  db.prepare('UPDATE feed_items SET valor = ?, signo = ?, comentario = ?, tags = ?, efecto = ?, puntaje = ?, razon = COALESCE(?, razon), categoria = COALESCE(?, categoria), voto = ?, votado_dia = ?, votado_en = ? WHERE id = ?')
    .run(valor, signo, comentario, JSON.stringify(tags), tramo, Math.ceil(valor / 2), comentario, tags[0] ?? null, tramo === 'slop' ? 0 : 1, fechaLocal(ahora), ahora, id)
  for (const x of db.prepare('SELECT id FROM feed_items WHERE fuente_id = ? AND voto IS NULL').all(it.fuenteId) as { id: number }[]) db.prepare('UPDATE feed_items SET sugerido = ? WHERE id = ?').run(sugerido(db, it.fuenteId), x.id)
  const hecho: string[] = []
  let piezaId: number | null = it.piezaId
  // Volver a cribarlo en el mismo tramo (para sumarle comentario o tags) no repite el efecto: ni otra tarea ni otro audio.
  const repetido = it.efecto === tramo
  if (repetido) hecho.push('anotado')
  else if (tramo === 'slop') {
    const f = db.prepare('SELECT * FROM feed_fuentes WHERE id = ?').get(it.fuenteId) as any
    const cuenta = it.autor?.trim() || (it.plataforma !== 'reddit' ? f?.nombre : null)
    if (cuenta) {
      asegurarSilenciadas(db)
      // Si la fuente es esa misma cuenta (X, un canal de YouTube), además se deja de seguir.
      const esLaFuente = it.plataforma !== 'reddit' && (!it.autor?.trim() || claveCuenta(it.autor) === claveCuenta(f?.nombre ?? '') || claveCuenta(it.autor) === claveCuenta(f?.ref ?? ''))
      db.prepare('INSERT OR REPLACE INTO feed_silenciadas (plataforma, cuenta, en, item_id, fuente_id) VALUES (?, ?, ?, ?, ?)').run(it.plataforma, claveCuenta(cuenta), ahora, id, esLaFuente ? it.fuenteId : null)
      if (esLaFuente) db.prepare('UPDATE feed_fuentes SET activa = 0 WHERE id = ?').run(it.fuenteId)
      hecho.push(`silencié a ${cuenta}${esLaFuente ? ' (y dejé de seguirla)' : ''}`)
    } else hecho.push('no tiene una cuenta que silenciar')
  } else {
    const conAudio = it.plataforma === 'youtube'
    if ((tramo === 'audio' || tramo === 'accion') && conAudio) {
      const y = await import('./youtube.ts')
      const e = await y.encolarYoutube(db, it.url, { nota: comentario ?? 'del feed' }, ahora).catch(() => null)
      if (e) { piezaId = e.piezaId; db.prepare('UPDATE feed_items SET pieza_id = ? WHERE id = ?').run(e.piezaId, id); hecho.push('a transcribir') }
      else { piezaId = await guardarEnCorpus(db, it, ahora); hecho.push('guardado (no se pudo encolar el audio)') }
    } else {
      piezaId = await guardarEnCorpus(db, it, ahora)
      hecho.push(tramo === 'audio' ? 'guardado (no trae audio para extraer)' : 'guardado')
    }
    if (tramo === 'accion') {
      const { anotarEnTablero } = await import('./fragua-destinos.ts')
      const que = signo < 0 ? 'comentar o derivar (en contra)' : 'seguir, sumar a una lista, compartir o comentar'
      const t = anotarEnTablero(db, {
        destino: 'humanas', titulo: `Feed ${valor}/12: ${it.titulo}`.slice(0, 200), sobre: tags[0] ?? null, prioridad: valor >= 11 ? 'alta' : 'media', origen: 'feed', superficie: 'feed',
        detalle: [`${it.url}`, `Lo puntuaste ${valor} (${signo < 0 ? 'negativo' : 'positivo'}): ${que}${b.agente ? `, o derivarlo a ${b.agente}` : ''}.`, comentario ? `Tu comentario: ${comentario}` : '', tags.length ? `Tags: ${tags.map((x) => `#${x}`).join(' ')}` : '', 'Desde tu cuenta: los agentes no publican ni siguen en redes por vos.'].filter(Boolean).join('\n'),
      }, ahora)
      hecho.push(`en Tareas humanas (#${t.id})`)
    }
  }
  // Los tags que son proyectos suyos quedan vinculados a la pieza.
  if (tramo !== 'slop' && piezaId && tags.length) {
    const ids = tags.map((t) => (db.prepare(`SELECT id FROM entidades WHERE tipo = 'proyecto' AND lower(nombre) = lower(?)`).get(t) as { id: number } | undefined)?.id).filter((x): x is number => !!x)
    if (ids.length) {
      const ya = JSON.parse(String((db.prepare('SELECT entidades FROM corpus WHERE id = ?').get(piezaId) as { entidades?: string } | undefined)?.entidades ?? '[]') || '[]') as number[]
      db.prepare('UPDATE corpus SET entidades = ? WHERE id = ?').run(JSON.stringify([...new Set([...ya, ...ids])]), piezaId)
    }
  }
  return { item: deItem(db.prepare('SELECT * FROM feed_items WHERE id = ?').get(id)), valor, signo, tramo, hecho, piezaId }
}
