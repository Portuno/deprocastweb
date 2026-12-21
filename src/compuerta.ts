/**
 * La compuerta antes del gasto (Fragua #379) y la matriz de valores que la decide (Fragua #380).
 *
 * Nada pasa a la cola de destilado por el solo hecho de haber entrado al corpus. Cuando una pieza va a empezar la
 * ingesta (la primera etapa, la que gasta tokens), la compuerta la ubica en una matriz de ejes sacada de lo que él ya
 * validó y decide una de tres salidas:
 *  - pasa: se destila (dentro del tope diario de la cola de destilado; lo que no entra hoy espera a mañana).
 *  - vuelve: cae en la zona media o en la frontera; se junta en una cola corta para que él decida, con el eje en disputa
 *    y la pieza de enfrente.
 *  - no pasa: queda en el corpus, buscable, sin destilar.
 * Cada decisión guarda su valor esperado y de dónde sale (los ejes con su posición y su peso).
 *
 * La matriz: cada eje tiene dos polos («como lo que descartaste» ↔ «como lo que sellaste») y una zona media. Sale de lo
 * ya cribado: piezas con peso (7 o más arriba, 3 o menos abajo), quántomos sellados, piezas que Mastropiero le citó y
 * las decisiones suyas sobre la compuerta. Se recalibra sola cuando cambia esa evidencia y queda versionada. Sin
 * evidencia suficiente no decide: todo pasa, como antes. No gasta tokens.
 *
 * Además, él puede marcar una fuente entera como «solo guardar» (nunca se destila) o «destilar siempre».
 *
 * Dos ejes más que no salen de las piezas sino de lo que él ya dijo (#380, la parte que faltaba):
 *  - La Criba del 72: cada par que votó partido (|delta| ≥ 3) es un eje con sus dos frases como polos; una pieza que
 *    habla como el polo que votó alto tira para arriba. Pesa aunque la evidencia todavía no lo separe: es su voto.
 *  - El arquetipo: a cuál de sus 72 le toca la pieza (por el oficio y lo que maneja), y si de ese arquetipo él sella o
 *    descarta.
 * Y el choque con lo sellado: lo que iba a pasar y habla de lo mismo que un quántomo que él selló (alto) no se destila
 * todavía. A la mañana, en la nube, el modelo mira si lo contradice; si sí, va a su cola con lo sellado enfrente y se
 * le avisa; si no, sigue como si nada. Sin la nube no se retiene nada (nadie lo revisaría).
 */
import { ajuste, fijarAjuste, type Db } from './db.ts'

export const SALIDAS_COMPUERTA = ['pasa', 'vuelve', 'no_pasa'] as const
export type Salida = (typeof SALIDAS_COMPUERTA)[number]
export const POLITICAS_FUENTE = ['criba', 'guardar', 'siempre'] as const
export type Politica = (typeof POLITICAS_FUENTE)[number]

/** Lo mínimo de cada lado para que la matriz decida algo. */
export const EVIDENCIA_MINIMA = 5
const VIGENCIA_MS = 15 * 60_000
const MUESTRA = 600

const ESQUEMA = `
CREATE TABLE IF NOT EXISTS compuerta (
  corpus_id INTEGER PRIMARY KEY,
  salida TEXT NOT NULL,
  valor REAL,
  porque TEXT,
  disputa TEXT,
  enfrente INTEGER,
  version INTEGER,
  decidida_por TEXT NOT NULL,
  liberada_en INTEGER,
  en INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS compuerta_salida ON compuerta(salida, en);
CREATE TABLE IF NOT EXISTS compuerta_choques (
  corpus_id INTEGER NOT NULL,
  quantomo_id INTEGER NOT NULL,
  coincide REAL,
  estado TEXT NOT NULL DEFAULT 'pendiente',   -- pendiente | contradice | no | vencido
  por_que TEXT,
  en INTEGER NOT NULL,
  revisado_en INTEGER,
  PRIMARY KEY (corpus_id, quantomo_id)
);
CREATE INDEX IF NOT EXISTS compuerta_choques_estado ON compuerta_choques(estado, corpus_id);
CREATE TABLE IF NOT EXISTS compuerta_matriz (
  version INTEGER PRIMARY KEY AUTOINCREMENT,
  firma TEXT NOT NULL,
  ejes TEXT NOT NULL,
  si INTEGER NOT NULL,
  no INTEGER NOT NULL,
  corte REAL,
  banda REAL,
  en INTEGER NOT NULL
);`
const listos = new WeakSet<Db>()
export function asegurarCompuerta(db: Db) { if (!listos.has(db)) { db.exec(ESQUEMA); listos.add(db) } }

// ─── los ejes ───────────────────────────────────────────────────────────

type Pieza = { id: number; fuente: string; nivel: string | null; tipo: string | null; titulo: string; contenido: string }
type Eje = { id: string; nombre: string; polos: [string, string]; peso: number }
export type Posicion = { eje: string; nombre: string; posicion: number; peso: number; polo: string }

const EJES: Omit<Eje, 'peso'>[] = [
  { id: 'fuente', nombre: 'La fuente', polos: ['fuente que descartás', 'fuente que sellás'] },
  { id: 'voz', nombre: 'La voz (nivel)', polos: ['voz que no usás', 'voz que usás'] },
  { id: 'forma', nombre: 'La forma (tipo de pieza)', polos: ['forma que descartás', 'forma que sellás'] },
  { id: 'largo', nombre: 'El largo', polos: ['largo que descartás', 'largo que sellás'] },
  { id: 'tema', nombre: 'De qué habla', polos: ['como lo que descartaste', 'como lo que sellaste'] },
  { id: 'criba', nombre: 'Lo que votaste (Criba del 72)', polos: ['como el polo que votaste bajo', 'como el polo que votaste alto'] },
  { id: 'arquetipo', nombre: 'El arquetipo que le toca', polos: ['arquetipo cuyo material descartás', 'arquetipo cuyo material sellás'] },
]
/** Lo que pesa el eje de la Criba aunque la evidencia todavía no lo separe (es su voto, no una inferencia). */
const PESO_CRIBA = 0.15
const NOMBRE_CHOQUE = 'Choca con algo sellado'

const sinTildes = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
function terminos(p: Pick<Pieza, 'titulo' | 'contenido'>): Set<string> {
  return new Set((sinTildes(`${p.titulo} ${p.contenido.slice(0, 3000)}`).match(/[a-zñ]{4,}/g) ?? []).slice(0, 800))
}
// Raíces de cinco letras: «decidir», «decisión» y «decidí» caen juntas sin un diccionario.
const VACIAS = new Set(['porqu', 'cuand', 'donde', 'tambi', 'sobre', 'entre', 'hacer', 'puede', 'sient', 'mucho', 'algun', 'otros', 'otras', 'despu', 'antes', 'mient', 'todos', 'todas', 'siemp', 'nunca', 'aunqu', 'estoy', 'tengo', 'quier', 'esto', 'esta', 'para', 'como', 'pero', 'cada', 'algo', 'nada', 'solo', 'cosa', 'cosas', 'desde', 'hasta', 'veces'])
const raices = (t: Iterable<string>) => { const r = new Set<string>(); for (const w of t) { const x = w.slice(0, 5); if (!VACIAS.has(x)) r.add(x) } return r }
const raicesDe = (s: string) => raices(sinTildes(s).match(/[a-zñ]{4,}/g) ?? [])

/** Los pares de la Criba del 72 que votó partidos, con un índice raíz → (par, lado). */
type CribaIdx = { pares: { tension: string; alto: string; bajo: string; nAlto: number; nBajo: number }[]; indice: Map<string, [number, 1 | -1][]> }
function cargarCriba(db: Db): CribaIdx {
  const idx: CribaIdx = { pares: [], indice: new Map() }
  let filas: { items: string; pares: string; votos: string }[] = []
  try {
    filas = db.prepare(`SELECT c.items, c.pares, s.votos FROM cribas72 c JOIN criba72_sesiones s ON s.id = (SELECT id FROM criba72_sesiones WHERE criba_id = c.id AND estado != 'archivada' ORDER BY id DESC LIMIT 1) WHERE c.archivada = 0`).all() as typeof filas
  } catch { return idx } // una base sin la Criba
  for (const f of filas) {
    let items: string[] = [], pares: [number, string, number, number][] = [], votos: Record<string, number> = {}
    try { items = JSON.parse(f.items); pares = JSON.parse(f.pares); votos = JSON.parse(f.votos) } catch { continue }
    for (const [, tension, a, b] of pares) {
      const va = votos[String(a)], vb = votos[String(b)]
      if (!va || !vb || Math.abs(va - vb) < 3) continue // solo los partidos dicen hacia dónde
      const [alto, bajo] = va > vb ? [items[a - 1], items[b - 1]] : [items[b - 1], items[a - 1]]
      if (!alto || !bajo) continue
      const rA = raicesDe(alto), rB = raicesDe(bajo)
      const i = idx.pares.push({ tension: String(tension ?? ''), alto, bajo, nAlto: rA.size, nBajo: rB.size }) - 1
      for (const r of rA) if (!rB.has(r)) { const v = idx.indice.get(r) ?? []; v.push([i, 1]); idx.indice.set(r, v) }
      for (const r of rB) if (!rA.has(r)) { const v = idx.indice.get(r) ?? []; v.push([i, -1]); idx.indice.set(r, v) }
    }
  }
  return idx
}
/** Dónde cae una pieza entre los polos que votó: de -1 (como lo que votó bajo) a +1 (como lo que votó alto), y el par que más tira. */
function posCriba(idx: CribaIdx | null, r: Set<string>): { pos: number; par: number | null } {
  if (!idx?.pares.length) return { pos: 0, par: null }
  const score = new Map<number, number>()
  for (const x of r) for (const [i, lado] of idx.indice.get(x) ?? []) {
    const p = idx.pares[i]
    score.set(i, (score.get(i) ?? 0) + lado / Math.max(1, lado > 0 ? p.nAlto : p.nBajo))
  }
  let total = 0, par: number | null = null, mejor = 0
  for (const [i, s] of score) { total += s; if (Math.abs(s) > mejor) { mejor = Math.abs(s); par = i } }
  return { pos: Math.tanh(total * 2), par }
}

/** Los arquetipos con oficio o con lo que manejan, por raíz. */
type ArqIdx = { nombres: Map<number, string>; indice: Map<string, number[]> }
function cargarArquetipos(db: Db): ArqIdx {
  const idx: ArqIdx = { nombres: new Map(), indice: new Map() }
  try {
    for (const f of db.prepare(`SELECT n, oficio, maneja, ejemplo FROM arquetipo_fichas WHERE COALESCE(oficio, maneja) IS NOT NULL`).all() as { n: number; oficio: string | null; maneja: string | null; ejemplo: string | null }[]) {
      idx.nombres.set(f.n, f.oficio?.trim() || `arquetipo ${f.n}`)
      for (const r of raicesDe(`${f.oficio ?? ''} ${f.maneja ?? ''} ${f.ejemplo ?? ''}`)) { const v = idx.indice.get(r) ?? []; v.push(f.n); idx.indice.set(r, v) }
    }
  } catch { /* sin la tabla */ }
  return idx
}
/** A qué arquetipo le toca: el que más raíces comparte (dos como mínimo). */
function arquetipoDe(idx: ArqIdx | null, r: Set<string>): string {
  if (!idx?.nombres.size) return '—'
  const n = new Map<number, number>()
  for (const x of r) for (const a of idx.indice.get(x) ?? []) n.set(a, (n.get(a) ?? 0) + 1)
  let mejor: number | null = null, c = 1
  for (const [a, k] of n) if (k > c) { c = k; mejor = a }
  return mejor == null ? '—' : idx.nombres.get(mejor)!
}

const balde = (n: number) => n < 300 ? 'corta' : n < 2000 ? 'media' : n < 10_000 ? 'larga' : 'muy larga'
const categoria = (p: Pieza, eje: string, arq: ArqIdx | null = null, r?: Set<string>) =>
  eje === 'fuente' ? p.fuente : eje === 'voz' ? p.nivel ?? '—' : eje === 'forma' ? p.tipo ?? 'materia' : eje === 'arquetipo' ? arquetipoDe(arq, r ?? raices(terminos(p))) : balde(p.contenido.length)

type Matriz = {
  version: number | null
  activa: boolean
  si: number
  no: number
  ejes: Eje[]
  /** Por eje categórico: categoría → [sí, no]. */
  cuentas: Record<string, Record<string, [number, number]>>
  /** De qué habla: término → log-odds (sí contra no). */
  vocab: Map<string, number>
  corte: number
  banda: number
  muestra: { id: number; si: boolean; t: Set<string> }[]
  criba: CribaIdx | null
  arquetipos: ArqIdx | null
  en: number
}

/** La posición de una categoría: de -1 (todo descartado) a +1 (todo sellado); con poca evidencia, cerca de la zona media. */
function posCategoria(c: [number, number] | undefined) {
  if (!c) return 0
  return (c[0] - c[1]) / (c[0] + c[1] + 2)
}
function posTema(vocab: Map<string, number>, t: Set<string>) {
  let s = 0, n = 0
  for (const x of t) { const v = vocab.get(x); if (v != null) { s += v; n++ } }
  return n ? Math.tanh(s / Math.sqrt(n)) : 0
}

const corto = (s: string, n = 60) => (s.length > n ? `${s.slice(0, n - 1)}…` : s)
function posiciones(m: Matriz, p: Pieza, t = terminos(p)): Posicion[] {
  const r5 = raices(t)
  return m.ejes.map((e) => {
    let posicion: number, detalle: string | null = null
    if (e.id === 'tema') posicion = posTema(m.vocab, t)
    else if (e.id === 'criba') {
      const c = posCriba(m.criba, r5)
      posicion = c.pos
      const par = c.par != null ? m.criba!.pares[c.par] : null
      if (par) detalle = `${par.tension ? `${par.tension}: ` : ''}como «${corto(posicion > 0 ? par.alto : par.bajo)}»`
    } else {
      const k = categoria(p, e.id, m.arquetipos, r5)
      posicion = posCategoria(m.cuentas[e.id]?.[k])
      if (e.id === 'arquetipo' && k !== '—') detalle = k
    }
    const r = Math.round(posicion * 100) / 100
    const polo = Math.abs(r) < 0.15 ? 'zona media' : r > 0 ? e.polos[1] : e.polos[0]
    return { eje: e.id, nombre: e.nombre, posicion: r, peso: e.peso, polo: detalle && Math.abs(r) >= 0.15 ? `${polo} (${detalle})` : polo }
  })
}
function valorDe(ps: Posicion[]) {
  const w = ps.reduce((s, p) => s + p.peso, 0)
  return w ? ps.reduce((s, p) => s + p.peso * p.posicion, 0) / w : 0
}

// ─── la evidencia: lo que él ya validó ──────────────────────────────────

function evidencia(db: Db): { si: Set<number>; no: Set<number> } {
  asegurarCompuerta(db)
  const si = new Set<number>(), no = new Set<number>()
  for (const r of db.prepare(`SELECT id, peso FROM corpus WHERE peso IS NOT NULL AND (peso >= 7 OR peso <= 3)`).all() as { id: number; peso: number }[]) (r.peso >= 7 ? si : no).add(r.id)
  for (const r of db.prepare(`SELECT pieza_id AS id, peso FROM quantomos WHERE etapa = 'sellado' AND pieza_id IS NOT NULL AND peso IS NOT NULL AND (peso >= 7 OR peso <= 3)`).all() as { id: number; peso: number }[]) (r.peso >= 7 ? si : no).add(r.id)
  for (const r of db.prepare(`SELECT texto FROM mensajes WHERE rol = 'asistente' AND texto LIKE '%[#%' ORDER BY id DESC LIMIT 3000`).all() as { texto: string }[]) {
    for (const x of r.texto.matchAll(/\[#(\d+)\]/g)) si.add(Number(x[1]))
  }
  // Lo que él decidió en la compuerta manda sobre todo lo demás.
  for (const r of db.prepare(`SELECT corpus_id AS id, salida FROM compuerta WHERE decidida_por = 'operador' AND salida != 'vuelve'`).all() as { id: number; salida: string }[]) {
    if (r.salida === 'pasa') { si.add(r.id); no.delete(r.id) } else { no.add(r.id); si.delete(r.id) }
  }
  for (const id of si) no.delete(id) // citada y descartada a la vez: la cita pesa más
  return { si, no }
}

const caches = new WeakMap<Db, Matriz>()
/** Que la próxima decisión recalcule la matriz (él corrigió algo, cambió una política). */
export function invalidarMatriz(db: Db) { caches.delete(db) }

/** La matriz vigente (recalibrada si cambió la evidencia; cada calibración distinta queda como versión nueva). */
export function matriz(db: Db, ahora = Date.now()): Matriz {
  const c = caches.get(db)
  if (c && ahora - c.en < VIGENCIA_MS) return c
  const { si, no } = evidencia(db)
  const ids = [...si, ...no].sort((a, b) => b - a).slice(0, 4000)
  const leer = db.prepare('SELECT id, fuente, nivel, tipo, titulo, substr(contenido, 1, 3000) AS contenido FROM corpus WHERE id = ?')
  const piezas = ids.map((id) => leer.get(id) as Pieza | undefined).filter((p): p is Pieza => !!p)
  const nSi = piezas.filter((p) => si.has(p.id)).length, nNo = piezas.length - nSi
  const criba = cargarCriba(db), arquetipos = cargarArquetipos(db)
  const vacia: Matriz = { version: null, activa: false, si: nSi, no: nNo, ejes: EJES.map((e) => ({ ...e, peso: 0 })), cuentas: {}, vocab: new Map(), corte: 0, banda: 0, muestra: [], criba, arquetipos, en: ahora }
  if (nSi < EVIDENCIA_MINIMA || nNo < EVIDENCIA_MINIMA) { caches.set(db, vacia); return vacia }
  // Cuentas por categoría.
  const ts = new Map(piezas.map((p) => [p.id, terminos(p)]))
  const rs = new Map([...ts].map(([id, t]) => [id, raices(t)]))
  const cuentas: Matriz['cuentas'] = {}
  for (const e of EJES) if (e.id !== 'tema' && e.id !== 'criba') {
    const t: Record<string, [number, number]> = {}
    for (const p of piezas) { const k = categoria(p, e.id, arquetipos, rs.get(p.id)); t[k] ??= [0, 0]; t[k][si.has(p.id) ? 0 : 1]++ }
    cuentas[e.id] = t
  }
  // De qué habla: términos que separan lo sellado de lo descartado.
  const df = new Map<string, [number, number]>()
  for (const p of piezas) for (const x of ts.get(p.id)!) { const v = df.get(x) ?? [0, 0]; v[si.has(p.id) ? 0 : 1]++; df.set(x, v) }
  const lo = [...df].filter(([, [a, b]]) => a + b >= 2).map(([x, [a, b]]) => [x, Math.log((a + 1) / (nSi + 2)) - Math.log((b + 1) / (nNo + 2))] as [string, number])
  const vocab = new Map(lo.sort((a, b) => Math.abs(b[1]) - Math.abs(a[1])).slice(0, 600))
  // El peso de cada eje: cuánto separó lo sellado de lo descartado.
  const prov: Matriz = { ...vacia, activa: true, ejes: EJES.map((e) => ({ ...e, peso: 1 })), cuentas, vocab }
  const pos = piezas.map((p) => ({ p, ps: posiciones(prov, p, ts.get(p.id)) }))
  const media = (xs: number[]) => xs.length ? xs.reduce((s, x) => s + x, 0) / xs.length : 0
  const ejes = EJES.map((e, i) => {
    const a = media(pos.filter((x) => si.has(x.p.id)).map((x) => x.ps[i].posicion)), b = media(pos.filter((x) => !si.has(x.p.id)).map((x) => x.ps[i].posicion))
    const aprendido = Math.round(Math.max(0, a - b) * 100) / 100
    return { ...e, peso: e.id === 'criba' && criba.pares.length ? Math.max(PESO_CRIBA, aprendido) : aprendido }
  })
  const m: Matriz = { ...prov, ejes }
  const valores = pos.map((x) => ({ si: si.has(x.p.id), v: valorDe(posiciones(m, x.p, ts.get(x.p.id))) }))
  const mSi = media(valores.filter((x) => x.si).map((x) => x.v)), mNo = media(valores.filter((x) => !x.si).map((x) => x.v))
  m.corte = Math.round(((mSi + mNo) / 2) * 1000) / 1000
  m.banda = Math.round(Math.max(0.05, (mSi - mNo) / 4) * 1000) / 1000
  if (!ejes.some((e) => e.peso > 0)) m.activa = false // la evidencia no separa nada: no decide
  m.muestra = piezas.slice(0, MUESTRA).map((p) => ({ id: p.id, si: si.has(p.id), t: ts.get(p.id)! }))
  // Versión: una nueva solo si cambió la calibración.
  const firma = JSON.stringify([nSi, nNo, ejes.map((e) => e.peso), m.corte, m.banda])
  const ultima = db.prepare('SELECT version, firma FROM compuerta_matriz ORDER BY version DESC LIMIT 1').get() as { version: number; firma: string } | undefined
  m.version = ultima?.firma === firma ? ultima.version
    : Number(db.prepare('INSERT INTO compuerta_matriz (firma, ejes, si, no, corte, banda, en) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(firma, JSON.stringify(ejes.map(({ id, nombre, polos, peso }) => ({ id, nombre, polos, peso }))), nSi, nNo, m.corte, m.banda, ahora).lastInsertRowid)
  caches.set(db, m)
  return m
}

// ─── políticas por fuente ───────────────────────────────────────────────

export function politicas(db: Db): Record<string, Politica> {
  try { return JSON.parse(ajuste(db, 'compuerta_fuentes') ?? '{}') } catch { return {} }
}

/** «Solo guardar» (nunca se destila), «destilar siempre» o «criba» (lo decide la matriz, por defecto). Rehace lo que espera de esa fuente. */
export function fijarPolitica(db: Db, fuente: string, politica: Politica, ahora = Date.now()) {
  if (!POLITICAS_FUENTE.includes(politica)) throw new Error(`Política desconocida: ${politica} (criba, guardar o siempre)`)
  if (!(db.prepare('SELECT 1 FROM corpus WHERE fuente = ? LIMIT 1').get(fuente)) && !(db.prepare('SELECT 1 FROM fuentes WHERE id = ?').get(fuente))) throw new Error(`No conozco la fuente «${fuente}»`)
  asegurarCompuerta(db)
  const ps = politicas(db)
  if (politica === 'criba') delete ps[fuente]; else ps[fuente] = politica
  fijarAjuste(db, 'compuerta_fuentes', JSON.stringify(ps))
  invalidarMatriz(db)
  // Lo que espera (o todavía no arrancó) de esa fuente se vuelve a decidir con la política nueva.
  const esperan = db.prepare(`SELECT t.corpus_id AS id FROM tareas t JOIN corpus c ON c.id = t.corpus_id
    WHERE t.pipeline = 'ingesta' AND t.etapa = 0 AND t.estado IN ('pendiente', 'en_espera') AND c.fuente = ?`).all(fuente) as { id: number }[]
  db.prepare(`DELETE FROM compuerta WHERE decidida_por != 'operador' AND corpus_id IN (SELECT id FROM corpus WHERE fuente = ?)`).run(fuente)
  let rehechas = 0
  for (const { id } of esperan) { aplicarAEspera(db, id, decidir(db, id, ahora), ahora); rehechas++ }
  return { fuente, politica, rehechas }
}

// ─── la decisión ────────────────────────────────────────────────────────

export type Decision = { corpusId: number; salida: Salida; valor: number | null; porque: string[]; posiciones: Posicion[]; disputa: string | null; enfrente: number | null; version: number | null; decididaPor: 'matriz' | 'politica' | 'operador' | 'sin_matriz' | 'criba' }

/** Ubica una pieza en la matriz y dice qué salida le toca (sin aplicarla). */
export function decidir(db: Db, corpusId: number, ahora = Date.now()): Decision {
  asegurarCompuerta(db)
  const p = db.prepare('SELECT id, fuente, nivel, tipo, titulo, substr(contenido, 1, 3000) AS contenido, peso FROM corpus WHERE id = ?').get(corpusId) as (Pieza & { peso: number | null }) | undefined
  if (!p) throw new Error(`No existe la pieza ${corpusId}`)
  const base = { corpusId, posiciones: [] as Posicion[], disputa: null, enfrente: null }
  const suya = db.prepare(`SELECT salida FROM compuerta WHERE corpus_id = ? AND decidida_por = 'operador'`).get(corpusId) as { salida: Salida } | undefined
  if (suya) return { ...base, salida: suya.salida, valor: null, porque: ['lo decidiste vos'], version: null, decididaPor: 'operador' }
  const pol = politicas(db)[p.fuente]
  if (pol === 'guardar') return { ...base, salida: 'no_pasa', valor: null, porque: [`la fuente «${p.fuente}» es de solo guardar`], version: null, decididaPor: 'politica' }
  if (pol === 'siempre') return { ...base, salida: 'pasa', valor: null, porque: [`la fuente «${p.fuente}» se destila siempre`], version: null, decididaPor: 'politica' }
  // Un choque con lo sellado que el modelo confirmó: vuelve a él, con lo sellado enfrente, hasta que decida.
  try {
    const k = db.prepare(`SELECT k.quantomo_id AS q, k.por_que, q.texto, q.pieza_id FROM compuerta_choques k JOIN quantomos q ON q.id = k.quantomo_id WHERE k.corpus_id = ? AND k.estado = 'contradice' LIMIT 1`).get(corpusId) as { q: number; por_que: string | null; texto: string; pieza_id: number | null } | undefined
    if (k) return { ...base, salida: 'vuelve', valor: null, porque: [`contradice algo que sellaste: «${k.texto.slice(0, 120)}»`], disputa: 'choque', enfrente: k.pieza_id, version: null, decididaPor: 'matriz' }
  } catch { /* sin quántomos */ }
  if (p.peso != null && (p.peso >= 7 || p.peso <= 3)) return { ...base, salida: p.peso >= 7 ? 'pasa' : 'no_pasa', valor: null, porque: [`ya la pesaste: ${p.peso}`], version: null, decididaPor: 'criba' }
  const m = matriz(db, ahora)
  if (!m.activa) return { ...base, salida: 'pasa', valor: null, porque: [`la matriz todavía no tiene evidencia (${m.si} validadas arriba, ${m.no} abajo; hacen falta ${EVIDENCIA_MINIMA} de cada lado)`], version: null, decididaPor: 'sin_matriz' }
  const t = terminos(p)
  const ps = posiciones(m, p, t)
  const valor = Math.round(valorDe(ps) * 1000) / 1000
  const salida: Salida = valor >= m.corte + m.banda ? 'pasa' : valor <= m.corte - m.banda ? 'no_pasa' : 'vuelve'
  const fuertes = ps.filter((x) => x.peso > 0).sort((a, b) => b.peso * Math.abs(b.posicion) - a.peso * Math.abs(a.posicion))
  const porque = fuertes.slice(0, 3).map((x) => `${x.nombre}: ${x.polo} (${x.posicion > 0 ? '+' : ''}${x.posicion})`)
  let disputa: string | null = null, enfrente: number | null = null
  if (salida === 'vuelve') {
    // El eje en disputa: el que más tira en contra de lo que dicen los demás; si no hay, el de más peso en la zona media.
    const signo = Math.sign(valor - m.corte) || 1
    const contra = fuertes.find((x) => Math.sign(x.posicion) === -signo && Math.abs(x.posicion) >= 0.15)
    disputa = (contra ?? ps.filter((x) => x.peso > 0).sort((a, b) => b.peso - a.peso)[0])?.eje ?? null
    // La pieza de enfrente: la más parecida del otro lado de la frontera.
    const lado = valor >= m.corte ? false : true
    let mejor = 0
    for (const x of m.muestra) {
      if (x.si !== lado || x.id === corpusId) continue
      let comun = 0
      for (const w of t) if (x.t.has(w)) comun++
      const j = comun / (t.size + x.t.size - comun || 1)
      if (j > mejor) { mejor = j; enfrente = x.id }
    }
  }
  return { corpusId, salida, valor, porque, posiciones: ps, disputa, enfrente, version: m.version, decididaPor: 'matriz' }
}

function guardar(db: Db, d: Decision, ahora: number, liberada: boolean) {
  db.prepare(`INSERT INTO compuerta (corpus_id, salida, valor, porque, disputa, enfrente, version, decidida_por, liberada_en, en) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(corpus_id) DO UPDATE SET salida = excluded.salida, valor = excluded.valor, porque = excluded.porque, disputa = excluded.disputa, enfrente = excluded.enfrente,
      version = excluded.version, decidida_por = excluded.decidida_por, liberada_en = COALESCE(excluded.liberada_en, compuerta.liberada_en), en = excluded.en`)
    .run(d.corpusId, d.salida, d.valor, JSON.stringify({ porque: d.porque, posiciones: d.posiciones }), d.disputa, d.enfrente, d.version, d.decididaPor === 'sin_matriz' ? 'matriz' : d.decididaPor, liberada ? ahora : null, ahora)
}

/** El tope diario de la cola de destilado (piezas que empiezan a gastar en 24 horas). */
export function topeDestilado(db: Db) { return Math.max(0, Number(ajuste(db, 'destilar_por_dia') ?? 15) || 0) }
export function liberadasHoy(db: Db, ahora = Date.now()) {
  asegurarCompuerta(db)
  return (db.prepare('SELECT COUNT(*) AS n FROM compuerta WHERE liberada_en >= ?').get(ahora - 86_400_000) as { n: number }).n
}

/**
 * La compuerta en el momento de publicar la primera etapa de la ingesta: devuelve el estado con el que nace la tarea
 * («pendiente» si pasa y hay lugar hoy; «en_espera» si no). Sin matriz y sin política, todo pasa como antes.
 */
export function compuertaDeIngesta(db: Db, corpusId: number, ahora = Date.now()): 'pendiente' | 'en_espera' {
  if (ajuste(db, 'compuerta') === '0') return 'pendiente'
  const d = decidir(db, corpusId, ahora)
  // Lo que iba a pasar y habla de lo mismo que algo sellado espera a que se vea si lo contradice (solo con la nube).
  if (d.salida === 'pasa' && d.decididaPor !== 'operador' && d.decididaPor !== 'politica' && anotarChoques(db, corpusId, ahora)) {
    guardar(db, { ...d, porque: [...d.porque, 'habla de lo mismo que algo que sellaste: espera a ver si lo contradice'] }, ahora, false)
    return 'en_espera'
  }
  if (d.decididaPor === 'sin_matriz') return 'pendiente'
  const hayLugar = d.salida === 'pasa' && (d.decididaPor === 'operador' || liberadasHoy(db, ahora) < topeDestilado(db))
  guardar(db, d, ahora, hayLugar)
  return hayLugar ? 'pendiente' : 'en_espera'
}

/** Reaplica una decisión a una tarea que espera o todavía no arrancó. */
function aplicarAEspera(db: Db, corpusId: number, d: Decision, ahora: number) {
  const libera = d.salida === 'pasa' && (d.decididaPor === 'operador' || d.decididaPor === 'sin_matriz' || liberadasHoy(db, ahora) < topeDestilado(db))
  guardar(db, d, ahora, libera)
  db.prepare(`UPDATE tareas SET estado = ?, asignada_a = NULL, actualizada_en = ? WHERE corpus_id = ? AND pipeline = 'ingesta' AND etapa = 0 AND estado IN ('pendiente', 'en_espera')`)
    .run(libera ? 'pendiente' : 'en_espera', ahora, corpusId)
}

/** Él decide una pieza de la frontera (o corrige a la máquina): queda como evidencia y la matriz se recalibra. */
export function decidirPieza(db: Db, corpusId: number, salida: 'pasa' | 'no_pasa', ahora = Date.now()) {
  if (salida !== 'pasa' && salida !== 'no_pasa') throw new Error('Pasa o no pasa')
  if (!(db.prepare('SELECT 1 FROM corpus WHERE id = ?').get(corpusId))) throw new Error(`No existe la pieza ${corpusId}`)
  asegurarCompuerta(db)
  const antes = db.prepare('SELECT salida, decidida_por FROM compuerta WHERE corpus_id = ?').get(corpusId) as { salida: Salida; decidida_por: string } | undefined
  const d: Decision = { corpusId, salida, valor: null, porque: ['lo decidiste vos'], posiciones: [], disputa: null, enfrente: null, version: null, decididaPor: 'operador' }
  aplicarAEspera(db, corpusId, d, ahora)
  invalidarMatriz(db)
  return { corpusId, salida, antes: antes?.salida ?? null, corrigio: !!antes && antes.decidida_por !== 'operador' && antes.salida !== salida }
}

/** Marca como liberadas las piezas que el reparto de la mañana soltó (para el tope del día). */
export function marcarLiberadas(db: Db, corpusIds: number[], ahora = Date.now()) {
  asegurarCompuerta(db)
  const upd = db.prepare(`INSERT INTO compuerta (corpus_id, salida, decidida_por, liberada_en, en) VALUES (?, 'pasa', 'matriz', ?, ?) ON CONFLICT(corpus_id) DO UPDATE SET liberada_en = excluded.liberada_en`)
  for (const id of corpusIds) upd.run(id, ahora, ahora)
}

// ─── lo que ve él ───────────────────────────────────────────────────────

/** La cola corta: lo que la matriz no pudo resolver, con el eje en disputa y la pieza de enfrente. */
export function frontera(db: Db, limite = 20) {
  asegurarCompuerta(db)
  const m = matriz(db)
  return (db.prepare(`SELECT g.corpus_id AS id, g.valor, g.disputa, g.enfrente, g.porque, c.titulo, c.fuente, e.titulo AS titulo_enfrente
    FROM compuerta g JOIN corpus c ON c.id = g.corpus_id LEFT JOIN corpus e ON e.id = g.enfrente
    WHERE g.salida = 'vuelve' AND g.decidida_por = 'matriz' ORDER BY abs(COALESCE(g.valor, 0) - ?) LIMIT ?`).all(m.corte, limite) as any[]).map((r) => ({
    id: r.id, titulo: r.titulo, fuente: r.fuente, valor: r.valor,
    disputa: r.disputa === 'choque' ? NOMBRE_CHOQUE : r.disputa ? EJES.find((e) => e.id === r.disputa)?.nombre ?? r.disputa : null,
    enfrente: r.enfrente ? { id: r.enfrente, titulo: r.titulo_enfrente, lado: r.disputa === 'choque' || (r.valor ?? 0) < m.corte ? 'sellada' : 'descartada' } : null,
    porque: (() => { try { return JSON.parse(r.porque).porque as string[] } catch { return [] } })(),
    choque: r.disputa === 'choque' ? ((db.prepare(`SELECT k.quantomo_id AS quantomo, q.texto, k.por_que AS porQue FROM compuerta_choques k JOIN quantomos q ON q.id = k.quantomo_id WHERE k.corpus_id = ? AND k.estado = 'contradice' LIMIT 1`).get(r.id) as { quantomo: number; texto: string; porQue: string | null } | undefined) ?? null) : null,
  }))
}

/**
 * El informe de la semana: tokens gastados en destilar contra piezas de verdad citadas después, y qué porción se fue en
 * material que nadie usó. Más lo que hizo la compuerta en la ventana.
 */
export function informeCompuerta(db: Db, dias = 7, ahora = Date.now()) {
  asegurarCompuerta(db)
  const desde = ahora - dias * 86_400_000
  const g = db.prepare(`SELECT COALESCE(SUM(COALESCE(tokens_in, 0) + COALESCE(tokens_out, 0)), 0) AS tokens, ROUND(COALESCE(SUM(creditos), 0), 2) AS creditos
    FROM llamadas WHERE en >= ? AND clase IN ('extractor', 'clasificador', 'vectorizador')`).get(desde) as { tokens: number; creditos: number }
  const destiladas = (db.prepare(`SELECT DISTINCT corpus_id AS id FROM tareas WHERE pipeline = 'ingesta' AND etapa = 0 AND estado = 'hecha' AND actualizada_en >= ? AND corpus_id IS NOT NULL`).all(desde) as { id: number }[]).map((r) => r.id)
  const citadas = new Set<number>()
  for (const r of db.prepare(`SELECT texto FROM mensajes WHERE rol = 'asistente' AND en >= ? AND texto LIKE '%[#%'`).all(desde) as { texto: string }[]) for (const x of r.texto.matchAll(/\[#(\d+)\]/g)) citadas.add(Number(x[1]))
  const usadas = destiladas.filter((id) => citadas.has(id)).length
  const sinUso = destiladas.length ? 1 - usadas / destiladas.length : 0
  const salidas = Object.fromEntries(SALIDAS_COMPUERTA.map((s) => [s, 0])) as Record<Salida, number>
  for (const r of db.prepare(`SELECT salida, COUNT(*) AS n FROM compuerta WHERE en >= ? GROUP BY salida`).all(desde) as { salida: Salida; n: number }[]) salidas[r.salida] = r.n
  const m = matriz(db, ahora)
  return {
    dias, tokens: g.tokens, creditos: g.creditos, destiladas: destiladas.length, citadas: usadas,
    porcionSinUso: Math.round(sinUso * 100) / 100, tokensSinUso: Math.round(g.tokens * sinUso),
    compuerta: salidas, frontera: (db.prepare(`SELECT COUNT(*) AS n FROM compuerta WHERE salida = 'vuelve' AND decidida_por = 'matriz'`).get() as { n: number }).n,
    tope: topeDestilado(db), liberadasHoy: liberadasHoy(db, ahora),
    matriz: { version: m.version, activa: m.activa, si: m.si, no: m.no, corte: m.corte, banda: m.banda, ejes: m.ejes.map(({ id, nombre, polos, peso }) => ({ id, nombre, polos, peso })) },
    politicas: politicas(db),
  }
}

export function textoInforme(r: ReturnType<typeof informeCompuerta>) {
  const pct = Math.round(r.porcionSinUso * 100)
  return [
    `En ${r.dias} días se destilaron ${r.destiladas} piezas (${r.tokens.toLocaleString('es-AR')} tokens${r.creditos ? `, ${r.creditos} créditos` : ''}); Mastropiero te citó ${r.citadas}.`,
    r.destiladas ? `El ${pct} % se fue en material que nadie usó (unos ${r.tokensSinUso.toLocaleString('es-AR')} tokens).` : '',
    r.matriz.activa ? `La compuerta: ${r.compuerta.pasa} pasaron, ${r.compuerta.no_pasa} quedaron guardadas sin destilar, ${r.frontera} esperan tu decisión.` : `La compuerta todavía no decide: le falta evidencia (${r.matriz.si} arriba, ${r.matriz.no} abajo).`,
  ].filter(Boolean).join(' ')
}

// ─── el choque con lo sellado ───────────────────────────────────────────

const enLaNube = () => process.env.MASTRO_NUBE === '1' || process.env.MASTRO_REPROCESO_LOCAL === '1'
/** Lo mínimo en común para sospechar que hablan de lo mismo: raíces compartidas y la parte del quántomo que cubren. */
const CHOQUE_RAICES = 3
const CHOQUE_COBERTURA = 0.4
const VENCE_CHOQUE = 3 * 86_400_000

type Sellados = { q: { id: number; pieza: number | null; texto: string; n: number }[]; indice: Map<string, number[]>; en: number }
const sellados = new WeakMap<Db, Sellados>()
function selladosDe(db: Db, ahora: number): Sellados {
  const c = sellados.get(db)
  if (c && ahora - c.en < VIGENCIA_MS) return c
  const s: Sellados = { q: [], indice: new Map(), en: ahora }
  const filas = db.prepare(`SELECT id, pieza_id, texto FROM quantomos WHERE etapa = 'sellado' AND peso >= 7 ORDER BY id DESC LIMIT 3000`).all() as { id: number; pieza_id: number | null; texto: string }[]
  for (const f of filas) {
    const r = raicesDe(f.texto)
    if (r.size < CHOQUE_RAICES) continue
    const i = s.q.push({ id: f.id, pieza: f.pieza_id, texto: f.texto, n: r.size }) - 1
    for (const x of r) { const v = s.indice.get(x) ?? []; v.push(i); s.indice.set(x, v) }
  }
  sellados.set(db, s)
  return s
}
export function olvidarSellados(db: Db) { sellados.delete(db) }

/** Los quántomos sellados de los que la pieza habla (sin modelo). Anota los que falten revisar; true si alguno espera. */
export function anotarChoques(db: Db, corpusId: number, ahora = Date.now()): boolean {
  if (!enLaNube()) return false
  asegurarCompuerta(db)
  const p = db.prepare('SELECT titulo, substr(contenido, 1, 3000) AS contenido FROM corpus WHERE id = ?').get(corpusId) as { titulo: string; contenido: string } | undefined
  if (!p) return false
  const s = selladosDe(db, ahora)
  if (!s.q.length) return false
  const n = new Map<number, number>()
  for (const x of raices(terminos(p))) for (const i of s.indice.get(x) ?? []) n.set(i, (n.get(i) ?? 0) + 1)
  const cand = [...n].map(([i, k]) => ({ q: s.q[i], k, cubre: k / s.q[i].n }))
    .filter((c) => c.k >= CHOQUE_RAICES && c.cubre >= CHOQUE_COBERTURA && c.q.pieza !== corpusId)
    .sort((a, b) => b.cubre - a.cubre).slice(0, 3)
  const ins = db.prepare(`INSERT OR IGNORE INTO compuerta_choques (corpus_id, quantomo_id, coincide, en) VALUES (?, ?, ?, ?)`)
  for (const c of cand) ins.run(corpusId, c.q.id, Math.round(c.cubre * 100) / 100, ahora)
  return !!db.prepare(`SELECT 1 FROM compuerta_choques WHERE corpus_id = ? AND estado = 'pendiente'`).get(corpusId)
}

const SISTEMA_CHOQUE = `Te paso una pieza NUEVA y afirmaciones que la persona ya selló como suyas (las pesó alto). Para cada afirmación decí si la pieza la contradice, la refuerza o ninguna de las dos. Contradice = la pieza sostiene algo que no puede ser cierto a la vez que la afirmación, o recomienda lo contrario. Hablar del mismo tema no es contradecir. Ante la duda, "otra".
Forma: {"relaciones": [{"id": number, "relacion": "contradice"|"refuerza"|"otra", "por_que": string}]}`

/**
 * En la nube, antes del reparto de la mañana: el modelo mira si lo retenido contradice lo sellado. Lo que sí va a su
 * cola (vuelve) con lo sellado enfrente; lo que no, queda libre para el reparto. Lo que lleva días sin poder revisarse
 * se suelta (no se retiene para siempre). Devuelve los choques encontrados.
 */
export async function revisarChoques(db: Db, ahora = Date.now(), max = 30) {
  asegurarCompuerta(db)
  // Lo que no se pudo mirar en tres días, o lo que el modelo dijo que no choca, se vuelve a decidir como cualquier otra.
  const soltar = (id: number) => { if (!db.prepare(`SELECT 1 FROM compuerta_choques WHERE corpus_id = ? AND estado IN ('pendiente', 'contradice')`).get(id)) aplicarAEspera(db, id, decidir(db, id, ahora), ahora) }
  const vencidas = (db.prepare(`SELECT DISTINCT corpus_id AS id FROM compuerta_choques WHERE estado = 'pendiente' AND en < ?`).all(ahora - VENCE_CHOQUE) as { id: number }[]).map((r) => r.id)
  db.prepare(`UPDATE compuerta_choques SET estado = 'vencido', revisado_en = ? WHERE estado = 'pendiente' AND en < ?`).run(ahora, ahora - VENCE_CHOQUE)
  for (const id of vencidas) soltar(id)
  const piezas = (db.prepare(`SELECT DISTINCT corpus_id AS id FROM compuerta_choques WHERE estado = 'pendiente' ORDER BY en LIMIT ?`).all(max) as { id: number }[]).map((r) => r.id)
  const { pedirJson } = await import('./modelo.ts')
  const hallados: { corpusId: number; titulo: string; quantomo: number; texto: string; porQue: string | null }[] = []
  for (const id of piezas) {
    const p = db.prepare('SELECT titulo, substr(contenido, 1, 2500) AS contenido FROM corpus WHERE id = ?').get(id) as { titulo: string; contenido: string } | undefined
    const qs = db.prepare(`SELECT k.quantomo_id AS id, q.texto, q.pieza_id FROM compuerta_choques k JOIN quantomos q ON q.id = k.quantomo_id WHERE k.corpus_id = ? AND k.estado = 'pendiente'`).all(id) as { id: number; texto: string; pieza_id: number | null }[]
    if (!p || !qs.length) { db.prepare(`UPDATE compuerta_choques SET estado = 'no', revisado_en = ? WHERE corpus_id = ? AND estado = 'pendiente'`).run(ahora, id); if (p) soltar(id); continue }
    let rel: { id?: unknown; relacion?: unknown; por_que?: unknown }[] = []
    try {
      const { datos } = await pedirJson<{ relaciones?: typeof rel }>({ db, clase: 'clasificador', agenteId: 'compuerta' }, SISTEMA_CHOQUE,
        `NUEVA: ${p.titulo}\n${p.contenido}\n\nYA SELLÓ:\n${qs.map((q) => `- [${q.id}] ${q.texto}`).join('\n')}`, { temperatura: 0, maxTokens: 600 })
      rel = Array.isArray(datos?.relaciones) ? datos.relaciones : []
    } catch { continue } // sin modelo hoy: se reintenta mañana (y vence a los tres días)
    let choque: (typeof hallados)[number] | null = null
    for (const q of qs) {
      const x = rel.find((y) => Number(y?.id) === q.id)
      const contradice = x?.relacion === 'contradice'
      const porQue = String(x?.por_que ?? '').trim().slice(0, 400) || null
      db.prepare(`UPDATE compuerta_choques SET estado = ?, por_que = ?, revisado_en = ? WHERE corpus_id = ? AND quantomo_id = ?`).run(contradice ? 'contradice' : 'no', porQue, ahora, id, q.id)
      if (contradice && !choque) choque = { corpusId: id, titulo: p.titulo, quantomo: q.id, texto: q.texto, porQue }
    }
    if (!choque) { soltar(id); continue }
    hallados.push(choque)
    const ya = db.prepare('SELECT decidida_por, valor, version FROM compuerta WHERE corpus_id = ?').get(id) as { decidida_por: string; valor: number | null; version: number | null } | undefined
    if (ya?.decidida_por === 'operador') continue // él ya decidió: se le avisa igual, no se le pisa
    const enfrente = qs.find((q) => q.id === choque!.quantomo)?.pieza_id ?? null
    db.prepare(`INSERT INTO compuerta (corpus_id, salida, valor, porque, disputa, enfrente, version, decidida_por, en) VALUES (?, 'vuelve', ?, ?, 'choque', ?, ?, 'matriz', ?)
      ON CONFLICT(corpus_id) DO UPDATE SET salida = 'vuelve', porque = excluded.porque, disputa = 'choque', enfrente = excluded.enfrente, en = excluded.en`)
      .run(id, ya?.valor ?? null, JSON.stringify({ porque: [`contradice algo que sellaste: «${corto(choque.texto, 120)}»`], posiciones: [], choque: { quantomo: choque.quantomo, texto: choque.texto, porQue: choque.porQue } }), enfrente, ya?.version ?? null, ahora)
  }
  return hallados
}

export function textoChoques(hs: Awaited<ReturnType<typeof revisarChoques>>) {
  if (!hs.length) return null
  return `⚔ **${hs.length === 1 ? 'Una pieza nueva choca' : `${hs.length} piezas nuevas chocan`} con algo que sellaste**\n\n${hs.slice(0, 5).map((h) => `• «${corto(h.titulo, 70)}» [#${h.corpusId}] contra «${corto(h.texto, 90)}»${h.porQue ? `: ${h.porQue}` : ''}`).join('\n')}\n\nNo se destilan hasta que decidas: La máquina → Gasto → Compuerta.`
}
