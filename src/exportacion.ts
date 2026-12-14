/**
 * Exportación de estado: todo Deprocast en un solo JSON, como el respaldo de la 0.7.1 pero completo y reversible.
 * Lleva cada tabla de la base (filas como listas, con sus columnas), y opcionalmente los archivos (cargas, Taller,
 * bitácora de la liga) en base64. Importarlo en otra compu deja esa base igual a esta: mismo corpus, memoria,
 * misiones, runs, chats, agentes, ajustes y rutinas. No viaja el .env (las claves se copian a mano).
 *
 * El índice de búsqueda (FTS) no viaja: se reconstruye al importar. Lo cifrado de la bitácora viaja cifrado.
 */
import fs from 'node:fs'
import path from 'node:path'
import { execFile, execFileSync } from 'node:child_process'
import { migrar, resolverRuta, type Db } from './db.ts'
import { dirCargas } from './cargas/index.ts'
import { dirTaller } from './taller.ts'
import { respaldar } from './respaldo.ts'
import { aplicarCandidatas, pausarReglas } from './integridad.ts'

export const FORMATO = 'deprocast-estado'
export const VERSION = 1
/** Internas de SQLite y el índice FTS (se reconstruye). */
const SALTEAR = /^(sqlite_|corpus_fts)/

const dos = (n: number) => String(n).padStart(2, '0')
const marca = (ms: number) => { const d = new Date(ms); return `${d.getFullYear()}${dos(d.getMonth() + 1)}${dos(d.getDate())}-${dos(d.getHours())}${dos(d.getMinutes())}${dos(d.getSeconds())}` }

export function tablasDe(db: Db): string[] {
  return (db.prepare(`SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name`).all() as { name: string }[]).map((t) => t.name).filter((n) => !SALTEAR.test(n))
}
const columnas = (db: Db, t: string) => (db.prepare(`PRAGMA table_info("${t}")`).all() as { name: string }[]).map((c) => c.name)
const contar = (db: Db, t: string) => (db.prepare(`SELECT COUNT(*) AS n FROM "${t}"`).get() as { n: number }).n

/** Los BLOB (vectores) viajan como {"$b64": "..."}. */
const aJson = (v: unknown) => (v instanceof Uint8Array ? { $b64: Buffer.from(v).toString('base64') } : v)
const deJson = (v: any) => (v && typeof v === 'object' && typeof v.$b64 === 'string' ? Buffer.from(v.$b64, 'base64') : v)

type VersionApp = { version: string | null; commit: string | null }
let versionVista: VersionApp | null = null
const versionDePackage = (): string | null => { try { return JSON.parse(fs.readFileSync(path.join(process.cwd(), 'package.json'), 'utf8')).version ?? null } catch { return null } }
/** La versión y el commit (el del entorno; si no está, git, una vez: lanzarlo traba cientos de ms en Windows). */
function versionApp(): VersionApp {
  if (versionVista) return versionVista
  let commit = process.env.MASTRO_COMMIT?.trim().slice(0, 7) || null
  if (!commit) try { commit = execFileSync('git', ['rev-parse', '--short', 'HEAD'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 2000 }).trim() || null } catch { /* sin git */ }
  return (versionVista = { version: versionDePackage(), commit })
}
/** Lo mismo sin trabar (para el servidor): git corre aparte. */
async function versionAppSinTrabar(): Promise<VersionApp> {
  if (versionVista) return versionVista
  let commit = process.env.MASTRO_COMMIT?.trim().slice(0, 7) || null
  if (!commit) commit = await new Promise<string | null>((ok) => execFile('git', ['rev-parse', '--short', 'HEAD'], { encoding: 'utf8', timeout: 2000 }, (e, out) => ok(e ? null : String(out).trim() || null)))
  return (versionVista = { version: versionDePackage(), commit })
}

/** Las carpetas de archivos que viajan con la base: [carpeta, prefijo]. */
const carpetasDeArchivos = (): [string, string][] => [[dirCargas(), 'cargas/'], [dirTaller(), 'taller/']]
const rutaBitacora = () => path.resolve(process.env.MASTRO_BITACORA ?? path.join(process.cwd(), 'data', 'bitacora.md'))

/** Los archivos que acompañan a la base: { ruta relativa → ruta en disco }. */
function archivosDe(): Map<string, string> {
  const out = new Map<string, string>()
  const recorrer = (base: string, prefijo: string) => {
    if (!fs.existsSync(base)) return
    for (const e of fs.readdirSync(base, { withFileTypes: true })) {
      const abs = path.join(base, e.name)
      if (e.isDirectory()) recorrer(abs, `${prefijo}${e.name}/`)
      else if (e.isFile()) out.set(`${prefijo}${e.name}`, abs)
    }
  }
  for (const [base, prefijo] of carpetasDeArchivos()) recorrer(base, prefijo)
  const bit = rutaBitacora()
  if (fs.existsSync(bit)) out.set('bitacora.md', bit)
  return out
}

/** Cuántos archivos viajarían y cuánto pesan en disco, sin trabar (para decirlo antes de exportar). */
async function pesoDeArchivos(): Promise<{ n: number; bytes: number }> {
  let n = 0
  let bytes = 0
  const recorrer = async (base: string): Promise<void> => {
    let es: fs.Dirent[]
    try { es = await fs.promises.readdir(base, { withFileTypes: true }) } catch { return }
    for (const e of es) {
      const abs = path.join(base, e.name)
      if (e.isDirectory()) await recorrer(abs)
      else if (e.isFile()) try { bytes += (await fs.promises.stat(abs)).size; n++ } catch { /* se fue */ }
    }
  }
  for (const [base] of carpetasDeArchivos()) await recorrer(base)
  try { bytes += (await fs.promises.stat(rutaBitacora())).size; n++ } catch { /* sin bitácora */ }
  return { n, bytes }
}

/**
 * Cuánto pesa la base en el JSON, a ojo: lo usado de la base por 0,85 (medido: entre 0,70 y 0,97, según cuánto
 * pesen los vectores y el índice, que no viaja).
 */
function pesoDeLaBase(db: Db): number {
  const n = (q: string) => Number(Object.values((db.prepare(q).get() ?? {}) as Record<string, unknown>)[0] ?? 0)
  return Math.max(0, Math.round((n('PRAGMA page_count') - n('PRAGMA freelist_count')) * n('PRAGMA page_size') * 0.85))
}
/** Lo que pesa un archivo en base64 dentro del JSON. */
const enBase64 = (bytes: number) => Math.ceil(bytes / 3) * 4

/** La carpeta donde quedan las exportaciones (al lado de la base). */
const dirExportaciones = (destino?: string) => path.resolve(destino ?? path.join(path.dirname(resolverRuta()), 'exportaciones'))

export type Manifiesto = { format: string; version: number; app: { version: string | null; commit: string | null }; exported_at: string; include_files: boolean; counts: Record<string, number>; files: number; bytes_files: number }

/** Cada cuánto se cede el turno al exportar desde el servidor (Fragua #324: nada traba más de 200 ms). */
const TURNO_MS = 25
/** De a cuánto se pasan los archivos a base64 (múltiplo de 3: los pedazos se pegan sin relleno en el medio). */
const PEDAZO = 3 * 256 * 1024

/**
 * Los pasos de la exportación: escribe el JSON de a pedazos y para (yield) cada tanto, para que quien la corre pueda
 * ceder el turno. La base puede ser grande y los archivos más. Queda en data/exportaciones/.
 */
function* pasosDeExportar(db: Db, o: { archivos?: boolean; destino?: string; ahora?: number }, app: VersionApp): Generator<number, { ruta: string; bytes: number; manifiesto: Manifiesto }> {
  const ahora = o.ahora ?? Date.now()
  const dir = dirExportaciones(o.destino)
  fs.mkdirSync(dir, { recursive: true })
  // Lo que dejó a medias una exportación cortada (un reinicio, el disco lleno) no sirve: se borra.
  for (const n of fs.readdirSync(dir)) if (n.endsWith('.parcial')) try { fs.unlinkSync(path.join(dir, n)) } catch { /* en uso */ }
  const ruta = path.join(dir, `deprocast-estado-${marca(ahora)}${o.archivos === false ? '-sin-archivos' : ''}.json`)
  const tablas = tablasDe(db)
  const archivos = o.archivos === false ? new Map<string, string>() : archivosDe()
  yield 0
  const counts: Record<string, number> = {}
  for (const t of tablas) { counts[t] = contar(db, t); yield 0 }
  let bytesArchivos = 0
  for (const a of archivos.values()) bytesArchivos += fs.statSync(a).size
  // El avance (0 a 1): las filas pesan lo que pesaría la base y los archivos lo que pesan en base64.
  const filasTotal = Object.values(counts).reduce((a, b) => a + b, 0) || 1
  const pesoBase = pesoDeLaBase(db) || 1
  const total = pesoBase + enBase64(bytesArchivos)
  let filas = 0
  let leidosArchivos = 0
  const avance = () => Math.min(0.99, ((Math.min(filas, filasTotal) / filasTotal) * pesoBase + enBase64(leidosArchivos)) / total)
  const manifiesto: Manifiesto = {
    format: FORMATO, version: VERSION, app, exported_at: new Date(ahora).toISOString(), include_files: o.archivos !== false,
    counts, files: archivos.size, bytes_files: bytesArchivos,
  }
  yield 0
  const parcial = `${ruta}.parcial`
  const fd = fs.openSync(parcial, 'w')
  const w = (s: string) => fs.writeSync(fd, s)
  let completa = false
  try {
    const { counts: _, ...cabecera } = manifiesto
    w(`{${JSON.stringify(cabecera).slice(1, -1)},\n"purpose":"Estado completo de Deprocast 1.0 / Mastropiero para retomar en otra compu.",\n"counts":${JSON.stringify(manifiesto.counts)},\n"tables":{`)
    for (const [i, t] of tablas.entries()) {
      const cols = columnas(db, t)
      w(`${i ? ',' : ''}\n${JSON.stringify(t)}:{"columns":${JSON.stringify(cols)},"rows":[`)
      let n = 0
      for (const fila of db.prepare(`SELECT * FROM "${t}"`).iterate() as Iterable<Record<string, unknown>>) {
        w(`${n++ ? ',' : ''}\n${JSON.stringify(cols.map((c) => aJson(fila[c])))}`)
        filas++
        if (n % 200 === 0) yield avance()
      }
      w(']}')
      yield avance()
    }
    w('\n},\n"files":{')
    let k = 0
    const buf = Buffer.alloc(PEDAZO)
    for (const [rel, abs] of archivos) {
      w(`${k++ ? ',' : ''}\n${JSON.stringify(rel)}:"`)
      const fa = fs.openSync(abs, 'r')
      try {
        let leidos: number
        while ((leidos = fs.readSync(fa, buf, 0, PEDAZO, null)) > 0) { w(buf.subarray(0, leidos).toString('base64')); leidosArchivos += leidos; yield avance() }
      } finally { fs.closeSync(fa) }
      w('"')
    }
    w('\n}}\n')
    completa = true
  } finally {
    fs.closeSync(fd)
    if (!completa) try { fs.unlinkSync(parcial) } catch { /* ya no está */ }
  }
  fs.renameSync(parcial, ruta)
  return { ruta, bytes: fs.statSync(ruta).size, manifiesto }
}

/** La exportación de una (el CLI y las pruebas). */
export function exportarEstado(db: Db, o: { archivos?: boolean; destino?: string; ahora?: number } = {}): { ruta: string; bytes: number; manifiesto: Manifiesto } {
  const g = pasosDeExportar(db, o, versionApp())
  let x = g.next()
  while (!x.done) x = g.next()
  return x.value
}

type Exportada = { ruta: string; bytes: number; manifiesto: Manifiesto }
let exportando: { clave: string; p: Promise<Exportada> } | null = null
/** Por dónde va la exportación en marcha (0 a 1). */
let avanceExportando = 0
/**
 * La exportación desde el servidor (Fragua #324): los mismos pasos, cediendo el turno cada 25 ms (antes trababa 26–31 s
 * todo lo demás). Si ya hay una igual en marcha, se espera esa; si es otra (con o sin archivos), arranca al terminar.
 */
export function exportarEstadoDeAPoco(db: Db, o: { archivos?: boolean; destino?: string; ahora?: number } = {}): Promise<Exportada> {
  const clave = `${o.archivos !== false}|${dirExportaciones(o.destino)}`
  if (exportando?.clave === clave) return exportando.p
  if (exportando) return exportando.p.catch(() => {}).then(() => exportarEstadoDeAPoco(db, o))
  avanceExportando = 0
  const p: Promise<Exportada> = (async () => {
    const g = pasosDeExportar(db, o, await versionAppSinTrabar())
    let t = performance.now()
    let x = g.next()
    while (!x.done) {
      avanceExportando = x.value
      if (performance.now() - t > TURNO_MS) { await new Promise<void>((ok) => setImmediate(ok)); t = performance.now() }
      x = g.next()
    }
    return x.value
  })().finally(() => { if (exportando?.p === p) exportando = null })
  exportando = { clave, p }
  return p
}

/** La exportación que se arma de fondo para bajarla después (la pantalla pregunta cómo va). */
export type Armado = { estado: 'armando' | 'lista' | 'error'; archivos: boolean; avance: number; desde: number; nombre?: string; bytes?: number; error?: string }
let armado: Armado | null = null

/**
 * Arma la exportación de fondo y contesta enseguida: bajarla es otro pedido, con el archivo ya hecho (y su peso). Así
 * nadie espera minutos con la conexión abierta y muda, que la nube corta.
 */
export function armarExportacion(db: Db, o: { archivos?: boolean; destino?: string } = {}): Armado {
  if (armado?.estado === 'armando') return estadoDelArmado()!
  const a: Armado = { estado: 'armando', archivos: o.archivos !== false, avance: 0, desde: Date.now() }
  armado = a
  exportarEstadoDeAPoco(db, o).then(
    (r) => Object.assign(a, { estado: 'lista', avance: 1, nombre: path.basename(r.ruta), bytes: r.bytes }),
    (e) => {
      const err = e as NodeJS.ErrnoException
      Object.assign(a, { estado: 'error', error: err?.code === 'ENOSPC' ? 'No hay lugar en el disco para armarla' : err instanceof Error ? err.message : String(e) })
    },
  )
  return estadoDelArmado()!
}
const estadoDelArmado = (): Armado | null => (armado ? { ...armado, avance: armado.estado === 'armando' ? avanceExportando : armado.avance } : null)

export type Ultima = { nombre: string; bytes: number; fecha: number; archivos: boolean }
/** La última exportación que quedó en la carpeta (para bajarla de nuevo sin rearmarla). */
async function ultimaExportacion(dir: string): Promise<Ultima | null> {
  let nombres: string[]
  try { nombres = (await fs.promises.readdir(dir)).filter((n) => /^deprocast-estado-[\w-]+\.json$/.test(n)) } catch { return null }
  let mejor: { nombre: string; st: fs.Stats } | null = null
  for (const nombre of nombres) {
    try { const st = await fs.promises.stat(path.join(dir, nombre)); if (!mejor || st.mtimeMs > mejor.st.mtimeMs) mejor = { nombre, st } } catch { /* se fue */ }
  }
  if (!mejor) return null
  let cabeza = ''
  try {
    const fh = await fs.promises.open(path.join(dir, mejor.nombre), 'r')
    try { const b = Buffer.alloc(2048); const { bytesRead } = await fh.read(b, 0, b.length, 0); cabeza = b.subarray(0, bytesRead).toString('utf8') } finally { await fh.close() }
  } catch { /* sin cabecera */ }
  return { nombre: mejor.nombre, bytes: mejor.st.size, fecha: Math.round(mejor.st.mtimeMs), archivos: /"include_files":true/.test(cabeza) }
}

/**
 * Lo que la pantalla muestra antes de exportar: cuánto pesaría (la base a ojo, los archivos medidos), la que se está
 * armando y la última que quedó lista.
 */
export async function estadoExportacion(db: Db, o: { destino?: string } = {}) {
  const archivos = await pesoDeArchivos()
  return {
    peso: { base: pesoDeLaBase(db), archivos: enBase64(archivos.bytes), n_archivos: archivos.n },
    armado: estadoDelArmado(),
    ultima: await ultimaExportacion(dirExportaciones(o.destino)),
  }
}

/** La ruta en disco de una exportación por su nombre (solo las de la carpeta), o null. */
export function rutaDeExportacion(nombre: string, o: { destino?: string } = {}): string | null {
  if (!/^deprocast-estado-[\w-]+\.json$/.test(nombre)) return null
  const ruta = path.join(dirExportaciones(o.destino), nombre)
  return fs.existsSync(ruta) ? ruta : null
}

export function leerExportacion(texto: string): { datos: any; manifiesto: Omit<Manifiesto, 'files' | 'bytes_files'> & { files: number } } {
  let datos: any
  try { datos = JSON.parse(texto) } catch { throw new Error('No es un JSON válido') }
  if (datos?.format !== FORMATO) throw new Error(`No es una exportación de estado de Deprocast (formato «${datos?.format ?? '?'}»). Para el respaldo de la 0.7 usá Corpus → Ingerir.`)
  if (Number(datos.version) > VERSION) throw new Error(`La exportación es de una versión más nueva (${datos.version}); actualizá este Deprocast primero (git pull).`)
  return { datos, manifiesto: { format: datos.format, version: datos.version, app: datos.app ?? {}, exported_at: datos.exported_at, include_files: !!datos.include_files, counts: datos.counts ?? {}, files: Object.keys(datos.files ?? {}).length } }
}

const tieneDatos = (db: Db) => ['corpus', 'mensajes', 'memoria', 'misiones'].some((t) => { try { return contar(db, t) > 0 } catch { return false } })

type ResultadoImportacion = { tablas: number; filas: number; archivos: number; respaldo: string | null; manifiesto: ReturnType<typeof leerExportacion>['manifiesto'] }

/** Con datos, importar pide confirmar y deja un respaldo antes. */
function respaldarAntes(db: Db, o: { forzar?: boolean }, ahora: number): string | null {
  if (tieneDatos(db) && !o.forzar) throw new Error('Esta base ya tiene datos: importar los reemplaza. Confirmá (forzar) y antes guardo un respaldo.')
  return tieneDatos(db) ? respaldar(db, { ahora }).carpeta : null
}

/** El que inserta las filas de una tabla exportada (solo las columnas que esta base tiene), o null si no hay dónde. */
function insertadorDe(db: Db, t: string, cols: string[]): ((fila: unknown[]) => void) | null {
  if (SALTEAR.test(t) || !tablasDe(db).includes(t)) return null
  const aca = new Set(columnas(db, t))
  const idx = cols.map((c, i) => [c, i] as const).filter(([c]) => aca.has(c))
  if (!idx.length) return null
  const ins = db.prepare(`INSERT OR REPLACE INTO "${t}" (${idx.map(([c]) => `"${c}"`).join(', ')}) VALUES (${idx.map(() => '?').join(', ')})`)
  return (fila) => void ins.run(...(idx.map(([, i]) => deJson(fila[i])) as any[]))
}

/** Lo de fábrica que falte, el índice, y lo que era de la otra compu (rutas de las cargas, forjas a medio camino). */
function cerrarImportacion(db: Db, ahora: number) {
  migrar(db)
  // Las reglas de integridad (pausadas para cargar en cualquier orden) vuelven, arreglando lo que traiga roto.
  void aplicarCandidatas(db).catch((e) => console.error('  integridad tras importar:', e instanceof Error ? e.message : e))
  db.exec(`INSERT INTO corpus_fts(corpus_fts) VALUES ('rebuild')`)
  const upd = db.prepare('UPDATE cargas SET ruta = ? WHERE id = ?')
  for (const c of db.prepare('SELECT id, ruta FROM cargas WHERE ruta IS NOT NULL').all() as { id: number; ruta: string }[]) upd.run(path.join(dirCargas(), path.basename(c.ruta.replace(/\\/g, '/'))), c.id)
  db.prepare(`UPDATE fragua SET estado = 'descartada', salida = COALESCE(salida, '') || '\n(la rama quedó en la otra compu)', resuelta_en = ? WHERE estado IN ('haciendo', 'lista', 'rota')`).run(ahora)
}

/** Un archivo exportado a su carpeta de esta compu (lo que ya está igual, no se toca). false si no es de acá. */
function guardarArchivo(rel: string, buf: Buffer): boolean {
  const limpio = path.normalize(rel).replace(/^([/\\])+/, '')
  if (limpio.startsWith('..')) return false
  const [raiz, ...resto] = limpio.split(/[/\\]/)
  const destino = raiz === 'cargas' ? path.join(dirCargas(), ...resto)
    : raiz === 'taller' ? path.join(dirTaller(), ...resto)
      : raiz === 'bitacora.md' ? path.resolve(process.env.MASTRO_BITACORA ?? path.join(process.cwd(), 'data', 'bitacora.md'))
        : null
  if (!destino) return false
  fs.mkdirSync(path.dirname(destino), { recursive: true })
  if (!fs.existsSync(destino) || fs.statSync(destino).size !== buf.length) fs.writeFileSync(destino, buf)
  return true
}

/**
 * Reemplaza el estado de esta base por el de la exportación. Si esta base ya tiene datos, pide `forzar` y antes
 * guarda un respaldo (carpeta en data/respaldos/). Las tablas que la exportación no trae quedan vacías, salvo lo de
 * fábrica (rutinas, ajustes, fuentes, plantillas), que se vuelve a sembrar.
 */
export function importarEstado(db: Db, texto: string, o: { forzar?: boolean; ahora?: number } = {}): ResultadoImportacion {
  const ahora = o.ahora ?? Date.now()
  const { datos, manifiesto } = leerExportacion(texto)
  const respaldo = respaldarAntes(db, o, ahora)

  const exp: Record<string, { columns: string[]; rows: unknown[][] }> = datos.tables ?? {}
  let filas = 0
  let tablas = 0
  db.exec('PRAGMA foreign_keys = OFF')
  db.exec('BEGIN')
  try {
    pausarReglas(db) // las reglas de integridad vuelven en cerrarImportacion
    for (const t of tablasDe(db)) db.exec(`DELETE FROM "${t}"`)
    for (const [t, e] of Object.entries(exp)) {
      const ins = e?.rows?.length ? insertadorDe(db, t, e.columns) : null
      if (!ins) continue
      for (const r of e.rows) { ins(r); filas++ }
      tablas++
    }
    db.exec('COMMIT')
  } catch (err) {
    db.exec('ROLLBACK')
    throw err
  } finally {
    db.exec('PRAGMA foreign_keys = ON')
  }
  cerrarImportacion(db, ahora)
  let archivos = 0
  for (const [rel, b64] of Object.entries<string>(datos.files ?? {})) if (guardarArchivo(rel, Buffer.from(b64, 'base64'))) archivos++
  return { tablas, filas, archivos, respaldo, manifiesto }
}

/** Las líneas de un archivo, cortando solo en \n (readline también corta en los separadores Unicode que JSON deja crudos). */
export async function* lineasDe(ruta: string): AsyncGenerator<string> {
  let resto: string[] = [] // una línea larga (un audio en base64) se junta una sola vez, no en cada pedazo
  for await (const pedazo of fs.createReadStream(ruta, { encoding: 'utf8', highWaterMark: 1 << 20 }) as AsyncIterable<string>) {
    if (!pedazo.includes('\n')) { resto.push(pedazo); continue }
    const partes = pedazo.split('\n')
    resto.push(partes[0])
    yield resto.join('')
    yield* partes.slice(1, -1)
    resto = [partes[partes.length - 1]]
  }
  if (resto.join('')) yield resto.join('')
}

const INICIO_TABLA = /^("(?:[^"\\]|\\.)*"):\{"columns":(\[.*\]),"rows":\[(\]\})?$/
const INICIO_ARCHIVO = /^("(?:[^"\\]|\\.)*"):"/

/**
 * Lo mismo que importarEstado, pero leyendo el archivo de a líneas: no carga la exportación entera en memoria (un
 * respaldo con audios pesa cientos de MB). Se apoya en cómo la escribe exportarEstado: una fila o un archivo por línea.
 */
export async function importarEstadoArchivo(db: Db, ruta: string, o: { forzar?: boolean; ahora?: number; alAvanzar?: (leidos: number, total: number) => void } = {}): Promise<ResultadoImportacion> {
  const ahora = o.ahora ?? Date.now()
  const total = fs.statSync(ruta).size
  const lineas = lineasDe(ruta)
  const cortada = () => new Error('La exportación está cortada o no tiene el formato de Deprocast')
  let etapa: 'cabecera' | 'tablas' | 'archivos' | 'fin' = 'cabecera'
  let cabecera = ''
  let manifiesto: ResultadoImportacion['manifiesto'] | null = null
  let respaldo: string | null = null
  let filas = 0
  let archivos = 0
  const conFilas = new Set<string>()
  let tabla = ''
  let insertar: ((fila: unknown[]) => void) | null = null
  let abierta = false
  let leidos = 0
  try {
    for await (const cruda of lineas) {
      leidos += cruda.length + 1
      const linea = cruda.endsWith(',') ? cruda.slice(0, -1) : cruda
      if (etapa === 'cabecera') {
        cabecera += `${cruda}\n`
        if (cruda === '"tables":{') {
          manifiesto = leerExportacion(`${cabecera}}}`).manifiesto
          respaldo = respaldarAntes(db, o, ahora)
          db.exec('PRAGMA foreign_keys = OFF')
          db.exec('BEGIN')
          abierta = true
          pausarReglas(db) // las reglas de integridad vuelven en cerrarImportacion
          for (const t of tablasDe(db)) db.exec(`DELETE FROM "${t}"`)
          etapa = 'tablas'
        } else if (cabecera.length > 4 * 1024 * 1024) throw cortada()
      } else if (etapa === 'tablas') {
        if (linea === '}') {
          db.exec('COMMIT')
          abierta = false
          db.exec('PRAGMA foreign_keys = ON')
          cerrarImportacion(db, ahora)
          etapa = 'archivos'
        } else if (linea.startsWith('[')) {
          let fila: unknown[]
          try { fila = JSON.parse(linea) } catch { fila = JSON.parse(linea.slice(0, -2)) } // la última fila trae el «]}» de la tabla
          if (insertar) { insertar(fila); filas++; conFilas.add(tabla) }
        } else {
          const m = INICIO_TABLA.exec(linea)
          if (!m) throw cortada()
          tabla = JSON.parse(m[1])
          insertar = m[3] ? null : insertadorDe(db, tabla, JSON.parse(m[2]))
        }
      } else if (etapa === 'archivos') {
        if (linea === '"files":{') continue
        if (linea === '}}') { etapa = 'fin'; continue }
        const m = INICIO_ARCHIVO.exec(linea)
        if (!m || !linea.endsWith('"')) throw cortada()
        if (guardarArchivo(JSON.parse(m[1]), Buffer.from(linea.slice(m[0].length, -1), 'base64'))) archivos++
      }
      o.alAvanzar?.(Math.min(leidos, total), total)
    }
    if (etapa !== 'fin') throw cortada()
    o.alAvanzar?.(total, total)
  } catch (err) {
    if (abierta) {
      db.exec('ROLLBACK')
      db.exec('PRAGMA foreign_keys = ON')
    }
    if (etapa === 'cabecera' && !(err instanceof Error && /exportación|versión/.test(err.message))) throw cortada()
    throw err
  } finally {
    await lineas.return(undefined)
  }
  return { tablas: conFilas.size, filas, archivos, respaldo, manifiesto: manifiesto! }
}
