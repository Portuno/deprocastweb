/**
 * El edificio de la Academia: el corpus Gnosis (12 casas, 72 dominios y sus ramas, 6 niveles, quántomos con fuente,
 * preguntas, biblioteca, debates) vive adentro de Deprocast con su propia página (web/academia/) y su propio estado.
 *
 * - El corpus y las propuestas son una carga (data/academia/), nunca código: se suben desde la página (el zip que
 *   exporta la Academia) o por la CLI. El perfil y la curaduría quedan en academia_docs, por la misma ruta que usaba
 *   la página en su base de antes (data/users/yo/perfil, curaduria/dist-robot…).
 * - Lo que pasa afuera entra como gnosis-evento (contrato 0.1): una misión cerrada, un Directo, una práctica, una obra
 *   terminada en la Librería o una pieza nueva del corpus se reconocen por su tema (clasificador por palabras, sin
 *   modelo) y la Academia los convierte en ritual, lecturas, evidencia o fuentes para revisar.
 * - Lo que pasa adentro sale: un examen aprobado o un nivel nuevo queda en la memoria de Mastropiero y en la crónica
 *   del día, una lectura terminada pasa a la Librería y las notas por tema van al corpus como voz propia.
 * - Los proyectos trabados piden estudio: las misiones que quedaron a medias se cruzan con los temas de la Academia y
 *   salen como recomendación (en la Academia, en el chat de Mastropiero y en su prompt).
 * Nada de lo que propone una máquina entra validado: las fuentes y la evidencia de nivel esperan su ok.
 */
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'
import { fechaLocal, json, resolverRuta, type Db } from '../db.ts'

// ─── dónde vive ─────────────────────────────────────────────────────────

let dirForzado: string | null = null
export function _probarDirAcademia(d: string | null) {
  dirForzado = d
  cacheCorpus = null
}
export const dirAcademia = () => dirForzado ?? (process.env.MASTRO_ACADEMIA?.trim() || path.join(path.dirname(resolverRuta()), 'academia'))
export const archivoCorpus = () => path.join(dirAcademia(), 'corpus.json')
export const archivoPropuestas = () => path.join(dirAcademia(), 'propuestas.json')

/** El uid con el que la página guarda lo suyo (una sola persona por base). */
export const UID = 'yo'
export const RUTA_PERFIL = `data/users/${UID}/perfil`
/** Aprueba con 8 de 12 (lo que eligió en la Academia; el 9 quedó por confirmar). */
export const APRUEBA = 8

// ─── servirlo sin trabar el servidor ────────────────────────────────────

type Servible = { mtime: number; etag: string; crudo: Buffer; br?: Buffer; gz?: Buffer }
const servibles = new Map<string, Servible>()
/**
 * El corpus pesa ~5 MB: comprimirlo de un saque (brotli 9, sincrónico) frena todo el servidor varios segundos. Se
 * comprime de fondo la primera vez que se pide (o al subirlo) y, mientras, viaja como está.
 */
export function servible(archivo: string): Servible | null {
  let st: fs.Stats
  try { st = fs.statSync(archivo) } catch { return null }
  const ya = servibles.get(archivo)
  if (ya && ya.mtime === st.mtimeMs) return ya
  const crudo = fs.readFileSync(archivo)
  const x: Servible = { mtime: st.mtimeMs, etag: `"${crypto.createHash('sha1').update(crudo).digest('hex').slice(0, 16)}"`, crudo }
  servibles.set(archivo, x)
  zlib.brotliCompress(crudo, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 7, [zlib.constants.BROTLI_PARAM_SIZE_HINT]: crudo.length } }, (e, b) => { if (!e) x.br = b })
  zlib.gzip(crudo, { level: 6 }, (e, g) => { if (!e) x.gz = g })
  return x
}

// ─── el corpus Gnosis en memoria ────────────────────────────────────────

type Tema = { id: string; texto: string }
type NivelG = { nivel: number; examen?: string; temas: Tema[]; fuentes?: string[] }
type Quantomo = { id: string; tema: string; nivel: number; texto: string; fuentes: string[]; estado?: string }
export type DominioG = {
  id: string; nombre: string; casa: string; tipo?: string; padre?: string; nombres_academia?: string[]
  panorama?: { que?: string; sirve?: string; ideas?: string[] }; niveles: NivelG[]
  profundidad?: { quantomos?: Quantomo[]; preguntas?: unknown[]; microtareas?: { nivel: number; min12?: string; min25?: string; min50?: string }[] }
}
type Obra = { tipo: string; titulo: string; autor?: string; url?: string; nivel?: number; porque?: string }
export type CorpusG = { formato: string; version: string; casas: { id: string; nombre: string; dominios: string[] }[]; dominios: DominioG[]; escala: { nivel: number; nombre: string }[]; biblioteca?: Record<string, { obras?: Obra[] }> }

type Indice = { docs: { dominio: string; nivel: number; tema: string | null; tf: Map<string, number>; largo: number }[]; porRaiz: Map<string, { doc: number; f: number }[]>; df: Map<string, number>; medio: number; nombres: Map<string, Set<string>> }
let cacheCorpus: { mtime: number; c: CorpusG; idx: Indice } | null = null

/** El corpus cargado (o null si todavía no se subió). Se relee solo si el archivo cambió. */
export function corpusGnosis(): { c: CorpusG; idx: Indice } | null {
  const a = archivoCorpus()
  let st: fs.Stats
  try { st = fs.statSync(a) } catch { return null }
  if (cacheCorpus && cacheCorpus.mtime === st.mtimeMs) return cacheCorpus
  const c = JSON.parse(fs.readFileSync(a, 'utf8')) as CorpusG
  cacheCorpus = { mtime: st.mtimeMs, c, idx: indexar(c) }
  return cacheCorpus
}

// ─── el clasificador (BM25 sobre los temas, sin modelo) ─────────────────

const VACIAS = new Set(('para como pero porque cuando donde desde hasta sobre entre sino aunque tambien todo toda todos todas este esta estos estas ese esa esos esas aquel cada otro otra otros otras mismo misma mucho mucha muchos muchas poco poca algo nada sean sera seria tiene tienen tener hace hacer hacen puede pueden debe deben esta estan estar fueron ser hay muy mas menos solo sola cosa cosas forma parte veces tipo tipos caso casos ejemplo ejemplos usar usa uso hoy ayer dias semana manana tarde noche bien mal nuevo nueva primer primera segundo segunda tres cuatro cinco seis dentro fuera antes despues durante mientras luego entonces ademas with from that this have what which their there about would could should into your more than they them been were also only some other when where then just like over such very most these those will does dont each make made http https www com html')
  .split(' '))
/** Las raíces (cinco letras) de un texto: «robótica» y «robots» caen juntas; las palabras vacías no cuentan. */
export function raices(texto: string): string[] {
  return String(texto ?? '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9ñ]+/g, ' ').split(' ')
    .filter((w) => w.length >= 4 && !VACIAS.has(w) && !/^\d+$/.test(w)).map((w) => w.slice(0, 5))
}

function indexar(c: CorpusG): Indice {
  const docs: Indice['docs'] = []
  const nombres = new Map<string, Set<string>>()
  for (const d of c.dominios ?? []) {
    const nom = [d.nombre, ...(d.nombres_academia ?? [])].join(' ')
    nombres.set(d.id, new Set(raices(nom)))
    const base = `${nom} ${nom} ${d.panorama?.que ?? ''} ${(d.panorama?.ideas ?? []).join(' ')}`
    const qs = new Map<string, string[]>()
    for (const q of d.profundidad?.quantomos ?? []) { if (q.estado === 'rechazado') continue; const l = qs.get(q.tema) ?? []; l.push(q.texto); qs.set(q.tema, l) }
    for (const L of d.niveles ?? []) for (const t of L.temas ?? []) {
      const tf = new Map<string, number>()
      const ws = raices(`${t.texto} ${t.texto} ${t.texto} ${(qs.get(t.id) ?? []).join(' ')} ${base}`)
      for (const w of ws) tf.set(w, (tf.get(w) ?? 0) + 1)
      docs.push({ dominio: d.id, nivel: L.nivel, tema: t.id, tf, largo: ws.length })
    }
  }
  const df = new Map<string, number>()
  for (const x of docs) for (const w of x.tf.keys()) df.set(w, (df.get(w) ?? 0) + 1)
  // Fragua #388: en qué temas está cada raíz. Clasificar miraba cada palabra contra los ~2.200 temas, por cada texto.
  const porRaiz: Indice['porRaiz'] = new Map()
  for (const [i, x] of docs.entries()) for (const [w, f] of x.tf) { const xs = porRaiz.get(w); if (xs) xs.push({ doc: i, f }); else porRaiz.set(w, [{ doc: i, f }]) }
  return { docs, porRaiz, df, medio: docs.reduce((s, x) => s + x.largo, 0) / Math.max(1, docs.length), nombres }
}

export type Coincidencia = { dominio: string; nombre: string; nivel: number; tema: string | null; temaTexto: string | null; puntaje: number; palabras: number }

/**
 * A qué dominios (y temas) de la Academia se refiere un texto. Pide al menos dos raíces en común con el tema (o que
 * nombre el dominio) y un puntaje mínimo: lo dudoso no se clasifica. De mayor a menor, un tema por dominio.
 */
export function clasificar(texto: string, o: { min?: number; max?: number; nivelCerca?: (dominio: string) => number | null } = {}): Coincidencia[] {
  const g = corpusGnosis()
  if (!g) return []
  const { idx, c } = g
  const q = [...new Set(raices(texto))]
  if (!q.length) return []
  const N = idx.docs.length
  const mejor = new Map<string, Coincidencia>()
  const puntos = new Float64Array(N)
  const comunes = new Uint16Array(N)
  for (const w of q) {
    const df = idx.df.get(w) ?? 0
    const idf = Math.log(1 + (N - df + 0.5) / (df + 0.5))
    for (const { doc, f } of idx.porRaiz.get(w) ?? []) {
      comunes[doc]++
      puntos[doc] += idf * (f * 2.2) / (f + 1.2 * (0.25 + 0.75 * idx.docs[doc].largo / idx.medio))
    }
  }
  // Lo que depende del dominio (si el texto lo nombra, en qué nivel está él) se averigua una vez por dominio.
  const nombrados = new Map<string, boolean>()
  const niveles = new Map<string, number | null>()
  for (let i = 0; i < N; i++) {
    const n = comunes[i]
    if (!n) continue
    const d = idx.docs[i]
    let s = puntos[i]
    let nombra = nombrados.get(d.dominio)
    if (nombra === undefined) nombrados.set(d.dominio, nombra = q.some((w) => idx.nombres.get(d.dominio)?.has(w)))
    if (n < 2 && !nombra) continue
    // Cerca del nivel en que está (si se sabe): el tema de su nivel gana a uno igual de parecido tres niveles arriba.
    let cerca = niveles.get(d.dominio)
    if (cerca === undefined) niveles.set(d.dominio, cerca = o.nivelCerca?.(d.dominio) ?? null)
    if (cerca != null) s *= 1 - Math.min(0.3, Math.abs(d.nivel - cerca) * 0.08)
    const ya = mejor.get(d.dominio)
    if (!ya || s > ya.puntaje) mejor.set(d.dominio, { dominio: d.dominio, nombre: '', nivel: d.nivel, tema: d.tema, temaTexto: null, puntaje: s, palabras: n })
  }
  // Los umbrales están medidos sobre el corpus entero (~2.200 temas); uno más chico da puntajes más bajos (menos IDF).
  const min = (o.min ?? 9) * Math.max(0.3, Math.min(1, Math.log(1 + N) / Math.log(2200)))
  const xs = [...mejor.values()].filter((x) => x.puntaje >= min).sort((a, b) => b.puntaje - a.puntaje).slice(0, o.max ?? 3)
  // Lo que queda muy por debajo del primero es ruido.
  const top = xs[0]?.puntaje ?? 0
  return xs.filter((x) => x.puntaje >= top * 0.55).map((x) => {
    const d = c.dominios.find((y) => y.id === x.dominio)!
    const t = d.niveles.flatMap((L) => L.temas).find((y) => y.id === x.tema)
    return { ...x, nombre: d.nombre, temaTexto: t?.texto ?? null, puntaje: Math.round(x.puntaje * 10) / 10 }
  })
}

// ─── los documentos (lo que la página guardaba en su base) ──────────────

const rutaValida = (r: string) => /^[\w.-]+(\/[\w.-]+)*$/.test(r) && r.length < 200 && !r.split('/').some((x) => x === '.' || x === '..')
export function leerDoc<T = any>(db: Db, ruta: string): T | null {
  const r = db.prepare('SELECT datos FROM academia_docs WHERE ruta = ?').get(ruta) as { datos: string } | undefined
  return r ? json<T>(r.datos, null as any) : null
}
/** Los documentos de una colección (sus hijos directos). */
export function leerColeccion(db: Db, ruta: string): { id: string; datos: unknown }[] {
  if (!rutaValida(ruta)) throw new Error(`Ruta inválida: ${ruta}`)
  const pre = `${ruta}/`
  return (db.prepare(`SELECT ruta, datos FROM academia_docs WHERE ruta > ? AND ruta < ? ORDER BY ruta`).all(pre, `${ruta}0`) as { ruta: string; datos: string }[])
    .filter((r) => !r.ruta.slice(pre.length).includes('/'))
    .map((r) => ({ id: r.ruta.slice(pre.length), datos: json(r.datos, null) }))
}
type PerfilJunto = {
  dominios?: Record<string, { verificado?: number; [k: string]: unknown }>
  practicas?: { f: string; d: string; n: number; ok: number; tot: number }[]
  examenes?: Record<string, { fecha: string; ok: number; tot: number; modo?: string }>
  resp?: Record<string, { n: number; ok: number; [k: string]: unknown }>
  [k: string]: unknown
}
/**
 * La página guarda el perfil entero cada vez: si quedó abierta desde antes de una práctica en el teléfono, lo pisaría.
 * Por eso, al guardar el perfil, se junta con el que había (prácticas, exámenes, niveles verificados y respuestas).
 */
export function juntarPerfiles(guardado: PerfilJunto | null, nuevo: PerfilJunto): PerfilJunto {
  if (!guardado) return nuevo
  // Borrar el perfil (en la página) es a propósito: no se rearma.
  if (!nuevo.practicas?.length && !Object.keys(nuevo.dominios ?? {}).length) return nuevo
  const r: PerfilJunto = { ...nuevo }
  const firma = (x: { f: string; d: string; n: number; ok: number; tot: number }) => `${x.f}|${x.d}|${x.n}|${x.ok}|${x.tot}`
  const ya = new Set((nuevo.practicas ?? []).map(firma))
  const faltan = (guardado.practicas ?? []).filter((x) => !ya.has(firma(x)))
  if (faltan.length) r.practicas = [...faltan, ...(nuevo.practicas ?? [])].sort((a, b) => (a.f < b.f ? -1 : a.f > b.f ? 1 : 0)).slice(-500)
  const ex = { ...(nuevo.examenes ?? {}) }
  for (const [k, e] of Object.entries(guardado.examenes ?? {})) { const n = ex[k]; if (!n || (e.fecha ?? '') > (n.fecha ?? '') || ((e.fecha ?? '') === (n.fecha ?? '') && e.ok > n.ok)) ex[k] = e }
  r.examenes = ex
  const doms = { ...(nuevo.dominios ?? {}) }
  for (const [d, x] of Object.entries(guardado.dominios ?? {})) {
    const n = doms[d] ?? {}
    if ((x.verificado ?? 0) > (n.verificado ?? 0)) doms[d] = { ...n, verificado: x.verificado }
  }
  r.dominios = doms
  const resp = { ...(nuevo.resp ?? {}) }
  for (const [id, x] of Object.entries(guardado.resp ?? {})) if (!resp[id] || (x.n ?? 0) > (resp[id].n ?? 0)) resp[id] = x
  r.resp = resp
  return r
}

/** Guarda un documento. El perfil, además, avisa al resto de Deprocast lo que cambió (exámenes, niveles, lecturas, notas). */
export function escribirDoc(db: Db, ruta: string, datos: unknown, ahora = Date.now()) {
  if (!rutaValida(ruta)) throw new Error(`Ruta inválida: ${ruta}`)
  const antes = ruta === RUTA_PERFIL ? leerDoc(db, ruta) : null
  if (ruta === RUTA_PERFIL && datos && typeof datos === 'object') datos = juntarPerfiles(antes, datos as PerfilJunto)
  db.prepare('INSERT INTO academia_docs (ruta, datos, en) VALUES (?, ?, ?) ON CONFLICT(ruta) DO UPDATE SET datos = excluded.datos, en = excluded.en').run(ruta, JSON.stringify(datos ?? null), ahora)
  if (ruta === RUTA_PERFIL) {
    try { alCambiarPerfil(db, antes ?? {}, (datos ?? {}) as Perfil, ahora) } catch (e) { console.error('  academia → deprocast:', e instanceof Error ? e.message : e) }
  }
  return { ok: true }
}

// ─── cargar el edificio (corpus y lo exportado de la página) ────────────

/** Sube el corpus (y sus propuestas): un zip con corpus.json y propuestas.json, o el corpus.json solo. */
export async function cargarEdificio(buf: Buffer, nombre = ''): Promise<{ dominios: number; quantomos: number; propuestas: number; version: string }> {
  let corpus: Buffer | null = null
  let propuestas: Buffer | null = null
  if (buf.subarray(0, 2).toString('latin1') === 'PK') {
    const { zipDeBuffer } = await import('../takeout/zip.ts')
    const z = zipDeBuffer(buf)
    try {
      for (const e of z.entradas) {
        if (e.dir) continue
        const base = path.basename(e.nombre).toLowerCase()
        if (base === 'corpus.json' || base === 'gnosis.json') corpus = z.leer(e)
        else if (base === 'propuestas.json') propuestas = z.leer(e)
      }
    } finally { z.cerrar() }
  } else if (/propuestas/i.test(nombre)) propuestas = buf
  else corpus = buf
  if (!corpus && !propuestas) throw new Error('El zip no trae corpus.json')
  fs.mkdirSync(dirAcademia(), { recursive: true })
  let c: CorpusG | null = null
  if (corpus) {
    c = JSON.parse(corpus.toString('utf8'))
    if (c?.formato !== 'gnosis' || !Array.isArray(c.dominios)) throw new Error('Eso no es un corpus Gnosis (formato «gnosis»)')
    fs.writeFileSync(archivoCorpus() + '.nuevo', corpus)
    fs.renameSync(archivoCorpus() + '.nuevo', archivoCorpus())
    cacheCorpus = null
    servible(archivoCorpus())
  }
  let np = 0
  if (propuestas) {
    const p = JSON.parse(propuestas.toString('utf8'))
    if (!Array.isArray(p?.propuestas)) throw new Error('propuestas.json sin lista de propuestas')
    np = p.propuestas.length
    fs.writeFileSync(archivoPropuestas(), propuestas)
  }
  c ??= corpusGnosis()?.c ?? null
  return { dominios: c?.dominios.length ?? 0, quantomos: (c?.dominios ?? []).reduce((s, d) => s + (d.profundidad?.quantomos?.length ?? 0), 0), propuestas: np, version: c?.version ?? '' }
}

type Perfil = {
  dominios?: Record<string, { declarado?: number; verificado?: number; interes?: number; temas_hechos?: string[] }>
  repaso?: Record<string, unknown>; examenes?: Record<string, { fecha: string; ok: number; tot: number; modo?: string }>
  lecturas?: Record<string, { e: string; fecha?: string }>; metas?: { id: string; nombre: string; objetivos: string[] }[]
  notas?: Record<string, string>; proyectos?: { dominio: string; nivel: number; titulo?: string }[]; [k: string]: unknown
}

/**
 * Lo que exporta la página («academia-deprocast-export»): el perfil, las tarjetas de repaso por dominio, las opciones
 * reescritas, el banco de preguntas generadas y las decisiones de revisión. Pisa lo que hubiera (es la mudanza).
 */
export function importarDatos(db: Db, x: any, ahora = Date.now()) {
  if (x?.formato !== 'academia-deprocast-export' || !x.perfil) throw new Error('Eso no es una exportación de la Academia (academia-deprocast-export)')
  const { repaso = {}, ...perfil } = x.perfil as Perfil
  const porDominio = <T>(o: Record<string, T>) => {
    const m = new Map<string, Record<string, T>>()
    for (const [k, v] of Object.entries(o ?? {})) { const d = k.split('.')[0]; if (!m.has(d)) m.set(d, {}); m.get(d)![k] = v }
    return m
  }
  let docs = 0
  db.exec('BEGIN')
  try {
    // El perfil va directo (sin avisar a Deprocast: es la mudanza, no algo que hizo ahora).
    db.prepare('INSERT OR REPLACE INTO academia_docs (ruta, datos, en) VALUES (?, ?, ?)').run(RUTA_PERFIL, JSON.stringify(perfil), ahora)
    docs++
    for (const [d, t] of porDominio(repaso)) { escribirDoc(db, `data/users/${UID}/repaso-${d}`, { tarjetas: t }, ahora); docs++ }
    for (const [d, t] of porDominio(x.distractores_mejorados ?? {})) { escribirDoc(db, `curaduria/dist-${d}`, { dist: t }, ahora); docs++ }
    const banco = new Map<string, unknown[]>()
    for (const q of Array.isArray(x.banco_generado) ? x.banco_generado : []) { const d = String(q?.dominio ?? ''); if (!d) continue; if (!banco.has(d)) banco.set(d, []); banco.get(d)!.push(q) }
    for (const [d, qs] of banco) { escribirDoc(db, `curaduria/banco-${d}`, { preguntas: qs }, ahora); docs++ }
    const dec = x.revision?.decisiones ?? {}
    if (Object.keys(dec).length) { escribirDoc(db, 'curaduria/importadas', { decisiones: dec }, ahora); docs++ }
    db.exec('COMMIT')
  } catch (e) { db.exec('ROLLBACK'); throw e }
  return { docs, tarjetas: Object.keys(repaso).length, preguntas: (x.banco_generado ?? []).length, opciones: Object.keys(x.distractores_mejorados ?? {}).length }
}

/** Todo lo de la Academia, para llevárselo: los documentos y los eventos. */
export function exportar(db: Db) {
  const docs = Object.fromEntries((db.prepare('SELECT ruta, datos FROM academia_docs ORDER BY ruta').all() as { ruta: string; datos: string }[]).map((r) => [r.ruta, json(r.datos, null)]))
  return { formato: 'academia-deprocast-docs', version: '1.0', exportado: new Date().toISOString(), corpus: corpusGnosis()?.c.version ?? null, docs, eventos: listarEventos(db, { limite: 100_000 }) }
}

// ─── eventos gnosis-evento ──────────────────────────────────────────────

export const TIPOS_EVENTO = ['sesion', 'obra_terminada', 'proyecto', 'nota', 'pregunta', 'meta', 'fuente', 'examen', 'nivel'] as const
export type Evento = { id: number; clave: string | null; fecha: string; tipo: string; origen: string; dominio: string | null; nivel: number | null; tema: string | null; datos: Record<string, any>; estado: string; en: number }
const deEvento = (r: any): Evento => ({ id: r.id, clave: r.clave, fecha: r.fecha, tipo: r.tipo, origen: r.origen, dominio: r.dominio, nivel: r.nivel, tema: r.tema, datos: json(r.datos, {}) ?? {}, estado: r.estado, en: r.en })

/** Anota un evento (si su clave ya estaba, no lo repite). Devuelve su id o null si ya existía. */
export function anotarEvento(db: Db, e: { clave?: string | null; fecha?: string; tipo: string; origen?: string; dominio?: string | null; nivel?: number | null; tema?: string | null; datos?: unknown; estado?: string }, ahora = Date.now()): number | null {
  if (!(TIPOS_EVENTO as readonly string[]).includes(e.tipo)) throw new Error(`Tipo de evento desconocido: ${e.tipo} (${TIPOS_EVENTO.join(', ')})`)
  const r = db.prepare(`INSERT OR IGNORE INTO academia_eventos (clave, fecha, tipo, origen, dominio, nivel, tema, datos, estado, en) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
    e.clave ?? null, (e.fecha ?? fechaLocal(ahora)).slice(0, 25), e.tipo, e.origen ?? 'deprocast', e.dominio ?? null, e.nivel == null ? null : Math.max(1, Math.min(6, Math.round(Number(e.nivel)))) || null,
    e.tema ?? null, JSON.stringify(e.datos ?? {}), e.estado ?? 'nuevo', ahora)
  return r.changes ? Number(r.lastInsertRowid) : null
}
/** Un gnosis-evento que llega de afuera (una app, el chat, la API), con el formato del contrato. */
export function recibirEvento(db: Db, e: any, ahora = Date.now()) {
  if (e?.formato && e.formato !== 'gnosis-evento') throw new Error('Formato desconocido (se espera gnosis-evento)')
  const id = anotarEvento(db, { clave: e.id ? `app:${e.id}` : null, fecha: e.fecha, tipo: e.tipo, origen: 'app', dominio: e.dominio ?? null, nivel: e.nivel ?? null, tema: e.tema ?? null, datos: e.datos ?? {} }, ahora)
  return { id, repetido: id == null }
}
export function listarEventos(db: Db, f: { estado?: string; origen?: string; desde?: number; limite?: number } = {}): Evento[] {
  const w: string[] = []
  const p: (string | number)[] = []
  if (f.estado) { w.push('estado = ?'); p.push(f.estado) }
  if (f.origen) { w.push('origen = ?'); p.push(f.origen) }
  if (f.desde) { w.push('en >= ?'); p.push(f.desde) }
  return (db.prepare(`SELECT * FROM academia_eventos ${w.length ? `WHERE ${w.join(' AND ')}` : ''} ORDER BY en DESC, id DESC LIMIT ?`).all(...p, f.limite ?? 200) as any[]).map(deEvento)
}
/**
 * Lo que él decide sobre un evento: aplicado (la Academia lo tomó) o descartado. Una fuente aceptada pasa a la
 * biblioteca de su dominio (como propuesta, marcada «de tu Deprocast»), en el nivel que él diga.
 */
export function decidirEvento(db: Db, id: number, d: { estado: 'aplicado' | 'descartado' | 'nuevo'; dominio?: string | null; nivel?: number | null }, ahora = Date.now()): Evento {
  const r = db.prepare('SELECT * FROM academia_eventos WHERE id = ?').get(id)
  if (!r) throw new Error(`No existe el evento ${id}`)
  const e = deEvento(r)
  const dominio = d.dominio ?? e.dominio
  const nivel = d.nivel ?? e.nivel
  db.prepare('UPDATE academia_eventos SET estado = ?, dominio = ?, nivel = ? WHERE id = ?').run(d.estado, dominio, nivel, id)
  if (e.tipo === 'fuente' && d.estado === 'aplicado' && dominio) {
    const ov = leerDoc<{ obras: any[] }>(db, 'curaduria/fuentes-deprocast') ?? { obras: [] }
    ov.obras = ov.obras.filter((o) => o.evento !== id)
    ov.obras.push({ evento: id, dominio, nivel: nivel ?? 1, tipo: e.datos.url ? 'oficial' : 'libro', titulo: e.datos.titulo ?? 'Pieza del corpus', autor: 'tu Deprocast', url: e.datos.url ?? '', porque: `De tu corpus de Deprocast (pieza ${e.datos.pieza ?? '?'}). Propuesta: falta que la valides.`, de_deprocast: true, pieza: e.datos.pieza ?? null })
    escribirDoc(db, 'curaduria/fuentes-deprocast', ov, ahora)
  }
  return deEvento(db.prepare('SELECT * FROM academia_eventos WHERE id = ?').get(id))
}

// ─── Deprocast → Academia: reconocer lo que hizo afuera ─────────────────

const leerCursor = (db: Db, k: string) => Number((db.prepare('SELECT valor FROM ajustes WHERE clave = ?').get(`academia_cursor_${k}`) as { valor: string } | undefined)?.valor ?? 0)
const ponerCursor = (db: Db, k: string, v: number) => db.prepare('INSERT OR REPLACE INTO ajustes (clave, valor) VALUES (?, ?)').run(`academia_cursor_${k}`, String(v))
/** Fuentes del corpus que son de la propia Academia o del diario (no se proponen como fuente de estudio). */
const FUENTES_PROPIAS = new Set(['academia', 'academia-notas', 'vida', 'gnosis', 'bitacora', 'chat', 'mastropiero', 'jornada'])

/** El nivel en curso de cada dominio, según el perfil guardado (para clasificar cerca de donde está). */
export function nivelesEnCurso(db: Db): (d: string) => number | null {
  const p = leerDoc<Perfil>(db, RUTA_PERFIL)
  if (!p) return () => null
  return (d: string) => {
    const x = p.dominios?.[d]
    const proy = Math.max(0, ...(p.proyectos ?? []).filter((y) => y.dominio === d).map((y) => Number(y.nivel) || 0))
    const acr = Math.max(x?.declarado ?? 0, x?.verificado ?? 0, proy)
    return x?.interes || acr ? Math.min(6, acr + 1) : null
  }
}

/**
 * Recorre lo nuevo de Deprocast desde la última vez (con cursor, de a tandas: nunca el corpus entero) y anota lo que
 * reconoce. Barato y sin modelo: corre cuando se abre la Academia y en el latido.
 */
export function absorber(db: Db, ahora = Date.now(), tanda = 400): { sesiones: number; obras: number; fuentes: number; proyectos: number } {
  const n = { sesiones: 0, obras: 0, fuentes: 0, proyectos: 0 }
  if (!corpusGnosis()) return n
  const cerca = nivelesEnCurso(db)
  const uno = (t: string, min = 9) => clasificar(t, { min, max: 1, nivelCerca: cerca })[0] ?? null
  const primera = !db.prepare(`SELECT 1 FROM ajustes WHERE clave = 'academia_cursor_mision'`).get()
  // La primera vez se arranca desde hace 30 días (no desde el principio de los tiempos).
  const piso = primera ? ahora - 30 * 86_400_000 : 0
  if (primera) {
    const ult = (db.prepare('SELECT MAX(id) AS m FROM corpus').get() as { m: number | null }).m ?? 0
    ponerCursor(db, 'pieza', Math.max(0, ult - 200))
  }

  // Misiones cerradas: lo que hizo. Si se reconoce el tema, es una sesión de estudio afuera; una primaria o principal
  // cerrada en un dominio puede ser evidencia de nivel (la propone; él decide).
  const cm = Math.max(leerCursor(db, 'mision'), piso)
  const misiones = db.prepare(`SELECT id, titulo, detalle, nivel, minutos, cerrada_en FROM misiones WHERE personaje = 'jugador' AND estado = 'hecha' AND cerrada_en > ? ORDER BY cerrada_en LIMIT ?`).all(cm, tanda) as { id: number; titulo: string; detalle: string | null; nivel: string; minutos: number | null; cerrada_en: number }[]
  for (const m of misiones) {
    const x = uno(`${m.titulo} ${m.detalle ?? ''}`)
    if (x) {
      if (anotarEvento(db, { clave: `mision:${m.id}`, fecha: fechaLocal(m.cerrada_en), tipo: 'sesion', dominio: x.dominio, nivel: x.nivel, tema: x.tema, datos: { minutos: m.minutos ?? null, que: m.titulo, de: 'mision', puntaje: x.puntaje } }, ahora)) n.sesiones++
      if ((m.nivel === 'primaria' || m.nivel === 'principal') && anotarEvento(db, { clave: `proyecto:${m.id}`, fecha: fechaLocal(m.cerrada_en), tipo: 'proyecto', dominio: x.dominio, nivel: x.nivel, tema: x.tema, datos: { titulo: m.titulo, estado: 'hecho', de: 'mision' } }, ahora)) n.proyectos++
    }
  }
  if (misiones.length) ponerCursor(db, 'mision', misiones.at(-1)!.cerrada_en)

  // El Directo: lo que trabajó con la pantalla prendida.
  const cd = Math.max(leerCursor(db, 'directo'), piso)
  const directos = db.prepare(`SELECT id, inicio, fin, informe FROM directo_sesiones WHERE fin IS NOT NULL AND fin > ? AND informe IS NOT NULL ORDER BY fin LIMIT ?`).all(cd, tanda) as { id: number; inicio: number; fin: number; informe: string }[]
  for (const s of directos) {
    const x = uno(s.informe.slice(0, 2500), 11)
    if (x && anotarEvento(db, { clave: `directo:${s.id}`, fecha: fechaLocal(s.inicio), tipo: 'sesion', dominio: x.dominio, nivel: x.nivel, tema: x.tema, datos: { minutos: Math.round((s.fin - s.inicio) / 60_000), que: s.informe.split('\n').find((l) => l.trim())?.slice(0, 160) ?? 'Directo', de: 'directo', puntaje: x.puntaje } }, ahora)) n.sesiones++
  }
  if (directos.length) ponerCursor(db, 'directo', directos.at(-1)!.fin)

  // Lo que practicó con el tutor de siempre o anotó a mano.
  const cp = Math.max(leerCursor(db, 'practica'), piso)
  const practicas = db.prepare(`SELECT p.id, p.fecha, p.minutos, p.que, a.tema, p.creado_en FROM practicas p JOIN aprendizajes a ON a.id = p.aprendizaje_id WHERE p.creado_en > ? ORDER BY p.creado_en LIMIT ?`).all(cp, tanda) as { id: number; fecha: string; minutos: number | null; que: string | null; tema: string; creado_en: number }[]
  for (const p of practicas) {
    const x = uno(`${p.tema} ${p.tema} ${p.que ?? ''}`, 6)
    if (x && anotarEvento(db, { clave: `practica:${p.id}`, fecha: p.fecha, tipo: 'sesion', dominio: x.dominio, nivel: x.nivel, tema: x.tema, datos: { minutos: p.minutos, que: p.que || p.tema, de: 'practica', puntaje: x.puntaje } }, ahora)) n.sesiones++
  }
  if (practicas.length) ponerCursor(db, 'practica', practicas.at(-1)!.creado_en)

  // Lo que terminó en la Librería: si está en la biblioteca de algún dominio, la Academia la marca como hecha.
  const co = Math.max(leerCursor(db, 'obra'), piso)
  const obras = db.prepare(`SELECT id, titulo, autor, url, editada_en FROM obras WHERE estado = 'terminado' AND editada_en > ? ORDER BY editada_en LIMIT ?`).all(co, tanda) as { id: number; titulo: string; autor: string | null; url: string | null; editada_en: number }[]
  for (const o of obras) {
    const enBib = obraEnBiblioteca(o.titulo, o.url)
    const x = enBib ? null : uno(`${o.titulo} ${o.autor ?? ''}`, 12)
    const dominio = enBib?.dominio ?? x?.dominio ?? null
    if (dominio && anotarEvento(db, { clave: `obra:${o.id}`, fecha: fechaLocal(o.editada_en), tipo: 'obra_terminada', dominio, nivel: enBib?.nivel ?? x?.nivel ?? null, datos: { obra: o.url || o.titulo, titulo: o.titulo, autor: o.autor, url: o.url, enBiblioteca: !!enBib } }, ahora)) n.obras++
  }
  if (obras.length) ponerCursor(db, 'obra', obras.at(-1)!.editada_en)

  // Las piezas nuevas del corpus: si una es material de un dominio, se propone como fuente (espera su ok).
  const cz = leerCursor(db, 'pieza')
  const piezas = db.prepare(`SELECT id, fuente, titulo, substr(contenido, 1, 2000) AS c, url, etiquetas FROM corpus WHERE id > ? ORDER BY id LIMIT ?`).all(cz, tanda) as { id: number; fuente: string; titulo: string; c: string; url: string | null; etiquetas: string | null }[]
  for (const p of piezas) {
    if (FUENTES_PROPIAS.has(p.fuente) || p.c.length < 200) continue
    const x = uno(`${p.titulo} ${p.titulo} ${p.c}`, 14)
    if (x && x.palabras >= 4 && anotarEvento(db, { clave: `pieza:${p.id}`, tipo: 'fuente', dominio: x.dominio, nivel: x.nivel, tema: x.tema, datos: { pieza: p.id, titulo: p.titulo, url: p.url, fuente: p.fuente, puntaje: x.puntaje, extracto: p.c.slice(0, 280) } }, ahora)) n.fuentes++
  }
  if (piezas.length) ponerCursor(db, 'pieza', piezas.at(-1)!.id)
  return n
}

const normTitulo = (s: string) => String(s ?? '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, ' ').trim()
/** Si una obra (por título o URL) está en la biblioteca de algún dominio. */
export function obraEnBiblioteca(titulo: string, url?: string | null): { dominio: string; nivel: number | null; obra: Obra } | null {
  const g = corpusGnosis()
  if (!g) return null
  const t = normTitulo(titulo)
  for (const [dominio, b] of Object.entries(g.c.biblioteca ?? {})) {
    for (const o of b.obras ?? []) {
      if ((url && o.url && o.url === url) || (t.length >= 6 && normTitulo(o.titulo) === t)) return { dominio, nivel: o.nivel ?? null, obra: o }
    }
  }
  return null
}

// ─── Academia → Deprocast: lo que hizo adentro sale ─────────────────────

/** Mismo hash que la página usa para la clave de cada obra (dominio:hash de título + autor). */
export const hash32 = (s: string) => { let h = 2166136261; for (const ch of String(s)) { h ^= ch.charCodeAt(0); h = Math.imul(h, 16777619) } return h >>> 0 }
/** ¿Esta obra llegó como terminada desde la Librería de Deprocast? */
function vinoDeDeprocast(db: Db, titulo: string, url?: string | null): boolean {
  const t = normTitulo(titulo)
  const filas = db.prepare("SELECT datos FROM academia_eventos WHERE tipo = 'obra_terminada' AND origen = 'deprocast'").all() as { datos: string }[]
  return filas.some((f) => { try { const d = JSON.parse(f.datos); return (!!url && d.url === url) || (t.length >= 6 && normTitulo(d.titulo) === t) } catch { return false } })
}

const obraDeClave = (k: string): { dominio: string; obra: Obra } | null => {
  const [dominio, h] = k.split(':')
  const o = corpusGnosis()?.c.biblioteca?.[dominio]?.obras?.find((x) => hash32(x.titulo + x.autor).toString(36) === h)
  return o ? { dominio, obra: o } : null
}
const nombreDominio = (id: string) => corpusGnosis()?.c.dominios.find((d) => d.id === id)?.nombre ?? id

let alAvisar = async (db: Db, texto: string, ahora: number) => {
  const { recordar } = await import('../memoria.ts')
  recordar(db, { texto, tipo: 'hecho', creadaPor: 'academia', revisada: true, fecha: fechaLocal(ahora) }, ahora)
}
export function _probarAvisoAcademia(f: typeof alAvisar) {
  alAvisar = f
}

function alCambiarPerfil(db: Db, antes: Perfil, ahora_: Perfil, ahora: number) {
  // Exámenes: cada práctica de 12 nueva o mejor. Aprobada (8 o más), Mastropiero se entera.
  for (const [k, e] of Object.entries(ahora_.examenes ?? {})) {
    const a = antes.examenes?.[k]
    if (a && a.fecha === e.fecha && a.ok === e.ok) continue
    const [dominio, nv] = k.split('.')
    const aprobo = e.ok >= APRUEBA
    if (anotarEvento(db, { clave: `examen:${k}:${e.fecha}:${e.ok}`, fecha: e.fecha, tipo: 'examen', origen: 'academia', dominio, nivel: Number(nv), estado: 'aplicado', datos: { ok: e.ok, tot: e.tot, aprobo, modo: e.modo ?? null } }, ahora) && aprobo)
      void alAvisar(db, `En la Academia aprobó la práctica de ${nombreDominio(dominio)}, nivel ${nv} (${e.ok}/${e.tot}).`, ahora).catch(() => {})
  }
  // Niveles que él da por aprobados (declarado) o que verificó.
  for (const [d, x] of Object.entries(ahora_.dominios ?? {})) {
    const a = antes.dominios?.[d] ?? {}
    const nuevo = Math.max(x.declarado ?? 0, x.verificado ?? 0)
    if (nuevo > Math.max(a.declarado ?? 0, a.verificado ?? 0) && nuevo > 0) {
      if (anotarEvento(db, { clave: `nivel:${d}:${nuevo}`, tipo: 'nivel', origen: 'academia', dominio: d, nivel: nuevo, estado: 'aplicado', datos: { verificado: x.verificado ?? 0, declarado: x.declarado ?? 0 } }, ahora))
        void alAvisar(db, `En la Academia ya está en el nivel ${nuevo} de ${nombreDominio(d)}.`, ahora).catch(() => {})
    }
  }
  // Lecturas terminadas: a la Librería (si es un libro o un paper) y como evento.
  for (const [k, l] of Object.entries(ahora_.lecturas ?? {})) {
    if (l?.e !== 'hecho' || antes.lecturas?.[k]?.e === 'hecho') continue
    const ob = obraDeClave(k)
    if (!ob) continue
    // Si la terminó en Deprocast (la Librería ya la tiene), no hay vuelta que dar: sería un eco.
    if (vinoDeDeprocast(db, ob.obra.titulo, ob.obra.url)) continue
    anotarEvento(db, { clave: `lectura:${k}`, fecha: l.fecha, tipo: 'obra_terminada', origen: 'academia', dominio: ob.dominio, nivel: ob.obra.nivel ?? null, estado: 'aplicado', datos: { obra: k, titulo: ob.obra.titulo, autor: ob.obra.autor ?? null, url: ob.obra.url ?? null } }, ahora)
    if (ob.obra.tipo === 'libro' || ob.obra.tipo === 'paper') {
      void import('../libreria.ts').then(({ agregarObra, editarObra }) => {
        const { obra } = agregarObra(db, { tipo: ob.obra.tipo, titulo: ob.obra.titulo, autor: ob.obra.autor || null, url: ob.obra.url || null, estado: 'terminado', etiquetas: ['academia', ob.dominio], origen: 'operador' }, ahora)
        // Para que la Librería no lo devuelva como «terminado afuera» (la vuelta ya está hecha).
        anotarEvento(db, { clave: `obra:${obra.id}`, tipo: 'obra_terminada', origen: 'academia', dominio: ob.dominio, estado: 'aplicado', datos: { titulo: obra.titulo } }, ahora)
        if (obra.estado !== 'terminado') editarObra(db, obra.id, { estado: 'terminado' }, ahora)
      }).catch((e) => console.error('  academia → librería:', e instanceof Error ? e.message : e))
    }
  }
  // Metas: una meta nueva o cambiada.
  const firma = (m: Perfil['metas']) => JSON.stringify((m ?? []).map((x) => [x.id, x.objetivos]))
  if (firma(ahora_.metas) !== firma(antes.metas) && antes.metas) anotarEvento(db, { clave: `meta:${hash32(firma(ahora_.metas))}`, tipo: 'meta', origen: 'academia', estado: 'aplicado', datos: { metas: ahora_.metas ?? [] } }, ahora)
  // Las notas por tema son su voz: van al corpus (nivel propia) y se reescriben si las cambia.
  const notas = Object.entries(ahora_.notas ?? {}).filter(([t, v]) => v && v !== antes.notas?.[t])
  if (notas.length) void guardarNotas(db, notas, ahora).catch((e) => console.error('  academia → corpus:', e instanceof Error ? e.message : e))
}

async function guardarNotas(db: Db, notas: [string, string][], ahora: number) {
  const { asegurarFuente, insertar } = await import('../corpus.ts')
  asegurarFuente(db, { id: 'academia-notas', nombre: 'Academia (mis notas)', nivel: 'propia', descripcion: 'Lo que escribe por tema en la Academia: su voz sobre lo que estudia.' }, ahora)
  for (const [tema, texto] of notas) {
    const [dom, nv] = tema.split('.')
    const titulo = `Nota · ${nombreDominio(dom)} ${nv ? `nivel ${nv}` : ''} · ${temaTexto(tema) ?? tema}`.trim()
    const origen = `academia-nota:${tema}`
    const ya = db.prepare('SELECT id FROM corpus WHERE origen_id = ?').get(origen) as { id: number } | undefined
    if (ya) db.prepare('UPDATE corpus SET contenido = ?, titulo = ? WHERE id = ?').run(texto, titulo, ya.id)
    else insertar(db, { fuente: 'academia-notas', nivel: 'propia', titulo, contenido: texto, estado: 'disponible', fecha: fechaLocal(ahora), etiquetas: ['academia', dom], origenId: origen }, ahora)
  }
}
const temaTexto = (id: string) => corpusGnosis()?.c.dominios.find((d) => d.id === id.split('.')[0])?.niveles.flatMap((L) => L.temas).find((t) => t.id === id)?.texto ?? null

// ─── proyectos que piden estudio ────────────────────────────────────────

export type Recomendacion = {
  proyecto: { id: number; nombre: string }; trabado: boolean; porque: string[]
  dominio: string; nombre: string; nivel: number; tema: string | null; temaTexto: string | null; puntaje: number
  obra: { titulo: string; url: string | null; tipo: string } | null; microtarea: string | null
}

/**
 * Para cada proyecto con movimiento, qué estudiar. Si está trabado (misiones a medias o que no salieron en las últimas
 * tres semanas, o activas hace más de diez días) se cruzan esas misiones con los temas; si no, el proyecto en sí.
 */
export function recomendaciones(db: Db, ahora = Date.now(), max = 8): Recomendacion[] {
  const g = corpusGnosis()
  if (!g) return []
  const cerca = nivelesEnCurso(db)
  const desde = ahora - 21 * 86_400_000
  const proyectos = db.prepare(`SELECT e.id, e.nombre, e.notas FROM entidades e WHERE e.tipo = 'proyecto'
    AND EXISTS (SELECT 1 FROM misiones m WHERE m.entidad_id = e.id AND (m.estado IN ('activa', 'sugerida') OR COALESCE(m.cerrada_en, 0) > ?)) LIMIT 60`).all(desde) as { id: number; nombre: string; notas: string | null }[]
  const out: Recomendacion[] = []
  for (const p of proyectos) {
    const ms = db.prepare(`SELECT titulo, detalle, feedback, estado, nivel, COALESCE(cerrada_en, 0) AS cerrada, creada_en FROM misiones WHERE entidad_id = ? AND (estado IN ('activa', 'sugerida', 'parcial', 'no') ) ORDER BY id DESC LIMIT 40`).all(p.id) as { titulo: string; detalle: string | null; feedback: string | null; estado: string; nivel: string; cerrada: number; creada_en: number }[]
    const trabas = ms.filter((m) => ((m.estado === 'parcial' || m.estado === 'no') && m.cerrada > desde) || (m.estado === 'activa' && m.creada_en < ahora - 10 * 86_400_000))
    const trabado = trabas.length > 0
    const texto = trabado ? trabas.map((m) => `${m.titulo} ${m.detalle ?? ''} ${m.feedback ?? ''}`).join(' ') : `${p.nombre} ${p.notas ?? ''} ${ms.slice(0, 8).map((m) => m.titulo).join(' ')}`
    const xs = clasificar(texto, { min: trabado ? 8 : 11, max: trabado ? 2 : 1, nivelCerca: cerca })
    for (const x of xs) {
      // El tema que lo traba, si está a un nivel de donde va; si está lejos, su nivel en curso (y la página elige el tema).
      const c = cerca(x.dominio)
      const lejos = c != null && Math.abs(x.nivel - c) > 1
      const nv = lejos ? c! : x.nivel
      if (lejos) Object.assign(x, { tema: null, temaTexto: null })
      const d = g.c.dominios.find((y) => y.id === x.dominio)!
      const obras = (g.c.biblioteca?.[x.dominio]?.obras ?? []).filter((o) => o.nivel && Math.abs(o.nivel - nv) <= 1)
      const micro = d.profundidad?.microtareas?.find((m) => m.nivel === nv)
      out.push({
        proyecto: { id: p.id, nombre: p.nombre }, trabado, porque: trabas.slice(0, 3).map((m) => `«${m.titulo}» ${m.estado === 'activa' ? 'sigue abierta' : m.estado === 'parcial' ? 'quedó a medias' : 'no salió'}`),
        dominio: x.dominio, nombre: x.nombre, nivel: nv, tema: x.tema, temaTexto: x.temaTexto, puntaje: x.puntaje,
        obra: obras[0] ? { titulo: obras[0].titulo, url: obras[0].url || null, tipo: obras[0].tipo } : null, microtarea: micro?.min25 ?? micro?.min12 ?? null,
      })
    }
  }
  return out.sort((a, b) => Number(b.trabado) - Number(a.trabado) || b.puntaje - a.puntaje).slice(0, max)
}

// ─── lo que la Academia muestra de Deprocast, y lo que Mastropiero sabe de la Academia ──

export function contexto(db: Db, ahora = Date.now()) {
  const cargado = !!corpusGnosis()
  if (cargado) absorber(db, ahora)
  const eventos = listarEventos(db, { limite: 120 })
  return {
    cargado,
    recomendaciones: cargado ? recomendaciones(db, ahora) : [],
    pendientes: eventos.filter((e) => e.estado === 'nuevo' && e.origen !== 'academia'),
    recientes: eventos.filter((e) => e.estado !== 'nuevo' || e.origen === 'academia').slice(0, 40),
  }
}

/** Una línea para el prompt de Mastropiero: en qué va en la Academia y qué le pide cada proyecto. */
export function academiaGnosisParaPrompt(db: Db, ahora = Date.now()): string {
  const g = corpusGnosis()
  const p = leerDoc<Perfil>(db, RUTA_PERFIL)
  if (!g || !p) return ''
  const doms = Object.entries(p.dominios ?? {}).map(([id, x]) => ({ id, n: Math.max(x.declarado ?? 0, x.verificado ?? 0), interes: x.interes ?? 0 })).filter((x) => x.n > 0 || x.interes >= 5)
    .sort((a, b) => b.n - a.n || b.interes - a.interes).slice(0, 12)
  const metas = (p.metas ?? []).map((m) => `${m.nombre} (${m.objetivos.map((o) => `${nombreDominio(o.split('.')[0])} ${o.split('.')[1]}`).join(', ')})`)
  const ult = listarEventos(db, { origen: 'academia', limite: 6 }).filter((e) => e.tipo === 'examen' || e.tipo === 'nivel').map((e) => e.tipo === 'examen' ? `${nombreDominio(e.dominio ?? '')} ${e.nivel}: ${e.datos.ok}/${e.datos.tot} (${e.fecha})` : `nivel ${e.nivel} en ${nombreDominio(e.dominio ?? '')}`)
  const recs = recomendaciones(db, ahora, 3).filter((r) => r.trabado).map((r) => `${r.proyecto.nombre} → ${r.nombre} nivel ${r.nivel}${r.temaTexto ? ` («${r.temaTexto}»)` : ''}`)
  return [
    `La Academia (edificio con el corpus Gnosis: 12 casas, ${g.c.dominios.length} dominios, 6 niveles de ${g.c.escala.map((e) => e.nombre).join(' → ')}; examen de 12 preguntas, aprueba con ${APRUEBA}).`,
    doms.length ? `Dónde está: ${doms.map((d) => `${nombreDominio(d.id)} ${d.n ? `nivel ${d.n}` : 'sin nivel'}${d.interes >= 5 ? ` (interés ${d.interes}/6)` : ''}`).join('; ')}.` : '',
    metas.length ? `Metas de estudio: ${metas.join('; ')}.` : '',
    ult.length ? `Últimos exámenes: ${ult.join('; ')}.` : '',
    recs.length ? `Proyectos trabados que piden estudio: ${recs.join('; ')}.` : '',
  ].filter(Boolean).join(' ')
}

/** Los edificios muestran su estado en una palabra y un número (para el menú y la ciudad). */
export function estadoEdificio(db: Db): { estado: string; detalle: string } {
  const g = corpusGnosis()
  if (!g) return { estado: 'en obra', detalle: 'Falta subir el corpus Gnosis' }
  const p = leerDoc<Perfil>(db, RUTA_PERFIL)
  const enCurso = Object.values(p?.dominios ?? {}).filter((x) => (x.declarado ?? 0) + (x.verificado ?? 0) > 0).length
  const pend = (db.prepare(`SELECT COUNT(*) AS n FROM academia_eventos WHERE estado = 'nuevo' AND origen != 'academia'`).get() as { n: number }).n
  return { estado: 'abierta', detalle: `${g.c.dominios.length} dominios · ${enCurso} con nivel${pend ? ` · ${pend} para revisar` : ''}` }
}
