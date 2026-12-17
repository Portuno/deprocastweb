/**
 * La Libroteca (Fragua #434, #435 y #436): su lista de libros, una planilla de estado (ID «L###», título, autor, año,
 * eje, status, archivo, link), contra la carpeta de Drive donde van los archivos, cada uno con nombre «L### - Título.ext».
 *
 * cruzarLibroteca: qué tiene archivo y con el nombre correcto, qué marca el Excel como subido y no está, qué está y el
 * Excel no lo marca, duplicados, nombres a corregir, archivos sin ID y cuántos faltan por eje.
 *
 * conseguirLibros: para los que faltan, busca una edición LEGÍTIMA (Project Gutenberg; OAPEN, la biblioteca de libros
 * en acceso abierto; Internet Archive solo ediciones anteriores a 1930; Wikisource; OpenAlex y DOAB con licencia
 * abierta; Google Books de dominio público), baja el PDF, verifica que abre y que es ese libro (no un resumen, una muestra ni otro parecido) y lo sube
 * suelto a la carpeta como «L### - Título.pdf». Lo que no se consigue así queda «no subido» con el motivo, y se sigue.
 * No busca en sitios de descargas ni sube nada que no sea el libro.
 *
 * ingerirLibroteca: lo que ya está en la carpeta entra al corpus como investigación (ficha y texto en tramos, sin la
 * pipeline del modelo) y se relaciona con sus proyectos.
 *
 * La planilla y la carpeta son suyas: se pasan la primera vez y quedan recordadas (ajustes libroteca_planilla y
 * libroteca_carpeta). En el código no hay ningún id.
 */
import { ajuste, fechaLocal, fijarAjuste, type Db } from './db.ts'

export type Libro = { id: string; titulo: string; autor: string; anio: string; eje: string; status: string; archivo: string; link: string; fila: number }
export type ArchivoLib = { id: string; nombre: string; link: string | null; carpeta: string }

// ─── texto ──────────────────────────────────────────────────────────────

const plano = (s: unknown) => String(s ?? '').replace(/[ʿʾʼ'’`´]/g, '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()
const VACIAS = new Set(['the', 'and', 'los', 'las', 'del', 'una', 'uno', 'por', 'para', 'con', 'que', 'sus', 'its', 'for', 'with', 'from', 'des', 'les', 'der', 'die', 'das', 'und', 'von', 'della', 'dei'])
const palabras = (s: unknown) => plano(s).split(' ').filter((w) => w.length >= 3 && !VACIAS.has(w))
/** La parte de las palabras de «a» que aparecen en «b» (0 a 1). */
export function cobertura(a: unknown, b: unknown): number {
  const pa = palabras(a)
  if (!pa.length) return 0
  const pb = new Set(palabras(b))
  return pa.filter((w) => pb.has(w)).length / pa.length
}
/**
 * Al revés: lo que dice el título encontrado (sin subtítulo ni el nombre del autor) tiene que estar en el pedido.
 * «Systems thinking playbook» o «Climate change: thinking in systems» no son «Thinking in Systems»; «Sun Tzu on the
 * art of war» sí es «The art of war».
 */
function sobra(pedido: string, encontrado: string, autores: string): boolean {
  const deAutor = new Set(palabras(autores))
  const propias = [...new Set(palabras(principal(encontrado)))].filter((w) => !deAutor.has(w))
  if (!propias.length) return false
  const dentro = new Set(palabras(pedido))
  return propias.filter((w) => dentro.has(w)).length / propias.length < 0.7
}
/** El título sin el subtítulo (lo que va antes de «:», «.» o «(»). */
const principal = (t: string) => t.split(/\s*[:.(;]\s*/)[0] || t
/** El apellido del primer autor («García Márquez, Gabriel», «Gabriel García Márquez», «A y B»), plano. */
export function apellido(autor: string): string {
  const primero = String(autor ?? '').split(/\s*(?:;|&|\/|\sy\s|\sand\s|\se\s)\s*/i)[0].trim()
  if (!primero) return ''
  const base = primero.includes(',') ? primero.split(',')[0] : primero.split(/\s+/).at(-1) ?? ''
  const p = plano(base)
  return p.length >= 3 ? p : ''
}
const RESUMEN = /\b(summary|summaries|resumen|sinopsis|study guide|sparknotes|cliffsnotes|sample|muestra|preview|extracto|excerpt|analysis of|analisis de|workbook|guia de lectura)\b/

/** ¿Es ese libro? Título (sin subtítulo) casi entero y el apellido del autor, y que no sea un resumen ni una guía. */
export function coincide(l: { titulo: string; autor: string }, titulo: string, autores: string): boolean {
  if (RESUMEN.test(plano(titulo)) && !RESUMEN.test(plano(l.titulo))) return false
  if (cobertura(principal(l.titulo), titulo) < 0.75 || sobra(l.titulo, titulo, autores)) return false
  const ap = apellido(l.autor)
  if (!ap || !plano(autores)) return !ap
  if (!plano(autores).includes(ap)) return false
  // Un título de una palabra («Genesis») lo comparten muchos: ahí el autor tiene que estar entero (Michel Serres no
  // es Marcel de Serres).
  if (palabras(principal(l.titulo)).length <= 1) {
    const nombre = palabras(String(l.autor).split(/\s*(?:;|&|\/|\sy\s|\sand\s)\s*/i)[0])
    return nombre.every((w) => plano(autores).includes(w))
  }
  return true
}
/** El año de la obra según la planilla («1980 (ed. ing. 1985)», «1927–29», «1940 / 1944» → el primero), o null. */
export const anioDeObra = (anio: string): number | null => { const m = /\b(1[0-9]{3}|20[0-9]{2})\b/.exec(String(anio ?? '')); return m ? Number(m[1]) : null }

// ─── la planilla ────────────────────────────────────────────────────────

/** «L7», «L-007», «7» → «L007». */
export function idDeCelda(x: unknown): string | null {
  const m = /^\s*L?\s*[-_]?\s*(\d{1,5})\s*$/i.exec(String(x ?? ''))
  return m ? `L${m[1].padStart(3, '0')}` : null
}
/** Los IDs al principio del nombre de un archivo («L007 - …», «L7_…», y uno que cubre dos: «L312-L346 - …»). */
export function idsDeNombre(nombre: string): string[] {
  const m = /^\s*(L\s*[-_]?\s*\d{1,5}(?:\s*[-_,]\s*L\d{1,5})*)(?!\d)/i.exec(nombre)
  return m ? [...m[1].matchAll(/L\s*[-_]?\s*(\d{1,5})/gi)].map((x) => `L${x[1].padStart(3, '0')}`) : []
}
export const idDeNombre = (nombre: string): string | null => idsDeNombre(nombre)[0] ?? null
const tituloDeNombre = (nombre: string) => nombre.replace(/^\s*L\s*[-_]?\s*\d{1,5}(?:\s*[-_,]\s*L\d{1,5})*\s*[-–—_.:]*\s*/i, '').replace(/\.[A-Za-z0-9]{2,5}$/, '')
const FORMA = /^L\d{3,5}(?:-L\d{3,5})* - \S.*\.[A-Za-z0-9]{2,5}$/
/** Partes de un mismo libro («Parte 1», «Vol. 2», «Tomo II»): no son duplicados. */
const PARTE = /\b(parte|part|vol|volumen|volume|tomo|libro)\s*\.?\s*([0-9]+|[ivx]+)\b/i
/**
 * El nombre que tiene que tener, como los que ya están en la carpeta: «L### - Titulo-Con-Guiones.ext», sin tildes ni
 * signos («Los 72 Nombres de Dios: Tecnología del Alma» → «L002 - Los-72-Nombres-de-Dios-Tecnologia-del-Alma.pdf»).
 */
export const nombreCorrecto = (l: { id: string; titulo: string }, ext = 'pdf') => {
  const slug = l.titulo.replace(/[ʿʾʼ'’`´]/g, '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^A-Za-z0-9]+/g, ' ').trim().split(/\s+/).join('-').slice(0, 120).replace(/-+$/, '')
  return `${l.id} - ${slug || 'Sin-titulo'}.${ext}`
}
const mismoTitulo = (enNombre: string, titulo: string) => {
  const a = plano(enNombre), b = plano(titulo)
  if (!a || !b) return false
  return a === b || (a.length >= 8 && b.includes(a)) || (b.length >= 8 && a.includes(b)) || cobertura(principal(titulo), enNombre) >= 0.8
}

const COLUMNAS: [keyof Omit<Libro, 'fila'>, RegExp][] = [
  ['id', /^(id|codigo|cod|n)$/], ['titulo', /^(titulo|title|libro|obra)/], ['autor', /^(autor|autora|autores|author)/],
  ['anio', /^(ano|anio|year|fecha|edicion)\b/], ['eje', /^(eje|ejes|area|categoria|tema|bloque)/], ['status', /^(status|estado)/],
  ['archivo', /^(archivo|file|nombre del archivo|pdf)$/], ['link', /(link|url|enlace|drive)/],
]

/** Los libros de las filas de la planilla: busca la fila de encabezados (ID y Título) en las primeras 15. */
export function librosDeFilas(valores: unknown[][]): { libros: Libro[]; conEje: boolean } {
  for (let h = 0; h < Math.min(15, valores.length); h++) {
    const cab = (valores[h] ?? []).map(plano)
    const col: Partial<Record<keyof Omit<Libro, 'fila'>, number>> = {}
    cab.forEach((c, i) => { for (const [k, re] of COLUMNAS) if (col[k] === undefined && re.test(c)) { col[k] = i; break } })
    if (col.id === undefined || col.titulo === undefined) continue
    const celda = (f: unknown[], k: keyof typeof col) => (col[k] === undefined ? '' : String(f[col[k]!] ?? '').trim())
    const libros: Libro[] = []
    for (let i = h + 1; i < valores.length; i++) {
      const f = valores[i] ?? []
      const id = idDeCelda(celda(f, 'id'))
      if (!id || !celda(f, 'titulo')) continue
      libros.push({ id, titulo: celda(f, 'titulo'), autor: celda(f, 'autor'), anio: celda(f, 'anio'), eje: celda(f, 'eje'), status: celda(f, 'status'), archivo: celda(f, 'archivo'), link: celda(f, 'link'), fila: i + 1 })
    }
    return { libros, conEje: col.eje !== undefined }
  }
  throw new Error('No encontré la fila de encabezados (ID, Título…) en la planilla.')
}

/** ¿El Excel lo da por subido? Por el status («Subido», «OK», «✓», «En Drive») o porque tiene un link de Drive. */
export function excelDiceSubido(l: Pick<Libro, 'status' | 'link'>): boolean {
  const s = plano(l.status)
  if (/\b(no|falta|faltan|pendiente|sin|buscar|por subir)\b/.test(s)) return false
  return /(subid|en drive|^ok$|^si$|listo|cargad|complet|descargad|disponible)/.test(s) || /[✓✔✅]/.test(l.status) || /drive\.google\.com|docs\.google\.com/.test(l.link)
}

// ─── el cruce ───────────────────────────────────────────────────────────

export type EstadoReal = 'en la carpeta' | 'nombre a corregir' | 'duplicado' | 'falta'
export type Cruce = ReturnType<typeof cruzar>
const MAX_LISTA = 40
const corto = <T>(xs: T[]) => xs.slice(0, MAX_LISTA)

/** El cruce, puro: cada libro con su estado real y las listas de lo que no cierra. */
export function cruzar(libros: Libro[], archivos: ArchivoLib[], conEje = true) {
  const porId = new Map<string, ArchivoLib[]>()
  const sinId: ArchivoLib[] = []
  for (const a of archivos) {
    const ids = idsDeNombre(a.nombre)
    if (!ids.length) sinId.push(a)
    for (const id of ids) porId.set(id, [...(porId.get(id) ?? []), a])
  }
  const vistos = new Map<string, number>()
  for (const l of libros) vistos.set(l.id, (vistos.get(l.id) ?? 0) + 1)
  const filas = libros.map((l) => {
    const fs = porId.get(l.id) ?? []
    // Dos archivos del mismo libro son duplicado salvo que sean sus partes (o el mismo libro en otro formato no cuenta aparte).
    const repetido = fs.length > 1 && !fs.every((f) => PARTE.test(tituloDeNombre(f.nombre)))
    const formaBien = fs.length > 0 && fs.every((f) => FORMA.test(f.nombre))
    const estado: EstadoReal = !fs.length ? 'falta' : repetido ? 'duplicado' : formaBien ? 'en la carpeta' : 'nombre a corregir'
    // Bien nombrado pero con otro título: casi siempre la edición en su idioma original (no es un error, se avisa).
    const otroTitulo = estado === 'en la carpeta' && !fs.some((f) => mismoTitulo(tituloDeNombre(f.nombre), l.titulo))
    return { ...l, estado, excelDice: excelDiceSubido(l), archivos: fs, otroTitulo }
  })
  const ids = new Set(libros.map((l) => l.id))
  const faltan = filas.filter((f) => f.estado === 'falta')
  const porEje: Record<string, number> = {}
  if (conEje) for (const f of faltan) porEje[f.eje || '(sin eje)'] = (porEje[f.eje || '(sin eje)'] ?? 0) + 1
  const mini = (f: (typeof filas)[number]) => ({ id: f.id, titulo: f.titulo })
  const excelYNo = filas.filter((f) => f.excelDice && f.estado === 'falta')
  const estaYNo = filas.filter((f) => !f.excelDice && f.estado !== 'falta')
  const duplicados = filas.filter((f) => f.estado === 'duplicado')
  const corregir = filas.filter((f) => f.estado === 'nombre a corregir')
  const otroTitulo = filas.filter((f) => f.otroTitulo)
  const fuera = [...porId.keys()].filter((id) => !ids.has(id)).sort()
  const conArchivo = filas.length - faltan.length
  const bienNombrados = filas.filter((f) => f.estado === 'en la carpeta').length
  return {
    total: filas.length,
    con_archivo: conArchivo,
    bien_nombrados: bienNombrados,
    faltan: faltan.length,
    faltan_por_eje: conEje ? Object.fromEntries(Object.entries(porEje).sort((a, b) => b[1] - a[1])) : null,
    excel_dice_subido_y_no_esta: { cuantos: excelYNo.length, libros: corto(excelYNo.map(mini)) },
    esta_y_el_excel_no_lo_marca: { cuantos: estaYNo.length, libros: corto(estaYNo.map(mini)) },
    duplicados: { cuantos: duplicados.length, libros: corto(duplicados.map((f) => ({ id: f.id, archivos: f.archivos.map((a) => a.nombre) }))) },
    nombres_a_corregir: { cuantos: corregir.length, libros: corto(corregir.map((f) => ({ id: f.id, tiene: f.archivos[0].nombre, deberia: nombreCorrecto(f, /\.([A-Za-z0-9]{2,5})$/.exec(f.archivos[0].nombre)?.[1]?.toLowerCase() ?? 'pdf') }))) },
    con_otro_titulo: { cuantos: otroTitulo.length, nota: 'bien nombrados, con un título distinto del Excel (suele ser la edición en su idioma original)', libros: corto(otroTitulo.map((f) => ({ id: f.id, titulo: f.titulo, archivo: f.archivos[0].nombre }))) },
    en_subcarpetas: archivos.filter((a) => a.carpeta && idsDeNombre(a.nombre).length).length,
    archivos_sin_id: { cuantos: sinId.length, nombres: corto(sinId.map((a) => a.nombre)) },
    fuera_del_excel: { cuantos: fuera.length, ids: corto(fuera) },
    repetidos_en_el_excel: [...vistos].filter(([, n]) => n > 1).map(([id]) => id),
    resumen: `${filas.length} libros en el Excel · ${conArchivo} con archivo (${bienNombrados} bien nombrados) · faltan ${faltan.length}`
      + `${excelYNo.length ? ` · ${excelYNo.length} marcados como subidos que no están` : ''}${estaYNo.length ? ` · ${estaYNo.length} están y el Excel no los marca` : ''}`
      + `${duplicados.length ? ` · ${duplicados.length} duplicados` : ''}${corregir.length ? ` · ${corregir.length} nombres a corregir` : ''}${sinId.length ? ` · ${sinId.length} archivos sin ID` : ''}`,
    filas,
  }
}

// ─── leer la planilla y la carpeta ──────────────────────────────────────

/** La planilla entera (la pestaña que se llame estado/status/libroteca/lista, o la primera). */
async function leerLista(db: Db, planilla: string) {
  const { leerHoja } = await import('./google/sheets.ts')
  const primera = await leerHoja(db, planilla)
  const pest = primera.pestanas.find((p) => /estado|status|libroteca|lista|libros/.test(plano(p.nombre)))?.nombre ?? primera.pestanas[0]?.nombre ?? 'Hoja 1'
  const todo = await leerHoja(db, planilla, `'${pest.replace(/'/g, "''")}'!A1:Z5000`)
  return { titulo: primera.titulo, link: primera.link, pestana: pest, valores: todo.valores }
}

/** Lo que hay en la carpeta y en sus subcarpetas (dos niveles). */
async function archivosDeCarpeta(db: Db, carpeta: string): Promise<{ id: string; link: string; archivos: ArchivoLib[] }> {
  const { idDeArchivo, listarCarpeta } = await import('./google/drive.ts')
  const id = idDeArchivo(carpeta) // un link o id: nunca una ruta (listarCarpeta crearía la carpeta en Mastropiero)
  const out: ArchivoLib[] = []
  const recorrer = async (cual: string, ruta: string, prof: number) => {
    const r = await listarCarpeta(db, cual, 5000)
    for (const f of r.archivos) {
      if (f.tipo === 'carpeta') { if (prof < 2) await recorrer(f.id, ruta ? `${ruta}/${f.nombre}` : f.nombre, prof + 1) }
      else out.push({ id: f.id, nombre: f.nombre, link: f.link, carpeta: ruta })
    }
  }
  await recorrer(id, '', 0)
  return { id, link: `https://drive.google.com/drive/folders/${id}`, archivos: out }
}

function cualPlanillaYCarpeta(db: Db, o: { planilla?: string | null; carpeta?: string | null }) {
  const planilla = o.planilla?.trim() || ajuste(db, 'libroteca_planilla') || ''
  const carpeta = o.carpeta?.trim() || ajuste(db, 'libroteca_carpeta') || ''
  if (!planilla) throw new Error('Falta la planilla de estado de la Libroteca (link o id). Después queda recordada.')
  if (!carpeta) throw new Error('Falta la carpeta de la Libroteca en Drive (link o id). Después queda recordada.')
  return { planilla, carpeta }
}
function recordar(db: Db, planilla: string, carpeta: string) {
  fijarAjuste(db, 'libroteca_planilla', planilla)
  fijarAjuste(db, 'libroteca_carpeta', carpeta)
}

async function cruceCompleto(db: Db, o: { planilla?: string | null; carpeta?: string | null }) {
  const { planilla, carpeta } = cualPlanillaYCarpeta(db, o)
  const [lista, dir] = await Promise.all([leerLista(db, planilla), archivosDeCarpeta(db, carpeta)])
  const { libros, conEje } = librosDeFilas(lista.valores)
  recordar(db, planilla, carpeta)
  return { lista, dir, cruce: cruzar(libros, dir.archivos, conEje), conEje }
}

/**
 * El corte (Fragua #435): el Excel contra la carpeta. Con exportar, además una planilla nueva con el estado real de
 * cada libro (y una pestaña con los archivos sin ID).
 */
export async function cruzarLibroteca(db: Db, o: { planilla?: string | null; carpeta?: string | null; exportar?: boolean } = {}) {
  const { lista, dir, cruce, conEje } = await cruceCompleto(db, o)
  const { filas, ...resto } = cruce
  let planilla: { link: string; titulo: string } | null = null
  if (o.exportar) {
    const { crearHoja } = await import('./google/sheets.ts')
    const cab = ['ID', 'Título', 'Autor', 'Año', 'Eje', 'Estado real', 'El Excel dice', 'Archivo en la carpeta', 'Link']
    const estado = filas.map((f) => [f.id, f.titulo, f.autor, f.anio, f.eje, f.estado, f.status || (f.excelDice ? 'subido' : ''), f.archivos.map((a) => (a.carpeta ? `${a.carpeta}/` : '') + a.nombre).join(' | '), f.archivos[0]?.link ?? ''])
    const sinId = dir.archivos.filter((a) => !idDeNombre(a.nombre)).map((a) => [a.nombre, a.carpeta, a.link ?? ''])
    const h = await crearHoja(db, `Libroteca · estado real · ${fechaLocal()}`, [], [
      { nombre: 'Estado real', filas: [cab, ...estado] },
      ...(sinId.length ? [{ nombre: 'Archivos sin ID', filas: [['Archivo', 'Subcarpeta', 'Link'], ...sinId] }] : []),
    ])
    planilla = { link: h.link, titulo: h.titulo }
  }
  return {
    planilla_de_estado: { titulo: lista.titulo, pestana: lista.pestana, link: lista.link },
    carpeta: { link: dir.link, archivos: dir.archivos.length },
    ...resto,
    ...(conEje ? {} : { nota: 'La planilla no tiene columna de eje: no hay corte por eje.' }),
    ...(planilla ? { exportado: planilla } : {}),
  }
}

// ─── conseguir un libro ─────────────────────────────────────────────────

let red: typeof fetch = (...a) => fetch(...a)
/** Para las pruebas: internet de mentira. */
export function _probarRedLibroteca(f: typeof fetch) { red = f }
let esperar = (ms: number) => new Promise<void>((ok) => setTimeout(ok, ms))
/** Para las pruebas: sin esperas. */
export function _probarEsperaLibroteca(f: typeof esperar) { esperar = f }
const UA = { 'user-agent': 'Deprocast-Libroteca/1.0 (busca ediciones de dominio publico y acceso abierto)' }
/**
 * Un error de una fuente que puede andar más tarde (Fragua #437): tardó, pidió esperar (429), se cayó (5xx) o no deja
 * consultas automáticas ahora (403). Ese libro no se da por perdido: queda pendiente y la próxima tanda lo vuelve a
 * buscar. El 403 se respeta tal cual (no se disfraza el pedido para saltarlo).
 */
class FuenteSinRespuesta extends Error {}
// Entre pedidos a una misma casa, un respiro; si pide esperar (429/503), se espera lo que dice (hasta 30 s) y se
// reintenta dos veces antes de dejarla para la próxima tanda.
const ESPACIO_MS = 1500
const ultimoPedido = new Map<string, number>()
async function pedirJson(url: string, plazo = 30_000): Promise<any> {
  const host = new URL(url).host
  for (let intento = 0; ; intento++) {
    const falta = (ultimoPedido.get(host) ?? 0) + ESPACIO_MS - Date.now()
    if (falta > 0) await esperar(falta)
    ultimoPedido.set(host, Date.now())
    let r: Response
    try { r = await red(url, { headers: { ...UA, accept: 'application/json' }, signal: AbortSignal.timeout(plazo) }) } catch { throw new FuenteSinRespuesta(`${host} no respondió a tiempo`) }
    if ((r.status === 429 || r.status === 503) && intento < 2) {
      const pide = Number(r.headers.get('retry-after')) * 1000
      await esperar(Math.min(30_000, pide > 0 ? pide : [3000, 10_000][intento]))
      continue
    }
    if (r.status === 403 || r.status === 429 || r.status >= 500) throw new FuenteSinRespuesta(`${host} respondió ${r.status}${r.status === 429 ? ' (demasiados pedidos)' : r.status === 403 ? ' (no acepta consultas automáticas ahora)' : ''}`)
    if (!r.ok) throw new Error(`${host} respondió ${r.status}`)
    return r.json()
  }
}

/** abierto: el PDF está en el sitio de la editorial o del repositorio (acceso abierto con licencia), fuera de las casas fijas. */
type Candidato = { fuente: string; titulo: string; url: string; licencia: string; ficha: string; abierto?: boolean }
type Busqueda = { cand: Candidato[]; otros: string[] }

async function gutenberg(l: Libro): Promise<Busqueda> {
  const out: Busqueda = { cand: [], otros: [] }
  const j = await pedirJson(`https://gutendex.com/books/?search=${encodeURIComponent(`${plano(principal(l.titulo))} ${apellido(l.autor)}`.trim())}`, 60_000)
  for (const b of j.results ?? []) {
    if (b.copyright !== false) continue
    if (!coincide(l, String(b.title ?? ''), (b.authors ?? []).map((a: { name: string }) => a.name).join('; '))) continue
    const ficha = `https://www.gutenberg.org/ebooks/${b.id}`
    const pdf = Object.entries(b.formats ?? {}).find(([m]) => m.startsWith('application/pdf'))?.[1] as string | undefined
    if (pdf) out.cand.push({ fuente: 'Project Gutenberg', titulo: b.title, url: pdf, licencia: 'dominio público (Project Gutenberg)', ficha })
    else if (Object.keys(b.formats ?? {}).some((m) => m.startsWith('application/epub'))) out.otros.push(`EPUB en Project Gutenberg: ${ficha}`)
  }
  return out
}

/**
 * Wikisource (Fragua #437): textos de dominio público o con licencia libre, revisados por su comunidad. El PDF lo arma
 * su exportador (ws-export) con la obra entera. Se busca en español y en inglés; el título de la página es el de la obra.
 */
async function wikisource(l: Libro): Promise<Busqueda> {
  const out: Busqueda = { cand: [], otros: [] }
  const ap = apellido(l.autor)
  for (const lengua of ['es', 'en']) {
    const j = await pedirJson(`https://${lengua}.wikisource.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(`intitle:${plano(principal(l.titulo))}${ap ? ` ${ap}` : ''}`)}&srnamespace=0&srlimit=5&format=json`)
    const vistas = new Set<string>()
    for (const r of j.query?.search ?? []) {
      const raiz = String(r.title ?? '').split('/')[0]
      if (!raiz || vistas.has(raiz)) continue
      vistas.add(raiz)
      // El buscador exige todas las palabras (el apellido incluido) en la página; el título tiene que ser el de la obra.
      if (!coincide(l, raiz, ap)) continue
      out.cand.push({ fuente: `Wikisource (${lengua})`, titulo: raiz, url: `https://ws-export.wmcloud.org/?format=pdf-a4&lang=${lengua}&page=${encodeURIComponent(raiz)}`, licencia: 'Wikisource: dominio público o licencia libre', ficha: `https://${lengua}.wikisource.org/wiki/${encodeURIComponent(raiz.replace(/ /g, '_'))}` })
      break
    }
  }
  return out
}

/** Una licencia de acceso abierto de verdad (Creative Commons o dominio público), no «gratis para leer». */
const LICENCIA_ABIERTA = /^(cc[-_ ]?(by|0|zero)|public[-_ ]?domain|pd\b|cc0)|creativecommons\.org/i

/** OpenAlex (Fragua #437): los libros en acceso abierto con su licencia y el PDF donde lo publicó la editorial. */
async function openAlex(l: Libro): Promise<Busqueda> {
  const out: Busqueda = { cand: [], otros: [] }
  const j = await pedirJson(`https://api.openalex.org/works?search=${encodeURIComponent(plano(principal(l.titulo)))}&filter=is_oa:true&per-page=8`)
  for (const w of j.results ?? []) {
    const titulo = String(w.display_name ?? w.title ?? '')
    if (!coincide(l, titulo, (w.authorships ?? []).map((a: any) => a.author?.display_name ?? '').join('; '))) continue
    const vistos = new Set<string>()
    for (const loc of [w.best_oa_location, ...(w.oa_locations ?? [])]) {
      if (!loc?.pdf_url || !LICENCIA_ABIERTA.test(String(loc.license ?? '')) || vistos.has(loc.pdf_url)) continue
      vistos.add(loc.pdf_url)
      out.cand.push({ fuente: 'OpenAlex (acceso abierto)', titulo, url: loc.pdf_url, licencia: `acceso abierto (${loc.license})`, ficha: loc.landing_page_url ?? w.doi ?? w.id, abierto: true })
    }
  }
  return out
}

/** DOAB (Fragua #437): el directorio de libros en acceso abierto; el PDF está en la editorial o en OAPEN. */
async function doab(l: Libro): Promise<Busqueda> {
  const out: Busqueda = { cand: [], otros: [] }
  const j = await pedirJson(`https://directory.doabooks.org/rest/search?query=${encodeURIComponent(plano(principal(l.titulo)))}&expand=metadata`)
  for (const it of Array.isArray(j) ? j.slice(0, 10) : []) {
    const meta = (k: RegExp): string[] => (it.metadata ?? []).filter((m: { key: string }) => k.test(m.key)).map((m: { value: string }) => String(m.value))
    const titulo = meta(/^dc\.title$/)[0] ?? it.name ?? ''
    if (!coincide(l, titulo, meta(/^dc\.contributor\.(author|editor)$/).join('; '))) continue
    const pdf = meta(/downloadurl/i).find((u: string) => /^https:\/\//.test(u))
    const lic = meta(/^(dc\.rights|oapen\.license|dc\.rights\.uri)$/i).find((x: string) => LICENCIA_ABIERTA.test(x)) ?? 'acceso abierto (DOAB)'
    if (pdf) out.cand.push({ fuente: 'DOAB', titulo, url: pdf, licencia: lic, ficha: it.handle ? `https://directory.doabooks.org/handle/${it.handle}` : 'https://directory.doabooks.org', abierto: true })
  }
  return out
}

async function oapen(l: Libro): Promise<Busqueda> {
  const out: Busqueda = { cand: [], otros: [] }
  const j = await pedirJson(`https://library.oapen.org/rest/search?query=${encodeURIComponent(plano(principal(l.titulo)))}&expand=metadata,bitstreams`)
  for (const it of Array.isArray(j) ? j.slice(0, 10) : []) {
    const meta = (k: RegExp) => (it.metadata ?? []).filter((m: { key: string }) => k.test(m.key)).map((m: { value: string }) => m.value)
    const titulo = meta(/^dc\.title$/)[0] ?? it.name ?? ''
    if (!coincide(l, titulo, meta(/^dc\.contributor\.(author|editor)$/).join('; '))) continue
    const pdf = (it.bitstreams ?? []).find((b: { mimeType?: string; bundleName?: string }) => b.mimeType === 'application/pdf' && (b.bundleName ?? 'ORIGINAL') === 'ORIGINAL')
    if (!pdf?.retrieveLink) continue
    const lic = meta(/license|rights/i)[0]
    out.cand.push({ fuente: 'OAPEN', titulo, url: `https://library.oapen.org${pdf.retrieveLink}`, licencia: `acceso abierto${lic ? ` (${lic})` : ''}`, ficha: it.handle ? `https://library.oapen.org/handle/${it.handle}` : 'https://library.oapen.org' })
  }
  return out
}

// Internet Archive tiene de todo y la licencia o el año los carga quien sube: en la prueba con su Libroteca real
// (15/12/2026) aparecieron una traducción de 2001 marcada «dominio público», un libro de 2008 con una licencia abierta
// puesta por un tercero y un Mumford de 1934 fechado 1923. Por eso: nada de licencias declaradas, solo obras anteriores
// a 1930 en ediciones anteriores a 1930 (y nunca anteriores a la obra), y fuera las colecciones que sube cualquiera o
// con fechas mal cargadas. Lo que está solo para préstamo (Fragua #437) no se baja: se avisa con su link, porque él sí
// lo puede pedir prestado con su cuenta.
const PRESTAMO = /inlibrary|printdisabled|lendinglibrary/i
const COLECCIONES_NO = /opensource|community|folkscanomy|digitallibraryindia|dlarc|booksbylanguage|ia_book|unsorted/i
async function internetArchive(l: Libro): Promise<Busqueda> {
  const out: Busqueda = { cand: [], otros: [] }
  const obra = anioDeObra(l.anio)
  const ap = apellido(l.autor)
  const q = `title:(${palabras(principal(l.titulo)).join(' ')}) AND mediatype:texts${ap ? ` AND creator:(${ap})` : ''}`
  const j = await pedirJson(`https://archive.org/advancedsearch.php?q=${encodeURIComponent(q)}&fl[]=identifier&fl[]=title&fl[]=creator&fl[]=year&fl[]=date&fl[]=collection&rows=8&output=json`)
  for (const d of j.response?.docs ?? []) {
    if (!coincide(l, String(d.title ?? ''), ([] as string[]).concat(d.creator ?? []).join('; '))) continue
    const colecciones = ([] as string[]).concat(d.collection ?? [])
    if (colecciones.some((c) => PRESTAMO.test(c))) { if (out.otros.length < 2) out.otros.push(`Internet Archive, solo préstamo (no se descarga; se pide prestado con tu cuenta): https://archive.org/details/${d.identifier}`); continue }
    if (colecciones.some((c) => COLECCIONES_NO.test(c))) continue
    if (obra != null && obra >= 1930) continue
    const anio = anioDeObra(String(d.year ?? d.date ?? ''))
    if (!anio || anio >= 1930 || (obra != null && anio < obra - 1)) continue
    const m = await pedirJson(`https://archive.org/metadata/${encodeURIComponent(d.identifier)}`)
    if (String(m.metadata?.['access-restricted-item'] ?? '') === 'true') continue
    const pdfs = (m.files ?? []).filter((f: { name: string }) => /\.pdf$/i.test(f.name))
    const f = pdfs.find((x: { format?: string }) => x.format === 'Text PDF') ?? pdfs[0]
    if (!f) continue
    out.cand.push({ fuente: 'Internet Archive', titulo: d.title, url: `https://archive.org/download/${encodeURIComponent(d.identifier)}/${String(f.name).split('/').map(encodeURIComponent).join('/')}`, licencia: `edición de ${anio}: dominio público`, ficha: `https://archive.org/details/${d.identifier}` })
  }
  return out
}

async function googleBooks(l: Libro): Promise<Busqueda> {
  const out: Busqueda = { cand: [], otros: [] }
  const ap = apellido(l.autor)
  const j = await pedirJson(`https://www.googleapis.com/books/v1/volumes?q=${encodeURIComponent(`intitle:${plano(principal(l.titulo))}${ap ? ` inauthor:${ap}` : ''}`)}&filter=free-ebooks&maxResults=8`)
  for (const it of j.items ?? []) {
    if (!it.accessInfo?.publicDomain) continue
    const v = it.volumeInfo ?? {}
    if (!coincide(l, String(v.title ?? ''), (v.authors ?? []).join('; '))) continue
    const dl = it.accessInfo?.pdf?.downloadLink
    if (dl) out.cand.push({ fuente: 'Google Books', titulo: v.title, url: dl, licencia: 'dominio público (Google Books)', ficha: v.infoLink ?? dl })
  }
  return out
}

/** Las fuentes, de la más firme a la de respaldo. Si una no responde, se sigue con las demás. */
const FUENTES: { nombre: string; buscar: (l: Libro) => Promise<Busqueda> }[] = [
  { nombre: 'Internet Archive', buscar: internetArchive }, { nombre: 'Project Gutenberg', buscar: gutenberg }, { nombre: 'Wikisource', buscar: wikisource },
  { nombre: 'OpenAlex', buscar: openAlex }, { nombre: 'DOAB', buscar: doab }, { nombre: 'OAPEN', buscar: oapen }, { nombre: 'Google Books', buscar: googleBooks },
]
// De las casas fijas se baja lo que dan sus buscadores; un PDF de acceso abierto (OpenAlex, DOAB) puede estar en el sitio
// de la editorial: ahí vale cualquier https público, nunca una dirección interna.
const HOSTS = /(^|\.)(gutenberg\.org|archive\.org|oapen\.org|books\.google\.com|googleusercontent\.com|googleapis\.com|wikisource\.org|wmcloud\.org|doabooks\.org)$/i
const INTERNA = /^(localhost|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|169\.254\.|0\.|\[?::1\]?$|\[?f[cd][0-9a-f]{2}:)|\.(local|internal|lan)$/i
const MAX_PDF = 150 * 1024 * 1024

async function bajarPdf(c: Pick<Candidato, 'url' | 'abierto'>): Promise<Buffer> {
  const u = new URL(c.url)
  const permitido = HOSTS.test(u.hostname) ? /^https?:$/.test(u.protocol) : !!c.abierto && u.protocol === 'https:' && !INTERNA.test(u.hostname)
  if (!permitido) throw new Error(`no bajo de ${u.hostname}`)
  const r = await red(c.url, { headers: UA, redirect: 'follow', signal: AbortSignal.timeout(10 * 60_000) })
  if (!r.ok) throw new Error(`la descarga dio ${r.status}`)
  if (Number(r.headers.get('content-length')) > MAX_PDF) throw new Error('pesa más de 150 MB')
  if (!r.body) return Buffer.from(await r.arrayBuffer())
  const partes: Buffer[] = []
  let n = 0
  for await (const x of r.body as unknown as AsyncIterable<Uint8Array>) {
    n += x.length
    if (n > MAX_PDF) throw new Error('pesa más de 150 MB')
    partes.push(Buffer.from(x))
  }
  return Buffer.concat(partes)
}

/** Un string de PDF: literal o UTF-16 con marca (þÿ…). */
function textoPdf(s: string): string {
  if (!s.startsWith('\xfe\xff')) return s
  const b = Buffer.from(s.slice(2), 'latin1')
  return Buffer.from(b.subarray(0, b.length - (b.length % 2))).swap16().toString('utf16le')
}

/**
 * ¿Abre y es ese libro? Que sea un PDF entero (empieza con %PDF y termina con %%EOF), que no sea una muestra (menos de
 * 30 páginas) ni un resumen o guía, y que en su texto (o en su título interno) aparezcan el título o el autor. Un escaneo
 * sin texto pasa con lo que dijo la ficha de la fuente (y se dice así). Mira solo el principio y el final del archivo:
 * un PDF de 100 MB no traba el servidor.
 */
export async function verificarPdf(bin: Buffer, l: { titulo: string; autor: string }): Promise<{ ok: true; nota: string; paginas: number | null } | { ok: false; motivo: string }> {
  const inicio = bin.subarray(0, 5).toString('latin1')
  if (inicio !== '%PDF-') return { ok: false, motivo: /^\s*</.test(bin.subarray(0, 200).toString('latin1')) ? 'en vez del PDF vino una página web' : 'lo que bajó no es un PDF' }
  if (bin.length < 40_000) return { ok: false, motivo: 'es demasiado chico para ser un libro' }
  if (!bin.subarray(-4096).toString('latin1').includes('%%EOF')) return { ok: false, motivo: 'el PDF está cortado (no termina)' }
  const cabeza = bin.subarray(0, 4_000_000).toString('latin1')
  const cola = bin.length > 4_000_000 ? bin.subarray(-4_000_000).toString('latin1') : ''
  const cuentas = [...`${cabeza}\n${cola}`.matchAll(/<<[^<>]*\/Type\s*\/Pages\b[^<>]*>>/g)].map((m) => Number(/\/Count\s+(\d+)/.exec(m[0])?.[1] ?? 0)).filter(Boolean)
  const paginas = cuentas.length ? Math.max(...cuentas) : null
  if (paginas != null && paginas < 30) return { ok: false, motivo: `tiene ${paginas} páginas: parece una muestra o un resumen` }
  const tituloInterno = textoPdf(/\/Title\s*\(((?:\\.|[^\\)])*)\)/.exec(`${cabeza}\n${cola}`)?.[1] ?? '')
  const { textoDePdf } = await import('./cargas/pdf.ts')
  await new Promise((ok) => setImmediate(ok))
  const texto = textoDePdf(bin.subarray(0, 1_500_000))
  if (RESUMEN.test(plano(`${tituloInterno} ${texto.slice(0, 300)}`)) && !RESUMEN.test(plano(l.titulo))) return { ok: false, motivo: 'parece un resumen o una guía de estudio, no el libro' }
  const ap = apellido(l.autor)
  const bolsa = plano(`${tituloInterno} ${texto.slice(0, 200_000)}`)
  if (texto.length < 500 && !tituloInterno) return { ok: true, nota: 'escaneo sin texto: verificado por la ficha de la fuente', paginas }
  const porTitulo = cobertura(principal(l.titulo), bolsa) >= 0.6
  const porAutor = !!ap && bolsa.includes(ap)
  if (!porTitulo && !porAutor) return { ok: false, motivo: 'en el texto no aparecen ni el título ni el autor: no parece ese libro' }
  return { ok: true, nota: porTitulo && porAutor ? 'título y autor en el texto' : porTitulo ? 'el título en el texto' : 'el autor en el texto', paginas }
}

function asegurarIntentos(db: Db) {
  db.exec(`CREATE TABLE IF NOT EXISTS libroteca_intentos (libro TEXT PRIMARY KEY, titulo TEXT, estado TEXT NOT NULL, fuente TEXT, link TEXT, motivo TEXT, en INTEGER NOT NULL, pendientes INTEGER NOT NULL DEFAULT 0)`)
  try { db.exec('ALTER TABLE libroteca_intentos ADD COLUMN pendientes INTEGER NOT NULL DEFAULT 0') } catch { /* ya estaba */ }
}
/** Cuántas pasadas seguidas quedó pendiente porque alguna fuente no contestó. */
const vecesPendiente = (db: Db, id: string) => (db.prepare(`SELECT pendientes FROM libroteca_intentos WHERE libro = ? AND estado = 'pendiente'`).get(id) as { pendientes: number } | undefined)?.pendientes ?? 0
const MAX_PENDIENTE = 3
function anotar(db: Db, l: Libro, estado: 'subido' | 'no subido' | 'encontrado' | 'pendiente', x: { fuente?: string | null; link?: string | null; motivo?: string | null }, ahora: number) {
  const pendientes = estado === 'pendiente' ? vecesPendiente(db, l.id) + 1 : 0
  db.prepare('INSERT OR REPLACE INTO libroteca_intentos (libro, titulo, estado, fuente, link, motivo, en, pendientes) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(l.id, l.titulo, estado, x.fuente ?? null, x.link ?? null, x.motivo ?? null, ahora, pendientes)
}

export type Resultado = { id: string; titulo: string; subido: boolean; link?: string | null; fuente?: string; licencia?: string; ficha?: string; nota?: string; motivo?: string; alternativas?: string[] }

/** Un libro: busca en las fuentes legítimas, baja, verifica y (si subir) lo sube a la carpeta. */
export async function conseguirLibro(db: Db, l: Libro, carpeta: string, o: { subir?: boolean; ahora?: number } = {}): Promise<Resultado> {
  const ahora = o.ahora ?? Date.now()
  asegurarIntentos(db)
  const cand: Candidato[] = []
  const otros: string[] = []
  const motivos: string[] = []
  const callaron: string[] = []
  const respondieron: string[] = []
  for (const f of FUENTES) {
    try { const r = await f.buscar(l); cand.push(...r.cand); otros.push(...r.otros); respondieron.push(f.nombre) } catch (e) {
      if (e instanceof FuenteSinRespuesta) callaron.push(f.nombre)
      motivos.push(e instanceof Error ? e.message : String(e))
    }
    if (cand.length >= 3) break
  }
  for (const c of cand.slice(0, 4)) {
    try {
      const bin = await bajarPdf(c)
      const v = await verificarPdf(bin, l)
      if (!v.ok) { motivos.push(`${c.fuente}: ${v.motivo}`); continue }
      const base = { id: l.id, titulo: l.titulo, fuente: c.fuente, licencia: c.licencia, ficha: c.ficha, nota: `${v.nota}${v.paginas ? ` · ${v.paginas} páginas` : ''}` }
      if (o.subir === false) { anotar(db, l, 'encontrado', { fuente: c.fuente, link: c.ficha }, ahora); return { ...base, subido: false, motivo: 'encontrado y verificado; no se subió (solo buscar)' } }
      const { subirACarpeta } = await import('./google/drive.ts')
      const r = await subirACarpeta(db, { datos: bin, nombre: nombreCorrecto(l), mime: 'application/pdf', carpeta, descripcion: `${l.titulo}${l.autor ? ` — ${l.autor}` : ''}${l.anio ? ` (${l.anio})` : ''}\nFuente: ${c.fuente} · ${c.licencia}\n${c.ficha}` })
      anotar(db, l, 'subido', { fuente: c.fuente, link: r.link }, ahora)
      return { ...base, subido: true, link: r.link }
    } catch (e) {
      if ((e as { sinPermiso?: boolean }).sinPermiso) throw e
      motivos.push(`${c.fuente}: ${e instanceof Error ? e.message : String(e)}`)
    }
  }
  const obra = anioDeObra(l.anio)
  // Fragua #437: si alguna fuente no respondió, no se dice «no hay»: se dice dónde no está y quién no contestó, y queda
  // pendiente (la próxima tanda lo vuelve a buscar).
  // Tres pasadas sin respuesta de las mismas casas: se da por no conseguido (con quién nunca contestó), para no girar
  // para siempre.
  const pendiente = !cand.length && callaron.length > 0 && vecesPendiente(db, l.id) + 1 < MAX_PENDIENTE
  const derechos = obra != null && obra >= 1930 ? ` · es de ${obra}: con derechos vigentes, solo se consigue si la editorial lo publicó en acceso abierto` : ''
  const motivo = cand.length ? `ninguna edición pasó la verificación (${motivos.join(' · ')})`
    : pendiente ? `no está en ${respondieron.join(', ') || 'ninguna de las que respondieron'}; no respondieron ${callaron.join(', ')}: queda pendiente para la próxima tanda${derechos}`
    : `no hay edición legítima en PDF en ${respondieron.join(', ') || 'las fuentes'}${callaron.length ? ` (${callaron.join(', ')} no respondieron en ${MAX_PENDIENTE} pasadas)` : ''}${derechos}${motivos.length && !callaron.length ? ` · ${motivos.join(' · ')}` : ''}`
  anotar(db, l, pendiente ? 'pendiente' : 'no subido', { motivo }, ahora)
  return { id: l.id, titulo: l.titulo, subido: false, motivo, ...(otros.length ? { alternativas: otros.slice(0, 3) } : {}) }
}

const DIAS_SIN_REPETIR = 14

/**
 * Una tanda (Fragua #434 y #436): los que faltan según el cruce (o los IDs que pida), de a uno, hasta «lote». Lo que ya
 * se buscó sin suerte (o se subió, por si Drive tarda en listarlo) en las últimas dos semanas no se vuelve a buscar salvo
 * que lo pida (reintentar o por ID). Si
 * Google no deja escribir en la carpeta, se corta ahí y se dice qué permiso falta.
 */
export async function conseguirLibros(db: Db, o: { planilla?: string | null; carpeta?: string | null; ids?: string[] | null; lote?: number | null; reintentar?: boolean; subir?: boolean } = {}, ahora = Date.now()) {
  const subir = o.subir !== false
  if (subir) {
    const { confirmarDriveCompleto } = await import('./google/oauth.ts')
    const drive = await confirmarDriveCompleto(db)
    if (!drive.ok) throw Object.assign(new Error(`Para subir a la Libroteca hace falta el permiso completo de Drive: la carpeta la creaste vos y con el permiso actual Deprocast solo escribe en lo suyo. Perfil → Google → «Drive completo» (se suma a lo que ya diste, sin desconectar nada). Mientras tanto puedo buscar y verificar sin subir (subir: false). (${drive.motivo})`), { sinPermiso: true })
  }
  const { cruce, dir } = await cruceCompleto(db, o)
  asegurarIntentos(db)
  const pedidos = (o.ids ?? []).map(idDeCelda).filter((x): x is string => !!x)
  const recientes = new Set((db.prepare(`SELECT libro FROM libroteca_intentos WHERE estado IN ('no subido', 'subido') AND en > ?`).all(ahora - DIAS_SIN_REPETIR * 86_400_000) as { libro: string }[]).map((r) => r.libro))
  const enCarpeta = new Set(cruce.filas.filter((f) => f.estado !== 'falta').map((f) => f.id))
  // Primero lo que nunca se buscó; lo pendiente (una fuente no respondió), del intento más viejo al más nuevo.
  const ultimo = new Map((db.prepare('SELECT libro, en FROM libroteca_intentos').all() as { libro: string; en: number }[]).map((r) => [r.libro, r.en]))
  const candidatos = pedidos.length
    ? cruce.filas.filter((f) => pedidos.includes(f.id))
    : cruce.filas.filter((f) => f.estado === 'falta' && (o.reintentar || !recientes.has(f.id))).sort((a, b) => (ultimo.get(a.id) ?? 0) - (ultimo.get(b.id) ?? 0))
  const lote = Math.max(1, Math.min(20, Number(o.lote) || 5))
  const tanda: Resultado[] = []
  let corte: string | null = null
  for (const f of candidatos.slice(0, lote)) {
    if (enCarpeta.has(f.id)) { tanda.push({ id: f.id, titulo: f.titulo, subido: false, motivo: 'ya estaba en la carpeta', link: f.archivos[0]?.link ?? null }); continue }
    try { tanda.push(await conseguirLibro(db, f, dir.id, { subir, ahora })) } catch (e) { corte = e instanceof Error ? e.message : String(e); break }
  }
  const faltaban = cruce.filas.filter((f) => f.estado === 'falta').length
  const subidos = tanda.filter((t) => t.subido).length
  return {
    tanda,
    subidos,
    no_subidos: tanda.filter((t) => !t.subido).length,
    quedan: pedidos.length ? 0 : Math.max(0, candidatos.length - tanda.length),
    faltaban,
    sin_repetir: pedidos.length || o.reintentar ? 0 : cruce.filas.filter((f) => f.estado === 'falta' && recientes.has(f.id)).length,
    carpeta: dir.link,
    ...(corte ? { cortado: corte } : {}),
  }
}

/** Lo que ya se intentó, para la pantalla o el chat: los subidos y los no subidos con su motivo. */
export function intentosLibroteca(db: Db, limite = 50) {
  asegurarIntentos(db)
  return db.prepare('SELECT libro AS id, titulo, estado, fuente, link, motivo, en FROM libroteca_intentos ORDER BY en DESC LIMIT ?').all(limite)
}

// ─── la Libroteca al corpus (Fragua #434) ───────────────────────────────
//
// Lo que está en la carpeta entra al corpus como INVESTIGACIÓN (lo escribió otro: no es su voz ni le enseña a
// Mastropiero a hablar como él). Cada libro entra con una ficha (título, autor, año, eje, link) y su texto en tramos,
// sin pasar por la pipeline del modelo: se busca por palabras y por significado (los vectores se calculan solos) y no
// genera quántomos a su nombre. Después, una sola pregunta al modelo por tanda relaciona cada libro con sus proyectos
// (las entidades de tipo proyecto): el libro aparece en el espacio de ese proyecto.

const FUENTE_LIBROTECA = 'libroteca'
const TRAMO = 12_000
const MAX_TRAMOS = 40
const MAX_BAJAR = 80 * 1024 * 1024
const MIN_TEXTO = 2_000

function asegurarIngesta(db: Db) {
  db.exec(`CREATE TABLE IF NOT EXISTS libroteca_ingesta (archivo TEXT PRIMARY KEY, libro TEXT NOT NULL, titulo TEXT, tramos INTEGER NOT NULL, proyectos TEXT, por_que TEXT, nota TEXT, en INTEGER NOT NULL)`)
}

/** El texto en tramos de ~12.000 caracteres, cortados en un párrafo (o una oración) y no en mitad de una palabra. */
export function partirEnTramos(texto: string, largo = TRAMO, max = MAX_TRAMOS): string[] {
  const out: string[] = []
  let i = 0
  while (i < texto.length && out.length < max) {
    let fin = Math.min(texto.length, i + largo)
    if (fin < texto.length) {
      const ventana = texto.slice(i + Math.floor(largo * 0.6), fin)
      const corte = [ventana.lastIndexOf('\n\n'), ventana.lastIndexOf('. '), ventana.lastIndexOf(' ')].find((x) => x > 0)
      if (corte != null) fin = i + Math.floor(largo * 0.6) + corte + 1
    }
    const t = texto.slice(i, fin).trim()
    if (t) out.push(t)
    i = fin
  }
  return out
}

type Bajado = { bin: Buffer | null; tam: number; mime: string; motivo?: string }
let bajarArchivo = async (db: Db, id: string): Promise<Bajado> => {
  const { llamarGoogle, llamarGoogleCrudo } = await import('./google/oauth.ts')
  const api = `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(id)}`
  const meta = await llamarGoogle<{ size?: string; mimeType?: string }>(db, `${api}?fields=size,mimeType`)
  const tam = Number(meta.size) || 0
  if (tam > MAX_BAJAR) return { bin: null, tam, mime: meta.mimeType ?? '', motivo: `pesa ${Math.round(tam / 1048576)} MB: entró solo la ficha` }
  return { bin: await llamarGoogleCrudo(db, `${api}?alt=media`), tam, mime: meta.mimeType ?? '' }
}
/** Para las pruebas: un Drive de mentira. */
export function _probarDriveLibroteca(f: typeof bajarArchivo) { bajarArchivo = f }

let preguntarModelo = async (db: Db, sistema: string, usuario: string): Promise<any> =>
  (await (await import('./modelo.ts')).pedirJson({ db, clase: 'mastropiero', agenteId: 'libroteca' }, sistema, usuario, { temperatura: 0.2, maxTokens: 3000 })).datos
/** Para las pruebas: un modelo de mentira. */
export function _probarModeloLibroteca(f: typeof preguntarModelo) { preguntarModelo = f }

async function textoDelArchivo(a: ArchivoLib, b: Bajado): Promise<string> {
  if (!b.bin) return ''
  const { textoDePdfCediendo } = await import('./cargas/pdf.ts')
  if (b.mime === 'application/pdf' || /\.pdf$/i.test(a.nombre) || b.bin.subarray(0, 5).toString('latin1') === '%PDF-') return textoDePdfCediendo(b.bin, TRAMO * MAX_TRAMOS)
  if (/^text\//.test(b.mime) || /\.(txt|md)$/i.test(a.nombre)) return b.bin.toString('utf8')
  return ''
}

type Ingerido = { id: string; titulo: string; archivo: string; tramos: number; nota: string; proyectos?: string[]; error?: string }

/** Un archivo de la carpeta, al corpus: la ficha y, si trae texto, el texto en tramos. */
async function ingerirArchivo(db: Db, l: Libro, a: ArchivoLib, ahora: number): Promise<Ingerido> {
  const { asegurarFuente, insertar } = await import('./corpus.ts')
  asegurarFuente(db, { id: FUENTE_LIBROTECA, nombre: 'Libroteca', nivel: 'investigacion', descripcion: 'Los libros de su Libroteca: fuente de investigación, no su voz.' })
  const b = await bajarArchivo(db, a.id)
  const texto = (await textoDelArchivo(a, b)).replace(/\u0000/g, '').trim()
  const tramos = texto.length >= MIN_TEXTO ? partirEnTramos(texto) : []
  const ids = idsDeNombre(a.nombre)
  const meta = { libro: l.id, ids, drive: a.id, anio: l.anio || null, eje: l.eje || null, archivo: a.nombre }
  const etiquetas = ['libroteca', ...(l.eje ? [plano(l.eje)] : [])]
  const nota = b.motivo ?? (tramos.length ? `${tramos.length} tramos${texto.length >= TRAMO * MAX_TRAMOS ? ' (el texto se cortó en los primeros 480.000 caracteres)' : ''}` : 'sin texto legible (escaneo o formato sin texto): entró solo la ficha')
  const parte = /\b(parte|part|vol(umen|ume)?|tomo|libro)\s*\d+/i.exec(tituloDeNombre(a.nombre))?.[0]
  insertar(db, {
    fuente: FUENTE_LIBROTECA, tipo: 'referencia', estado: 'disponible',
    titulo: `${l.id} · ${l.titulo}${parte ? ` (${parte})` : ''}`,
    contenido: [`${l.titulo}${l.autor ? ` — ${l.autor}` : ''}${l.anio ? ` (${l.anio})` : ''}`, l.eje ? `Eje: ${l.eje}` : '', `Libroteca ${ids.join(', ')} · ${a.nombre}`, a.link ? `Archivo: ${a.link}` : '', nota, tramos[0] ? `\n${tramos[0].slice(0, 1500)}` : ''].filter(Boolean).join('\n'),
    autor: l.autor || null, url: a.link, etiquetas, meta: { ...meta, ficha: true }, origenId: `libroteca:${a.id}`,
  }, ahora)
  tramos.forEach((t, i) => insertar(db, {
    fuente: FUENTE_LIBROTECA, tipo: 'materia', estado: 'disponible',
    titulo: `${l.id} · ${l.titulo}${parte ? ` (${parte})` : ''} · ${i + 1}/${tramos.length}`,
    contenido: t, autor: l.autor || null, url: a.link, etiquetas, meta: { ...meta, tramo: i + 1, de: tramos.length }, origenId: `libroteca:${a.id}:${i + 1}`,
  }, ahora))
  asegurarIngesta(db)
  db.prepare('INSERT OR REPLACE INTO libroteca_ingesta (archivo, libro, titulo, tramos, proyectos, por_que, nota, en) VALUES (?, ?, ?, ?, NULL, NULL, ?, ?)').run(a.id, l.id, l.titulo, tramos.length, nota, ahora)
  return { id: l.id, titulo: l.titulo, archivo: a.nombre, tramos: tramos.length, nota }
}

const SISTEMA_RELACION = `Relacionás libros de la biblioteca de investigación del operador con SUS proyectos. Recibís sus proyectos (id, nombre y de qué tratan) y una lista de libros (ID, título, autor, eje y el comienzo del texto).
Para cada libro, los proyectos a los que le sirve de verdad como material de investigación (0 a 3): solo si hay una relación concreta que puedas decir en una frase (el tema, el método, la época, el oficio). Si no sirve a ninguno, va vacío: no fuerces.
Forma: {"relaciones": [{"libro": "L###", "proyectos": [id, ...], "por_que": "una frase"}]}`

/** Relaciona esos libros (ya en el corpus) con sus proyectos: una pregunta al modelo por tanda. */
async function relacionarConProyectos(db: Db, libros: { archivo: string; libro: string; titulo: string; autor: string; eje: string; inicio: string }[], ahora: number): Promise<{ hechos: number; nota?: string }> {
  if (!libros.length) return { hechos: 0 }
  const { listarEntidades } = await import('./entidades.ts')
  const proyectos = listarEntidades(db, { tipo: 'proyecto', limite: 300 })
  if (!proyectos.length) return { hechos: 0, nota: 'todavía no hay proyectos cargados para relacionar' }
  const usuario = `PROYECTOS:\n${proyectos.map((p) => `${p.id} · ${p.nombre}${p.alias.length ? ` (${p.alias.join(', ')})` : ''}${p.notas ? ` — ${p.notas.replace(/\s+/g, ' ').slice(0, 220)}` : ''}`).join('\n')}\n\nLIBROS:\n${libros.map((l) => `${l.libro} · ${l.titulo}${l.autor ? ` — ${l.autor}` : ''}${l.eje ? ` · eje ${l.eje}` : ''}${l.inicio ? `\n   ${l.inicio.replace(/\s+/g, ' ').slice(0, 300)}` : ''}`).join('\n')}`
  let datos: any
  try { datos = await preguntarModelo(db, SISTEMA_RELACION, usuario) } catch (e) { return { hechos: 0, nota: `la relación con los proyectos quedó para la próxima tanda (${e instanceof Error ? e.message : String(e)})` } }
  const validos = new Map(proyectos.map((p) => [p.id, p.nombre]))
  asegurarIngesta(db)
  let hechos = 0
  for (const r of Array.isArray(datos?.relaciones) ? datos.relaciones : []) {
    const ids = [...new Set((Array.isArray(r?.proyectos) ? r.proyectos : []).map(Number).filter((x: number) => validos.has(x)))].slice(0, 3) as number[]
    for (const l of libros.filter((x) => x.libro === idDeCelda(r?.libro))) {
      db.prepare('UPDATE libroteca_ingesta SET proyectos = ?, por_que = ?, en = ? WHERE archivo = ?').run(JSON.stringify(ids), String(r?.por_que ?? '').slice(0, 400) || null, ahora, l.archivo)
      if (!ids.length) continue
      const piezas = db.prepare(`SELECT id, entidades FROM corpus WHERE fuente = ? AND json_extract(meta, '$.drive') = ?`).all(FUENTE_LIBROTECA, l.archivo) as { id: number; entidades: string | null }[]
      for (const p of piezas) {
        const ya: number[] = (() => { try { return JSON.parse(p.entidades ?? '[]') } catch { return [] } })()
        db.prepare('UPDATE corpus SET entidades = ? WHERE id = ?').run(JSON.stringify([...new Set([...ya, ...ids])]), p.id)
      }
      hechos++
    }
  }
  return { hechos }
}

const nombresDe = (db: Db, ids: string | null) => {
  try {
    const xs: number[] = JSON.parse(ids ?? '[]')
    return xs.map((id) => (db.prepare('SELECT nombre FROM entidades WHERE id = ?').get(id) as { nombre: string } | undefined)?.nombre).filter((x): x is string => !!x)
  } catch { return [] }
}

/**
 * La Libroteca al corpus, por tandas (5 archivos por defecto, hasta 20): lo que está en la carpeta y todavía no entró.
 * Al final de cada tanda, la relación con sus proyectos (y la de los que quedaron sin relacionar).
 */
export async function ingerirLibroteca(db: Db, o: { planilla?: string | null; carpeta?: string | null; ids?: string[] | null; lote?: number | null; relacionar?: boolean } = {}, ahora = Date.now()) {
  const { cruce } = await cruceCompleto(db, o)
  asegurarIngesta(db)
  const hechos = new Set((db.prepare('SELECT archivo FROM libroteca_ingesta').all() as { archivo: string }[]).map((r) => r.archivo))
  const pedidos = new Set((o.ids ?? []).map(idDeCelda).filter((x): x is string => !!x))
  const vistos = new Set<string>()
  const porHacer: { l: Libro; a: ArchivoLib }[] = []
  let enCarpeta = 0
  for (const f of cruce.filas) {
    if (pedidos.size && !pedidos.has(f.id)) continue
    for (const a of f.archivos) {
      if (vistos.has(a.id)) continue // un archivo con dos IDs («L312-L346 - …») entra una vez
      vistos.add(a.id)
      enCarpeta++
      if (!hechos.has(a.id)) porHacer.push({ l: f, a })
    }
  }
  const lote = Math.max(1, Math.min(20, Number(o.lote) || 5))
  const tanda: Ingerido[] = []
  for (const { l, a } of porHacer.slice(0, lote)) {
    try { tanda.push(await ingerirArchivo(db, l, a, ahora)) } catch (e) { tanda.push({ id: l.id, titulo: l.titulo, archivo: a.nombre, tramos: 0, nota: '', error: e instanceof Error ? e.message : String(e) }) }
  }
  let relacion: { hechos: number; nota?: string } = { hechos: 0 }
  if (o.relacionar !== false) {
    const sinRelacion = db.prepare('SELECT archivo, libro, titulo FROM libroteca_ingesta WHERE proyectos IS NULL ORDER BY en DESC LIMIT 40').all() as { archivo: string; libro: string; titulo: string }[]
    const libros = sinRelacion.map((r) => {
      const l = cruce.filas.find((f) => f.id === r.libro)
      const inicio = (db.prepare(`SELECT contenido FROM corpus WHERE origen_id = ?`).get(`libroteca:${r.archivo}:1`) as { contenido: string } | undefined)?.contenido ?? ''
      return { archivo: r.archivo, libro: r.libro, titulo: r.titulo, autor: l?.autor ?? '', eje: l?.eje ?? '', inicio }
    })
    relacion = await relacionarConProyectos(db, libros, ahora)
  }
  const fila = (archivo: string) => db.prepare('SELECT proyectos FROM libroteca_ingesta WHERE archivo = ?').get(archivo) as { proyectos: string | null } | undefined
  const salida = tanda.map((t) => {
    const a = porHacer.find((x) => x.a.nombre === t.archivo)?.a
    return { ...t, ...(a && !t.error ? { proyectos: nombresDe(db, fila(a.id)?.proyectos ?? null) } : {}) }
  })
  return {
    tanda: salida,
    ingeridos: tanda.filter((t) => !t.error).length,
    quedan: Math.max(0, porHacer.length - tanda.length),
    en_carpeta: enCarpeta,
    ya_estaban: enCarpeta - porHacer.length,
    relacionados: relacion.hechos,
    ...(relacion.nota ? { nota: relacion.nota } : {}),
  }
}

/** Lo que entró de la Libroteca y con qué proyectos quedó relacionado. */
export function ingestaLibroteca(db: Db, limite = 60) {
  asegurarIngesta(db)
  return (db.prepare('SELECT libro, titulo, tramos, proyectos, por_que, nota, en FROM libroteca_ingesta ORDER BY en DESC LIMIT ?').all(limite) as { libro: string; titulo: string; tramos: number; proyectos: string | null; por_que: string | null; nota: string | null; en: number }[])
    .map((r) => ({ id: r.libro, titulo: r.titulo, tramos: r.tramos, proyectos: r.proyectos == null ? null : nombresDe(db, r.proyectos), por_que: r.por_que, nota: r.nota }))
}
