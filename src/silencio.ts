/**
 * Que hable poco, y que un «basta» se respete en todos lados.
 * - Habla poco (Fragua #501, prendido de fábrica): lo que nadie pidió (la liga, la quema, los aportes, los pendientes, las
 *   sugerencias) no sale al chat ni a sus canales. Queda guardado en `novedades`: lo ve cuando quiere (Perfil → Que hable
 *   poco, o «¿qué hay de nuevo?»). Lo que pidió (encargos, respuestas, su run), el parte de la mañana y lo que se rompe
 *   siguen saliendo.
 * - Temas callados (Fragua #491): «no me hables más de X» quedaba en la memoria, pero los informes automáticos arman su
 *   texto sin mirarla y lo repetían. Acá queda como regla, y pasa por ella TODO lo que sale solo: se saca la frase o el
 *   ítem que lo nombra, y si no queda nada, no sale. También viaja en el prompt del chat y de los encargos programados.
 */
import { ajuste, fijarAjuste, type Db } from './db.ts'

const ESQUEMA = `CREATE TABLE IF NOT EXISTS temas_callados (id INTEGER PRIMARY KEY AUTOINCREMENT, tema TEXT NOT NULL UNIQUE, en INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS novedades (id INTEGER PRIMARY KEY AUTOINCREMENT, origen TEXT NOT NULL, texto TEXT NOT NULL, en INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS novedades_en ON novedades(en);`
const listas = new WeakSet<Db>()
function asegurar(db: Db) { if (!listas.has(db)) { db.exec(ESQUEMA); listas.add(db) } }

// ─── habla poco ─────────────────────────────────────────────────────────

export const hablaPoco = (db: Db) => ajuste(db, 'habla_poco') !== '0'
export function fijarHablaPoco(db: Db, si: boolean) { fijarAjuste(db, 'habla_poco', si ? '1' : '0'); return hablaPoco(db) }

/** Las rutinas cuyo mensaje sale igual: el parte de la mañana (uno solo; se apaga con silenciar_aviso). */
const SALEN = new Set(['matinal'])
/** Las que solo sirven para decirle algo: con «habla poco» ni corren (el cierre, además, tomaba lo siguiente que él escribía como respuesta). */
const SOLO_HABLAN = new Set(['cierre', 'bandeja', 'mano'])
export const rutinaSale = (db: Db, id: string) => !hablaPoco(db) || SALEN.has(id)
export const rutinaSoloHabla = (db: Db, id: string) => hablaPoco(db) && SOLO_HABLAN.has(id)

const GUARDAR_DIAS = 30
/** Lo que no se le dijo: queda para cuando pregunte. */
export function guardarNovedad(db: Db, origen: string, texto: string, ahora = Date.now()) {
  asegurar(db)
  db.prepare('DELETE FROM novedades WHERE en < ?').run(ahora - GUARDAR_DIAS * 86_400_000)
  if (db.prepare('SELECT 1 FROM novedades WHERE texto = ? AND en >= ?').get(texto, ahora - 86_400_000)) return
  db.prepare('INSERT INTO novedades (origen, texto, en) VALUES (?, ?, ?)').run(origen.slice(0, 40), texto.slice(0, 8000), ahora)
}
export function novedades(db: Db, o: { dias?: number; limite?: number } = {}, ahora = Date.now()): { id: number; origen: string; texto: string; en: number }[] {
  asegurar(db)
  return db.prepare('SELECT id, origen, texto, en FROM novedades WHERE en >= ? ORDER BY en DESC, id DESC LIMIT ?').all(ahora - (o.dias ?? 7) * 86_400_000, o.limite ?? 40) as { id: number; origen: string; texto: string; en: number }[]
}

// ─── los temas callados ─────────────────────────────────────────────────

const normal = (s: string) => s.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9ñ]+/g, ' ').trim()
const VACIAS = new Set(['sobre', 'para', 'con', 'los', 'las', 'del', 'que', 'una', 'uno', 'unos', 'unas', 'por', 'eso', 'esa', 'ese', 'esto', 'esta', 'este', 'tema', 'cosa', 'cosas', 'mas', 'mis', 'sus', 'tus', 'todo', 'toda', 'todos', 'todas', 'como', 'cada', 'sin'])
const raiz = (w: string) => (w.length > 4 ? w.replace(/(es|s)$/, '') : w)
const palabras = (s: string) => normal(s).split(' ').filter((w) => w.length >= 2).map(raiz)
/** Las palabras que hacen al tema (vacío: no dice de qué, como «eso»). */
export const palabrasDelTema = (tema: string) => [...new Set(normal(tema).split(' ').filter((w) => w.length >= 3 && !VACIAS.has(w)).map(raiz))]

/** ¿Este texto nombra el tema? Todas sus palabras si son una o dos; dos de cada tres si son más. */
export function nombra(texto: string, tema: string): boolean {
  const del = palabrasDelTema(tema)
  if (!del.length) return false
  const hay = new Set(palabras(texto))
  const n = del.filter((w) => hay.has(w)).length
  return n >= (del.length <= 2 ? del.length : Math.ceil(del.length * 0.66))
}

export function temasCallados(db: Db): { id: number; tema: string; en: number }[] {
  asegurar(db)
  return db.prepare('SELECT id, tema, en FROM temas_callados ORDER BY en DESC, id DESC').all() as { id: number; tema: string; en: number }[]
}

/** «No me hables más de X». Devuelve lo que ya está programado y lo nombra (para ofrecerle pausarlo). */
export function callarTema(db: Db, tema: string, ahora = Date.now()): { tema: string; programados: { id: number; titulo: string }[] } {
  const t = tema.replace(/\s+/g, ' ').replace(/^[«"'\s]+|[»"'\s.,;:!?]+$/g, '').slice(0, 80)
  if (!palabrasDelTema(t).length) throw new Error('¿De qué tema? Decímelo con una o dos palabras.')
  asegurar(db)
  db.prepare('INSERT INTO temas_callados (tema, en) VALUES (?, ?) ON CONFLICT(tema) DO UPDATE SET en = excluded.en').run(t, ahora)
  const ps = db.prepare('SELECT id, titulo, pedido FROM programados WHERE activo = 1').all() as { id: number; titulo: string; pedido: string }[]
  return { tema: t, programados: ps.filter((p) => nombra(`${p.titulo} ${p.pedido}`, t)).map((p) => ({ id: p.id, titulo: p.titulo })) }
}
/** «Volvé a hablarme de X» (por su id o por el tema). */
export function devolverTema(db: Db, cual: number | string): number {
  const xs = temasCallados(db).filter((t) => (typeof cual === 'number' ? t.id === cual : nombra(cual, t.tema) || nombra(t.tema, cual)))
  for (const x of xs) db.prepare('DELETE FROM temas_callados WHERE id = ?').run(x.id)
  return xs.length
}

/**
 * ¿Es un «basta»? De qué, si lo dice en la misma frase. `null`: no es. `''`: lo es, pero no dice de qué («no me hables más
 * de eso»): eso lo resuelve el modelo con lo último de la charla.
 */
export function temaDeBasta(texto: string): string | null {
  const m = /(?<!\p{L})(?:no (?:me |quiero que me )?(?:hables?|habl[eé]s|menciones?|nombres?|recuerdes?|repitas|insistas|digas|traigas)(?: nada)? m[aá]s|no me (?:vuelvas|sigas) (?:a )?(?:hablar|mencionar|nombrar|recordar|repetir|insistir|hablando|recordando|insistiendo|nombrando)|(?:dej[aá]|par[aá]) de (?:hablarme|mencionar(?:me)?|nombrar(?:me)?|recordar(?:me)?|repetir(?:me)?|insistir(?:me)?)|basta (?:ya )?(?:con|de))\s*(?:(?:de|del|con|sobre|en|a)(?!\p{L})\s*)?([^.,;:!?\n]*)/iu.exec(texto)
  if (!m) return null
  const t = m[1].replace(/^(?:lo|la|el|los|las|ese|esa|este|esta|tema|temas|lo de|que)\s+(?=\p{L})/iu, '').replace(/^(?:de|del|la|el|los|las|tema)\s+/iu, '').replace(/\s+(?:por favor|por hoy|nunca m[aá]s|ya)\s*$/iu, '').trim()
  return palabrasDelTema(t).length ? t.split(/\s+/).slice(0, 8).join(' ') : ''
}

/**
 * El texto sin lo que nombra un tema callado: se van los ítems y las frases que lo nombran, y el encabezado que se quedó
 * sin nada debajo. Si no había nada que sacar, vuelve igual. Vacío: era todo de eso.
 */
export function sinCallados(texto: string, temas: string[]): string {
  if (!temas.length || !temas.some((t) => nombra(texto, t))) return texto
  const toca = (s: string) => temas.some((t) => nombra(s, t))
  const esItem = (l: string) => /^\s*([-*•·✓✗]|\d+[.)])\s+/.test(l)
  const esCabeza = (l: string) => /^\s*#{1,6}\s/.test(l) || /:\**\s*$/.test(l) || /^\s*\*\*[^*]+\*\*\s*$/.test(l)
  const salen: { l: string; saco: boolean }[] = texto.split('\n').map((l) => {
    if (!l.trim() || !toca(l)) return { l, saco: false }
    if (esItem(l) || esCabeza(l)) return { l: '', saco: true }
    const trozos = l.split(/(?<=[.!?…])\s+|\s+·\s+/)
    const quedan = trozos.filter((x) => !toca(x))
    // Una frase que solo entre varias nombraba el tema (cada mitad en otra): se va la línea.
    const s = quedan.length === trozos.length ? '' : quedan.join(' ').trim()
    return { l: s, saco: !s }
  })
  const out: string[] = []
  for (let i = 0; i < salen.length; i++) {
    const x = salen[i]
    if (x.saco) continue
    if (esCabeza(x.l)) {
      // Tenía algo debajo y se fue todo: el encabezado también se va.
      let j = i + 1, sacados = 0, quedan = 0
      for (; j < salen.length && !(esCabeza(salen[j].l) && salen[j].l.trim()); j++) { if (salen[j].saco) sacados++; else if (salen[j].l.trim()) quedan++ }
      if (sacados && !quedan) continue
    }
    out.push(x.l)
  }
  const t = out.join('\n').replace(/\n{3,}/g, '\n\n').trim()
  // Solo quedó un saludo, un emoji o un título suelto: no hay nada que decir.
  return t.split('\n').some((l) => l.trim() && (esItem(l) || (!esCabeza(l) && palabras(l).length >= 3))) ? t : ''
}
export const filtrarCallados = (db: Db, texto: string) => sinCallados(texto, temasCallados(db).map((t) => t.tema))

/** Para el prompt del chat y de los encargos. */
export function calladosParaPrompt(db: Db): string {
  const ts = temasCallados(db)
  return ts.length ? `Te dijo basta con estos temas: no los nombres (ni al pie, ni de pasada, ni para decir que no los vas a nombrar), salvo que los traiga él en este mensaje: ${ts.map((t) => `«${t.tema}»`).join(', ')}.` : ''
}
export const REGLA_HABLA_POCO = '- Te pidió que hables menos. Contestá lo que pregunta y callate: sin novedades de la liga, de la quema, de los aportes ni de los pendientes, sin recordatorios y sin cierres con listas, salvo que los traiga él. Si pregunta qué hay de nuevo, está en ver_novedades.'

/** Para Perfil: cómo está. */
export async function estadoSilencio(db: Db) {
  const { estadoAvisos } = await import('./avisos.ts')
  return { hablaPoco: hablaPoco(db), temas: temasCallados(db), avisos: estadoAvisos(db), novedades: novedades(db, { limite: 30 }) }
}
