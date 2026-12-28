/**
 * Drive, en las dos direcciones (plan v35, fase 2).
 *
 * Hacia su Drive, la carpeta «Mastropiero» (Deprocast la crea y la usa libremente):
 * - Audios/, Imágenes/ y Archivos/ (por mes): lo que él manda por el chat, Telegram, WhatsApp o el teléfono, y lo que
 *   sube para procesar. Deprocast no guarda esos archivos (se procesan y se borran): quedan en SU Drive, con la
 *   transcripción o la descripción en la descripción del archivo. Pasan por una cola en disco, así un corte no los pierde.
 * - Conversaciones/ (por mes): un documento por conversación y por día, que se va actualizando.
 * - Documentos/: lo que Mastropiero guarda ahí cuando se lo pide (o cuando le sirve).
 *
 * Desde su Drive: las carpetas que él elige entran al corpus (Docs, Sheets, Slides, PDF y texto), y lo que cambia en
 * Drive se actualiza solo.
 *
 * Permisos: escribir pide drive.file (solo lo que crea Deprocast); leer, drive.readonly.
 */
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { comoTexto } from '../chat/adjuntos.ts'
import { asegurarFuente, piezaPorOrigen, retirarPieza } from '../corpus.ts'
import { ajuste, fechaLocal, fijarAjuste, resolverRuta, type Db } from '../db.ts'
import { ingerir } from '../mastropiero.ts'
import { driveCompleto, googleConectado, llamarGoogle, llamarGoogleCrudo, pedirGoogle } from './oauth.ts'
import { textoDe as officeATexto, tipoOffice } from './office.ts'

const API = 'https://www.googleapis.com/drive/v3/files'
const SUBIR = 'https://www.googleapis.com/upload/drive/v3/files'
const CARPETA = 'application/vnd.google-apps.folder'
const DOC = 'application/vnd.google-apps.document'
export const RAIZ = 'Mastropiero'

const puedeEscribir = (db: Db) => (ajuste(db, 'google_alcances') ?? '').includes('drive.file') || driveCompleto(db)
const dirCola = () => path.join(path.dirname(resolverRuta()), 'drive-cola')
const hora = (ms: number) => new Date(ms).toTimeString().slice(0, 5).replace(':', '.')

// ─── carpetas y subidas ─────────────────────────────────────────────────

/** El id de una carpeta bajo «Mastropiero» (la crea si no existe; recuerda los ids). */
export async function carpeta(db: Db, ruta: string[] = []): Promise<string> {
  const clave = `drive_carpeta:${[RAIZ, ...ruta].join('/')}`
  const ya = ajuste(db, clave)
  if (ya) return ya
  const padre = ruta.length ? await carpeta(db, ruta.slice(0, -1)) : 'root'
  const nombre = ruta.length ? ruta.at(-1)! : RAIZ
  const r = await llamarGoogle<{ id: string }>(db, `${API}?fields=id`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: nombre, mimeType: CARPETA, parents: [padre] }) })
  fijarAjuste(db, clave, r.id)
  return r.id
}

/** Olvida los ids de carpetas (la borraron en Drive): se vuelven a crear. */
function olvidarCarpetas(db: Db) {
  db.prepare(`DELETE FROM ajustes WHERE clave LIKE 'drive_carpeta:%'`).run()
}

/** Sube un archivo (o lo convierte en un documento de Google, si comoDoc) a esa carpeta. */
export async function subir(db: Db, d: { datos: Buffer; nombre: string; mime: string; ruta: string[]; descripcion?: string | null; comoDoc?: boolean }): Promise<{ id: string; link: string }> {
  const intentar = async () => {
    const padre = await carpeta(db, d.ruta)
    const meta = { name: d.nombre, parents: [padre], ...(d.descripcion ? { description: d.descripcion.slice(0, 20_000) } : {}), ...(d.comoDoc ? { mimeType: DOC } : {}) }
    const borde = `deprocast${crypto.randomBytes(8).toString('hex')}`
    const cuerpo = Buffer.concat([
      Buffer.from(`--${borde}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(meta)}\r\n--${borde}\r\nContent-Type: ${d.mime}\r\n\r\n`),
      d.datos,
      Buffer.from(`\r\n--${borde}--`),
    ])
    const r = await llamarGoogle<{ id: string; webViewLink: string }>(db, `${SUBIR}?uploadType=multipart&fields=id,webViewLink`, { method: 'POST', headers: { 'content-type': `multipart/related; boundary=${borde}` }, body: new Uint8Array(cuerpo) })
    return { id: r.id, link: r.webViewLink }
  }
  try { return await intentar() } catch (e) {
    // La carpeta ya no existe (la borró o la movió a la papelera): se crea de nuevo una vez.
    if ((e as { status?: number }).status !== 404) throw e
    olvidarCarpetas(db)
    return intentar()
  }
}

/** Reemplaza el contenido de un archivo (un documento de Google se reescribe con el texto nuevo). */
async function reemplazar(db: Db, id: string, datos: Buffer, mime: string) {
  await llamarGoogle(db, `${SUBIR}/${encodeURIComponent(id)}?uploadType=media&fields=id`, { method: 'PATCH', headers: { 'content-type': mime }, body: new Uint8Array(datos) })
}

// ─── la cola de lo que va a su Drive ────────────────────────────────────

/**
 * adjunto: el nombre del archivo en la carpeta de adjuntos que este medio representa (una foto, un video, un audio de la
 * escucha). Lo que él manda vive en su Drive, no en Deprocast: cuando Drive confirma la subida, la copia local se borra
 * y /adjuntos/<nombre> lo trae de Drive cuando alguien lo mira (medioDeAdjunto).
 */
export type Medio = { datos: Buffer; nombre: string; mime?: string | null; tipo: 'audio' | 'imagen' | 'archivo'; origen: string; descripcion?: string | null; adjunto?: string | null }

function asegurarAdjuntos(db: Db) {
  db.exec(`CREATE TABLE IF NOT EXISTS adjuntos_drive (archivo TEXT PRIMARY KEY, cola_id INTEGER, file_id TEXT, link TEXT, subido INTEGER, creado INTEGER NOT NULL)`)
}

/**
 * Lo que ya está en su Drive hace más de una hora se borra de acá (una hora de margen: el turno que la mira y el
 * historial reciente la leen del disco). Desde entonces, /adjuntos/ la trae de Drive. Devuelve cuántas borró.
 */
export async function barrerAdjuntosSubidos(db: Db, ahora = Date.now()): Promise<number> {
  asegurarAdjuntos(db)
  const { dirAdjuntos } = await import('../chat/adjuntos.ts')
  await podarPaso().catch(() => 0)
  let n = 0
  for (const r of db.prepare('SELECT archivo FROM adjuntos_drive WHERE file_id IS NOT NULL AND subido IS NOT NULL AND subido < ?').all(ahora - 3_600_000) as { archivo: string }[]) {
    const ruta = path.join(dirAdjuntos(), r.archivo)
    if (!fs.existsSync(ruta)) continue
    // Antes de irse, su miniatura (la que piden las listas): así las fotos viejas no esperan a Drive (Fragua #505).
    if (/\.(jpe?g|png|webp)$/i.test(ruta)) await (await import('../estatico.ts')).miniaturaDe(ruta, 480).catch(() => null)
    fs.rmSync(ruta, { force: true })
    n++
  }
  return n
}
/** Ata un nombre de adjunto (real o virtual: un audio que nunca se guardó acá) a su entrada en la cola de Drive. */
export function vincularAdjunto(db: Db, archivo: string, colaId: number, ahora = Date.now()) {
  asegurarAdjuntos(db)
  db.prepare('INSERT OR REPLACE INTO adjuntos_drive (archivo, cola_id, creado) VALUES (?, ?, ?)').run(path.basename(archivo), colaId, ahora)
}
/** Dónde está un adjunto que ya no está acá: su id y link de Drive (o null si nunca fue a Drive). */
export function enDrive(db: Db, archivo: string): { colaId: number | null; fileId: string | null; link: string | null } | null {
  asegurarAdjuntos(db)
  const r = db.prepare('SELECT cola_id, file_id, link FROM adjuntos_drive WHERE archivo = ?').get(path.basename(archivo)) as { cola_id: number | null; file_id: string | null; link: string | null } | undefined
  return r ? { colaId: r.cola_id, fileId: r.file_id, link: r.link } : null
}
/** Para las pruebas: bajar de Drive. */
let bajar = (db: Db, fileId: string) => llamarGoogleCrudo(db, `${API}/${encodeURIComponent(fileId)}?alt=media`)
export function _probarBajarDrive(f: typeof bajar) { bajar = f }
/** Los bytes de un archivo de su Drive (con drive.readonly se puede bajar cualquiera suyo). */
export const bajarArchivo = (db: Db, fileId: string) => bajar(db, fileId)

/** Los audios de su Drive (la quema nocturna, Fragua #450): lo más nuevo primero. */
export async function listarAudios(db: Db, max = 2000): Promise<{ id: string; nombre: string; mime: string; tamano: number | null; modificado: string | null; link: string | null; carpeta: string | null }[]> {
  if (!googleConectado(db)) return []
  const out: { id: string; name: string; mimeType: string; size?: string; modifiedTime?: string; webViewLink?: string }[] = []
  let pagina: string | undefined
  do {
    const q = new URLSearchParams({ q: `mimeType contains 'audio/' and trashed = false`, fields: 'nextPageToken,files(id,name,mimeType,size,modifiedTime,webViewLink)', pageSize: '500', orderBy: 'modifiedTime desc', ...(pagina ? { pageToken: pagina } : {}) })
    const r = await llamarGoogle<{ files?: typeof out; nextPageToken?: string }>(db, `${API}?${q}`)
    out.push(...(r.files ?? []))
    pagina = r.nextPageToken
  } while (pagina && out.length < max)
  return out.slice(0, max).map((f) => ({ id: f.id, nombre: f.name, mime: f.mimeType, tamano: f.size ? Number(f.size) : null, modificado: f.modifiedTime ?? null, link: f.webViewLink ?? null, carpeta: null }))
}
/**
 * Los bytes de un adjunto que vive en Drive: de Drive si ya subió, o de la cola (todavía esperando subir). null si no
 * está en ningún lado.
 */
export async function medioDeAdjunto(db: Db, archivo: string): Promise<Buffer | null> {
  const d = enDrive(db, archivo)
  if (!d) return null
  if (d.fileId) return bajar(db, d.fileId)
  const c = d.colaId ? db.prepare('SELECT archivo, file_id FROM drive_cola WHERE id = ?').get(d.colaId) as { archivo: string; file_id: string | null } | undefined : undefined
  if (c?.file_id) return bajar(db, c.file_id)
  return c && fs.existsSync(c.archivo) ? fs.readFileSync(c.archivo) : null
}

/** Saca un archivo de la cola: si ya subió, a la papelera de Drive; si no, no sube más. Y la copia local (Fragua #495). */
export async function borrarDeCola(db: Db, colaId: number) {
  const c = db.prepare('SELECT archivo, file_id FROM drive_cola WHERE id = ?').get(colaId) as { archivo: string; file_id: string | null } | undefined
  if (!c) return
  if (c.file_id) await borrarDeDrive(db, c.file_id)
  db.prepare('DELETE FROM drive_cola WHERE id = ?').run(colaId)
  fs.rmSync(c.archivo, { force: true })
}
/** Un adjunto que se borró: ni su atadura a Drive ni su copia de paso. */
export function olvidarAdjunto(db: Db, archivo: string) {
  asegurarAdjuntos(db)
  db.prepare('DELETE FROM adjuntos_drive WHERE archivo = ?').run(path.basename(archivo))
  fs.rmSync(path.join(dirPaso(), path.basename(archivo)), { force: true })
}

// ─── la copia de paso (Fragua #505) ───
//
// Cada vez que alguien miraba una foto o un audio que ya vive en su Drive, se bajaba entero de Google a la memoria: 1 a 3
// segundos por imagen, cada vez, y sin miniatura ni adelantar. Ahora queda una copia de paso en el temporal del sistema
// (se vacía sola: nunca más de PASO_MB ni de un día) y se sirve del disco como cualquier otro adjunto.
export const dirPaso = () => process.env.MASTRO_PASO ?? path.join(os.tmpdir(), 'deprocast-paso')
export const PASO_MB = 300
const bajando = new Map<string, Promise<string | null>>()
/** El archivo local de un adjunto que vive en Drive (lo baja si hace falta; dos pedidos a la vez, una sola bajada). */
export function adjuntoDePaso(db: Db, archivo: string): Promise<string | null> {
  if (!enDrive(db, archivo)) return Promise.resolve(null) // de otra base, o no está: el temporal es de todos
  const destino = path.join(dirPaso(), path.basename(archivo))
  if (fs.existsSync(destino)) return Promise.resolve(destino)
  const ya = bajando.get(destino)
  if (ya) return ya
  const p = (async () => {
    const datos = await medioDeAdjunto(db, archivo)
    if (!datos) return null
    fs.mkdirSync(dirPaso(), { recursive: true })
    const tmp = `${destino}.${process.pid}.tmp`
    await fs.promises.writeFile(tmp, datos)
    await fs.promises.rename(tmp, destino)
    void podarPaso().catch(() => {})
    return destino
  })().finally(() => bajando.delete(destino))
  bajando.set(destino, p)
  return p
}
/** Lo más viejo primero hasta entrar en el tope; lo de más de un día, siempre. */
export async function podarPaso(topeMb = PASO_MB, ahora = Date.now()): Promise<number> {
  const dir = dirPaso()
  const xs = (await Promise.all((await fs.promises.readdir(dir).catch(() => [])).map(async (n) => {
    const st = await fs.promises.stat(path.join(dir, n)).catch(() => null)
    return st?.isFile() ? { ruta: path.join(dir, n), peso: st.size, en: st.mtimeMs } : null
  }))).filter((x) => !!x).sort((a, b) => b.en - a.en)
  let suma = 0, n = 0
  for (const x of xs) {
    suma += x.peso
    if (suma > topeMb * 1024 * 1024 || ahora - x.en > 86_400_000) { await fs.promises.rm(x.ruta, { force: true }).catch(() => {}); n++ }
  }
  return n
}

const CARPETA_DE = { audio: 'Audios', imagen: 'Imágenes', archivo: 'Archivos' } as const
const MIME_DE: Record<string, string> = { ogg: 'audio/ogg', oga: 'audio/ogg', mp3: 'audio/mpeg', m4a: 'audio/mp4', wav: 'audio/wav', webm: 'audio/webm', jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', pdf: 'application/pdf', csv: 'text/csv', txt: 'text/plain', md: 'text/markdown', json: 'application/json', zip: 'application/zip', pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation' }

/** ¿Van sus audios, imágenes y archivos a Drive? (Sin el permiso de escribir, nada se encola: no se acumula en disco.) */
export function guardaMedios(db: Db) { return googleConectado(db) && puedeEscribir(db) && ajuste(db, 'drive_medios') !== '0' }

/**
 * Lo que él mandó, a su Drive (de fondo). Queda en una cola en disco hasta que sube; si Google no está conectado o él lo
 * apagó, no hace nada. Devuelve el id en la cola (o null).
 */
export function alDrive(db: Db, m: Medio, ahora = Date.now()): number | null {
  if (!guardaMedios(db) || !m.datos?.length) return null
  fs.mkdirSync(dirCola(), { recursive: true })
  const ext = (path.extname(m.nombre).slice(1) || (m.tipo === 'audio' ? 'ogg' : m.tipo === 'imagen' ? 'jpg' : 'bin')).toLowerCase()
  const archivo = path.join(dirCola(), `${ahora}-${crypto.randomBytes(4).toString('hex')}.${ext}`)
  fs.writeFileSync(archivo, m.datos)
  const base = path.basename(m.nombre, path.extname(m.nombre)).replace(/[^\w\-áéíóúñÁÉÍÓÚÑ ]+/g, '_').slice(0, 60) || m.tipo
  const nombre = `${fechaLocal(ahora)} ${hora(ahora)} · ${m.origen} · ${base}.${ext}`
  const r = db.prepare(`INSERT INTO drive_cola (archivo, nombre, mime, carpeta, descripcion, origen, creado) VALUES (?, ?, ?, ?, ?, ?, ?)`)
    .run(archivo, nombre, m.mime || MIME_DE[ext] || 'application/octet-stream', JSON.stringify([CARPETA_DE[m.tipo], fechaLocal(ahora).slice(0, 7)]), m.descripcion ?? null, m.origen, ahora)
  const id = Number(r.lastInsertRowid)
  if (m.adjunto) vincularAdjunto(db, m.adjunto, id, ahora)
  void trabajarCola(db).catch(() => {})
  return id
}

/** Para sumar la transcripción o la descripción cuando llega después de encolar. */
export function describirEnCola(db: Db, id: number | null, descripcion: string) {
  if (id) db.prepare('UPDATE drive_cola SET descripcion = ? WHERE id = ? AND hecho = 0').run(descripcion.slice(0, 20_000), id)
}

let enCurso: Promise<number> | null = null
/**
 * Sube lo que espera en la cola (de a uno; si falta el permiso o no hay red, espera la próxima vuelta). Si ya hay una
 * pasada en curso, se espera esa (y lo encolado mientras tanto lo toma la siguiente).
 */
export function trabajarCola(db: Db): Promise<number> {
  if (enCurso) return enCurso.then(() => (db.prepare('SELECT 1 FROM drive_cola WHERE hecho = 0 AND intentos < 6').get() ? trabajarCola(db) : 0))
  if (!googleConectado(db) || !puedeEscribir(db)) return Promise.resolve(0)
  enCurso = pasadaDeCola(db).finally(() => { enCurso = null })
  return enCurso
}

async function pasadaDeCola(db: Db): Promise<number> {
  let n = 0
  try {
    // Un instante: la transcripción (o la descripción) suele llegar enseguida y viaja con el archivo.
    await new Promise((ok) => setTimeout(ok, 1500))
    for (;;) {
      const f = db.prepare(`SELECT * FROM drive_cola WHERE hecho = 0 AND intentos < 6 ORDER BY id LIMIT 1`).get() as { id: number; archivo: string; nombre: string; mime: string; carpeta: string; descripcion: string | null } | undefined
      if (!f) break
      if (!fs.existsSync(f.archivo)) { db.prepare(`UPDATE drive_cola SET hecho = 1, error = 'el archivo ya no estaba' WHERE id = ?`).run(f.id); continue }
      try {
        const r = await subir(db, { datos: fs.readFileSync(f.archivo), nombre: f.nombre, mime: f.mime, ruta: JSON.parse(f.carpeta), descripcion: f.descripcion })
        db.prepare(`UPDATE drive_cola SET hecho = 1, file_id = ?, link = ?, error = NULL WHERE id = ?`).run(r.id, r.link, f.id)
        fs.rmSync(f.archivo, { force: true })
        // Lo que representa un adjunto: ya está en su Drive (la copia de acá se borra en barrerAdjuntosSubidos).
        asegurarAdjuntos(db)
        db.prepare('UPDATE adjuntos_drive SET file_id = ?, link = ?, subido = ? WHERE cola_id = ?').run(r.id, r.link, Date.now(), f.id)
        n++
      } catch (e) {
        db.prepare(`UPDATE drive_cola SET intentos = intentos + 1, error = ? WHERE id = ?`).run(String(e instanceof Error ? e.message : e).slice(0, 300), f.id)
        break // la próxima vuelta sigue
      }
    }
    // Lo subido hace más de 30 días sale de la cola (en Drive queda).
    db.prepare(`DELETE FROM drive_cola WHERE hecho = 1 AND creado < ?`).run(Date.now() - 30 * 86_400_000)
    await barrerAdjuntosSubidos(db)
  } catch (e) { console.error('  drive:', e instanceof Error ? e.message : e) }
  return n
}

// ─── las conversaciones ─────────────────────────────────────────────────

/** Cada conversación del día, como un documento en Conversaciones/AAAA-MM (se reescribe si cambió). */
export async function archivarConversaciones(db: Db, dia = fechaLocal()): Promise<number> {
  if (!googleConectado(db) || !puedeEscribir(db) || ajuste(db, 'drive_conversaciones') === '0') return 0
  const [a, m, d] = dia.split('-').map(Number)
  const desde = new Date(a, m - 1, d).getTime()
  const hasta = desde + 86_400_000
  const convs = db.prepare(`SELECT DISTINCT c.id, c.titulo, c.con FROM mensajes x JOIN conversaciones c ON c.id = x.conversacion_id WHERE x.en >= ? AND x.en < ? AND x.rol IN ('operador', 'asistente') AND x.texto IS NOT NULL`).all(desde, hasta) as { id: number; titulo: string | null; con: string }[]
  let n = 0
  for (const c of convs) {
    const ms = db.prepare(`SELECT rol, texto, en FROM mensajes WHERE conversacion_id = ? AND en >= ? AND en < ? AND rol IN ('operador', 'asistente') AND texto IS NOT NULL ORDER BY id`).all(c.id, desde, hasta) as { rol: string; texto: string; en: number }[]
    const quien = c.con === 'mastropiero' ? 'Mastropiero' : c.con
    const titulo = c.titulo?.trim() || (c.con === 'mastropiero' ? 'Mastropiero' : `Con ${c.con}`)
    const texto = `${titulo} · ${dia}\n\n${ms.map((x) => `[${new Date(x.en).toTimeString().slice(0, 5)}] ${x.rol === 'operador' ? 'Vos' : quien}:\n${comoTexto(x.texto).trim()}`).join('\n\n')}\n`
    const huella = crypto.createHash('sha1').update(texto).digest('hex')
    const clave = `drive_conv:${c.id}:${dia}`
    const ya = (() => { try { return JSON.parse(ajuste(db, clave) ?? 'null') as { id: string; huella: string } | null } catch { return null } })()
    if (ya?.huella === huella) continue
    const datos = Buffer.from(texto, 'utf8')
    if (ya?.id) {
      try { await reemplazar(db, ya.id, datos, 'text/plain'); fijarAjuste(db, clave, JSON.stringify({ id: ya.id, huella })); n++; continue } catch (e) { if ((e as { status?: number }).status !== 404) throw e }
    }
    const r = await subir(db, { datos, nombre: `${dia} · ${titulo}`.slice(0, 120), mime: 'text/plain', ruta: ['Conversaciones', dia.slice(0, 7)], comoDoc: true })
    fijarAjuste(db, clave, JSON.stringify({ id: r.id, huella }))
    n++
  }
  return n
}

// ─── lo que Mastropiero guarda ahí ──────────────────────────────────────

type EnCarpeta = { id: string; name: string; mimeType: string; modifiedTime?: string; webViewLink?: string }
/** Lo que hay en una carpeta (sin la papelera), los más nuevos primero. */
async function enCarpeta(db: Db, carpetaId: string): Promise<EnCarpeta[]> {
  const q = new URLSearchParams({ q: `'${carpetaId}' in parents and trashed = false`, fields: 'files(id,name,mimeType,modifiedTime,webViewLink)', pageSize: '200', orderBy: 'modifiedTime desc' })
  return (await llamarGoogle<{ files?: EnCarpeta[] }>(db, `${API}?${q}`)).files ?? []
}

/**
 * Un documento de Google en Mastropiero/Documentos (o una subcarpeta), con ese título y ese texto. Idempotente (Fragua
 * #240): si ya hay uno con ese nombre en la carpeta, se reescribe ese en vez de crear otro (un reintento no deja
 * huérfanos ni restos de prueba). Crear es un solo pedido con el texto adentro: o queda entero o no queda.
 */
export async function guardarDocumento(db: Db, titulo: string, contenido: string, subcarpeta?: string | null) {
  return guardarEnRuta(db, ['Documentos', ...(subcarpeta?.trim() ? [subcarpeta.trim().slice(0, 80)] : [])], titulo, contenido)
}

// ─── ordenar su Drive (Fragua #417) ─────────────────────────────────────
// Listar, crear carpetas anidadas, copiar y mover. Con los permisos de hoy (drive.readonly + drive.file) se puede listar
// cualquier carpeta, copiar cualquier archivo y crear carpetas; MOVER solo lo que creó Deprocast: lo que creó él lo
// mueve Google solo con el permiso completo de Drive. Eso se dice claro y se ofrece copiar; no se finge.

const TIPOS_DRIVE: Record<string, string> = {
  [CARPETA]: 'carpeta', [DOC]: 'documento', 'application/vnd.google-apps.spreadsheet': 'planilla', 'application/vnd.google-apps.presentation': 'presentación',
  'application/pdf': 'pdf', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'word', 'application/msword': 'word',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'excel', 'application/vnd.ms-excel': 'excel',
}
const tipoDrive = (mime: string) => TIPOS_DRIVE[mime] ?? (mime.startsWith('image/') ? 'imagen' : mime.startsWith('audio/') ? 'audio' : mime.startsWith('video/') ? 'video' : 'archivo')

/** Una carpeta de destino: un link o id de Drive, o una ruta dentro de «Mastropiero» («Cuadernos/01 Deprocast»), que se crea si falta. */
async function carpetaDestino(db: Db, destino: string): Promise<{ id: string; ruta: string | null }> {
  const x = String(destino ?? '').trim()
  if (!x) throw new Error('Falta la carpeta de destino: un link de Drive o una ruta dentro de Mastropiero («Cuadernos/01 Deprocast»).')
  if (/drive\.google\.com|^[a-zA-Z0-9_-]{25,}$/.test(x)) return { id: idDeArchivo(x), ruta: null }
  const ruta = x.replace(/^\/+|\/+$/g, '').replace(new RegExp(`^${RAIZ}/`, 'i'), '').split('/').map((s) => s.trim().slice(0, 100)).filter(Boolean)
  if (!ruta.length) return { id: await carpeta(db, []), ruta: RAIZ }
  return { id: await carpeta(db, ruta), ruta: [RAIZ, ...ruta].join('/') }
}

/** Lo que hay en una carpeta (link, id o ruta dentro de Mastropiero): nombre, tipo, fecha y link, carpetas primero. */
export async function listarCarpeta(db: Db, carpetaDe: string, max = 300) {
  if (!googleConectado(db)) throw new Error('Google no está conectado (Perfil → Apps conectadas).')
  const { id, ruta } = await carpetaDestino(db, carpetaDe)
  const out: EnCarpeta[] = []
  let pagina: string | undefined
  do {
    const q = new URLSearchParams({ q: `'${id}' in parents and trashed = false`, fields: 'nextPageToken,files(id,name,mimeType,modifiedTime,webViewLink)', pageSize: '200', orderBy: 'folder,name', ...(pagina ? { pageToken: pagina } : {}) })
    const r = await llamarGoogle<{ files?: EnCarpeta[]; nextPageToken?: string }>(db, `${API}?${q}`)
    out.push(...(r.files ?? []))
    pagina = r.nextPageToken
  } while (pagina && out.length < max)
  return {
    carpeta: { id, ruta, link: `https://drive.google.com/drive/folders/${id}` },
    archivos: out.slice(0, max).map((f) => ({ id: f.id, nombre: f.name, tipo: tipoDrive(f.mimeType), modificado: f.modifiedTime?.slice(0, 10) ?? null, link: f.webViewLink ?? null })),
    hayMas: !!pagina || out.length > max,
  }
}

/** Crea (si faltan) las carpetas anidadas de una ruta dentro de Mastropiero y devuelve la última con su link. */
export async function crearCarpetas(db: Db, ruta: string) {
  if (!puedeEscribir(db)) throw new Error('Para escribir en tu Drive hay que volver a conectar Google (Perfil → Apps conectadas).')
  const d = await carpetaDestino(db, ruta)
  if (!d.ruta) throw new Error('Para crear carpetas, pasá una ruta dentro de Mastropiero («Cuadernos/01 Deprocast»).')
  return { id: d.id, ruta: d.ruta, link: `https://drive.google.com/drive/folders/${d.id}` }
}

type Movido = { archivo: string; nombre: string | null; ok: boolean; link?: string | null; error?: string }
const sinPermiso = (e: unknown) => [403, 404].includes((e as { status?: number }).status ?? 0)

/** Copia archivos a una carpeta (el original queda donde estaba). Sirve para cualquier archivo que pueda leer. */
export async function copiarArchivos(db: Db, archivos: string[], destino: string): Promise<{ carpeta: string; hechos: Movido[] }> {
  if (!puedeEscribir(db)) throw new Error('Para escribir en tu Drive hay que volver a conectar Google (Perfil → Apps conectadas).')
  const d = await carpetaDestino(db, destino)
  const hechos: Movido[] = []
  for (const a of archivos) {
    try {
      const id = idDeArchivo(a)
      const r = await llamarGoogle<{ id: string; name: string; webViewLink?: string }>(db, `${API}/${encodeURIComponent(id)}/copy?fields=id,name,webViewLink`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ parents: [d.id] }) })
      hechos.push({ archivo: a, nombre: r.name, ok: true, link: r.webViewLink ?? null })
    } catch (e) { hechos.push({ archivo: a, nombre: null, ok: false, error: e instanceof Error ? e.message : String(e) }) }
  }
  return { carpeta: d.ruta ?? `https://drive.google.com/drive/folders/${d.id}`, hechos }
}

/**
 * Mueve archivos a una carpeta (les cambia la carpeta madre). Con drive.file, Google solo deja mover lo que creó
 * Deprocast: lo demás vuelve con ok=false y el motivo, para ofrecerle copiarlo (o darle el permiso completo).
 */
export async function moverArchivos(db: Db, archivos: string[], destino: string): Promise<{ carpeta: string; hechos: Movido[]; sinPermiso: number }> {
  if (!puedeEscribir(db)) throw new Error('Para escribir en tu Drive hay que volver a conectar Google (Perfil → Apps conectadas).')
  const d = await carpetaDestino(db, destino)
  const hechos: Movido[] = []
  let negados = 0
  for (const a of archivos) {
    let nombre: string | null = null
    try {
      const id = idDeArchivo(a)
      const f = await llamarGoogle<{ name: string; parents?: string[] }>(db, `${API}/${encodeURIComponent(id)}?fields=name,parents`)
      nombre = f.name
      if ((f.parents ?? []).includes(d.id)) { hechos.push({ archivo: a, nombre, ok: true, error: 'ya estaba ahí' }); continue }
      const q = new URLSearchParams({ addParents: d.id, removeParents: (f.parents ?? []).join(','), fields: 'id,webViewLink' })
      const r = await llamarGoogle<{ id: string; webViewLink?: string }>(db, `${API}/${encodeURIComponent(id)}?${q}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: '{}' })
      hechos.push({ archivo: a, nombre, ok: true, link: r.webViewLink ?? null })
    } catch (e) {
      if (sinPermiso(e)) negados++
      hechos.push({ archivo: a, nombre, ok: false, error: sinPermiso(e) ? 'Google no deja moverlo: no lo creó Deprocast y el permiso actual (drive.file) solo alcanza para lo suyo. Se puede copiar (el original queda), o darle a Deprocast el permiso completo de Drive (Perfil → Google → «Drive completo»).' : e instanceof Error ? e.message : String(e) })
    }
  }
  return { carpeta: d.ruta ?? `https://drive.google.com/drive/folders/${d.id}`, hechos, sinPermiso: negados }
}

/** El link de una carpeta de su Drive (la crea si falta). */
export async function linkDeCarpeta(db: Db, ruta: string[]) { const id = await carpeta(db, ruta); return { id, link: `https://drive.google.com/drive/folders/${id}` } }

/**
 * Sube un archivo a cualquier carpeta por su id (no solo a las de Mastropiero), por partes: sirve para un PDF de cientos
 * de megas (la subida en un solo pedido llega a 5 MB). En una carpeta que no creó Deprocast hace falta el permiso
 * completo de Drive: sin él Google dice 403/404 y eso se devuelve claro (Fragua #434).
 */
export async function subirACarpeta(db: Db, d: { datos: Buffer; nombre: string; mime: string; carpeta: string; descripcion?: string | null }): Promise<{ id: string; link: string | null }> {
  if (!puedeEscribir(db)) throw new Error('Para escribir en tu Drive hay que volver a conectar Google (Perfil → Apps conectadas).')
  const padre = idDeArchivo(d.carpeta)
  const meta = { name: d.nombre, parents: [padre], ...(d.descripcion ? { description: d.descripcion.slice(0, 20_000) } : {}) }
  let donde: string | null
  try {
    const r = await pedirGoogle(db, `${SUBIR}?uploadType=resumable&fields=id,webViewLink&supportsAllDrives=true`, { method: 'POST', headers: { 'content-type': 'application/json; charset=UTF-8', 'x-upload-content-type': d.mime, 'x-upload-content-length': String(d.datos.length) }, body: JSON.stringify(meta) })
    donde = r.headers.get('location')
  } catch (e) {
    if (sinPermiso(e) && !driveCompleto(db)) {
      const x = new Error('Google no deja escribir en esa carpeta: no la creó Deprocast. Hace falta el permiso completo de Drive (Perfil → Google → «Drive completo»).') as Error & { status?: number; sinPermiso?: boolean }
      x.status = (e as { status?: number }).status; x.sinPermiso = true
      throw x
    }
    throw e
  }
  if (!donde) throw new Error('Google no dio dónde subir el archivo.')
  const r = await pedirGoogle(db, donde, { method: 'PUT', headers: { 'content-type': d.mime }, body: new Uint8Array(d.datos) }, 15 * 60_000)
  const j = await r.json().catch(() => ({})) as { id?: string; webViewLink?: string }
  if (!j.id) throw new Error('Google no confirmó la subida.')
  return { id: j.id, link: j.webViewLink ?? null }
}

/** Un Google Doc en cualquier carpeta de «Mastropiero» (la ruta se crea si falta); si ya hay uno con ese nombre, se reescribe. */
export async function guardarEnRuta(db: Db, ruta: string[], titulo: string, contenido: string) {
  if (!puedeEscribir(db)) throw new Error('Para escribir en tu Drive hay que volver a conectar Google (Perfil → Apps conectadas).')
  if (!titulo.trim() || !contenido.trim()) throw new Error('Falta el título o el contenido.')
  const nombre = titulo.trim().slice(0, 150)
  const mismos = (await enCarpeta(db, await carpeta(db, ruta)).catch(() => [] as EnCarpeta[])).filter((f) => f.name === nombre && f.mimeType === DOC)
  if (mismos[0]) {
    await reemplazar(db, mismos[0].id, Buffer.from(contenido, 'utf8'), 'text/plain')
    return { id: mismos[0].id, link: mismos[0].webViewLink ?? null, carpeta: [RAIZ, ...ruta].join('/'), actualizado: true, ...(mismos.length > 1 ? { aviso: `Hay ${mismos.length} documentos con ese nombre: actualicé el más nuevo. Los otros (${mismos.slice(1).map((f) => f.id).join(', ')}) se pueden mandar a la papelera con borrar_de_drive.` } : {}) }
  }
  const r = await subir(db, { datos: Buffer.from(contenido, 'utf8'), nombre, mime: 'text/plain', ruta, comoDoc: true })
  return { id: r.id, link: r.link, carpeta: [RAIZ, ...ruta].join('/'), actualizado: false }
}

/**
 * A la papelera (se recupera desde Drive) o, con definitivo, borrado para siempre. Solo lo que creó Deprocast (el permiso
 * drive.file no alcanza para lo demás). Lo pide el chat con su confirmación explícita.
 */
export async function borrarDeDrive(db: Db, entrada: string, definitivo = false) {
  if (!puedeEscribir(db)) throw new Error('Para tocar tu Drive hay que volver a conectar Google (Perfil → Apps conectadas).')
  const id = idDeArchivo(entrada)
  const meta = await llamarGoogle<{ name: string }>(db, `${API}/${encodeURIComponent(id)}?fields=name`)
  if (definitivo) await llamarGoogle(db, `${API}/${encodeURIComponent(id)}`, { method: 'DELETE' })
  else await llamarGoogle(db, `${API}/${encodeURIComponent(id)}?fields=id`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ trashed: true }) })
  return { id, nombre: meta.name, como: definitivo ? 'borrado para siempre' : 'a la papelera (se recupera desde Drive)' }
}

/**
 * El barrido de Mastropiero/Documentos (y sus subcarpetas): cada documento con su fecha y el largo de su texto, marcando
 * los repetidos (mismo nombre en la misma carpeta) y los vacíos o casi vacíos, para limpiar de una pasada.
 */
export async function barrerDocumentos(db: Db, max = 60) {
  const raizDocs = await carpeta(db, ['Documentos'])
  const salida: { id: string; nombre: string; carpeta: string; modificado: string | null; largo: number | null; link: string | null; repetido: boolean; vacio: boolean }[] = []
  const recorrer = async (id: string, nombreCarpeta: string, profundidad: number) => {
    const fs_ = await enCarpeta(db, id)
    const porNombre = new Map<string, number>()
    for (const f of fs_) if (f.mimeType !== CARPETA) porNombre.set(f.name, (porNombre.get(f.name) ?? 0) + 1)
    for (const f of fs_) {
      if (salida.length >= max) return
      if (f.mimeType === CARPETA) { if (profundidad < 2) await recorrer(f.id, `${nombreCarpeta}/${f.name}`, profundidad + 1); continue }
      const largo = legible(f.mimeType, f.name) ? await textoDeArchivo(db, f.id, f.mimeType).then((t) => t.texto.trim().length).catch(() => null) : null
      salida.push({ id: f.id, nombre: f.name, carpeta: nombreCarpeta, modificado: f.modifiedTime ?? null, largo, link: f.webViewLink ?? null, repetido: (porNombre.get(f.name) ?? 0) > 1, vacio: largo != null && largo < 40 })
    }
  }
  await recorrer(raizDocs, `${RAIZ}/Documentos`, 0)
  return { documentos: salida, repetidos: salida.filter((d) => d.repetido).length, vacios: salida.filter((d) => d.vacio).length }
}

// ─── leer de su Drive ───────────────────────────────────────────────────

const EXPORTAR: Record<string, string> = {
  'application/vnd.google-apps.document': 'text/plain',
  'application/vnd.google-apps.spreadsheet': 'text/csv',
  'application/vnd.google-apps.presentation': 'text/plain',
}
const TEXTO = /^text\/|application\/json$/
export const legible = (mime: string, nombre = '') => !!EXPORTAR[mime] || mime === 'application/pdf' || TEXTO.test(mime) || !!tipoOffice(mime, nombre)

/** El texto de un archivo de Drive: exportado (Docs, Sheets, Slides), extraído (PDF) o tal cual (texto). */
export async function textoDeArchivo(db: Db, id: string, mime?: string): Promise<{ nombre: string; texto: string; link: string | null; modificado: string | null }> {
  const meta = await llamarGoogle<{ name: string; mimeType: string; webViewLink?: string; modifiedTime?: string }>(db, `${API}/${encodeURIComponent(id)}?fields=name,mimeType,webViewLink,modifiedTime`)
  const tipo = mime ?? meta.mimeType
  let texto: string
  // Fragua #421: un Excel, Word o PowerPoint subido tal cual (o un CSV con su separador y codificación) se baja y se lee acá.
  const office = EXPORTAR[tipo] ? null : tipoOffice(tipo, meta.name)
  if (EXPORTAR[tipo]) texto = (await llamarGoogleCrudo(db, `${API}/${encodeURIComponent(id)}/export?mimeType=${encodeURIComponent(EXPORTAR[tipo])}`)).toString('utf8')
  else if (office) texto = officeATexto(await llamarGoogleCrudo(db, `${API}/${encodeURIComponent(id)}?alt=media`), office, meta.name)
  else if (tipo === 'application/pdf') texto = (await import('../cargas/pdf.ts')).textoDePdf(await llamarGoogleCrudo(db, `${API}/${encodeURIComponent(id)}?alt=media`))
  else if (TEXTO.test(tipo)) texto = (await llamarGoogleCrudo(db, `${API}/${encodeURIComponent(id)}?alt=media`)).toString('utf8')
  else throw new Error(`Ese archivo (${tipo}) no tiene texto que leer.`)
  return { nombre: meta.name, texto: texto.replace(/^﻿/, ''), link: meta.webViewLink ?? null, modificado: meta.modifiedTime ?? null }
}

/** El id de un archivo desde su link de Drive o Docs (o el id suelto). */
export function idDeArchivo(entrada: unknown): string {
  // Sin nada (el modelo mandó el link con otro nombre de parámetro) daba «Cannot read properties of undefined (reading
  // 'trim')» y no decía qué faltaba (Fragua #216).
  const x = String(entrada ?? '').trim()
  if (!x) throw new Error('Falta el archivo: pasá el link de Drive o su id.')
  const m = /\/d\/([a-zA-Z0-9_-]{15,})/.exec(x) ?? /[?&]id=([a-zA-Z0-9_-]{15,})/.exec(x) ?? /\/folders\/([a-zA-Z0-9_-]{15,})/.exec(x)
  const id = m?.[1] ?? x
  if (!/^[a-zA-Z0-9_-]{15,}$/.test(id)) throw new Error('No reconozco ese archivo: pasá el link de Drive o su id.')
  return id
}

// ─── carpetas de su Drive → el corpus ───────────────────────────────────

type Carpeta = { id: string; nombre: string }
export const carpetasCorpus = (db: Db): Carpeta[] => { try { return JSON.parse(ajuste(db, 'drive_corpus') ?? '[]') } catch { return [] } }
export function sumarCarpetaCorpus(db: Db, c: Carpeta) {
  const xs = carpetasCorpus(db).filter((x) => x.id !== c.id)
  fijarAjuste(db, 'drive_corpus', JSON.stringify([...xs, { id: idDeArchivo(c.id), nombre: String(c.nombre).slice(0, 120) }]))
  return carpetasCorpus(db)
}
export function sacarCarpetaCorpus(db: Db, id: string) {
  fijarAjuste(db, 'drive_corpus', JSON.stringify(carpetasCorpus(db).filter((x) => x.id !== id)))
  return carpetasCorpus(db)
}

type Archivo = { id: string; name: string; mimeType: string; modifiedTime: string; webViewLink?: string }
async function listar(db: Db, carpetaId: string, profundidad = 0, max = 400, out: (Archivo & { carpeta: string })[] = [], nombre = '', carpetas?: Map<string, string>): Promise<(Archivo & { carpeta: string })[]> {
  carpetas?.set(carpetaId, nombre)
  let pagina: string | undefined
  do {
    const q = new URLSearchParams({ q: `'${carpetaId}' in parents and trashed = false`, fields: 'nextPageToken,files(id,name,mimeType,modifiedTime,webViewLink)', pageSize: '200', ...(pagina ? { pageToken: pagina } : {}) })
    const r = await llamarGoogle<{ files: Archivo[]; nextPageToken?: string }>(db, `${API}?${q}`)
    for (const f of r.files ?? []) {
      if (out.length >= max) return out
      if (f.mimeType === CARPETA) { if (profundidad < 3) await listar(db, f.id, profundidad + 1, max, out, nombre ? `${nombre}/${f.name}` : f.name, carpetas) }
      else if (legible(f.mimeType)) out.push({ ...f, carpeta: nombre })
    }
    pagina = r.nextPageToken
  } while (pagina && out.length < max)
  return out
}

const CAMBIOS = 'https://www.googleapis.com/drive/v3/changes'
const SEMANA = 7 * 86_400_000
type Resultado = { nuevos: number; actualizados: number; retirados: number; errores: number; modo: 'completo' | 'cambios' }

/** Un archivo de sus carpetas, al corpus: entra si es nuevo, se actualiza si cambió, no se toca si no. */
async function alCorpus(db: Db, f: Archivo & { carpeta: string }, raiz: string, res: Resultado) {
  const ya = piezaPorOrigen(db, `drive:${f.id}`)
  if (ya && (ya.meta as Record<string, unknown> | null)?.modificado === f.modifiedTime) return
  try {
    const { texto } = await textoDeArchivo(db, f.id, f.mimeType)
    const contenido = texto.trim().slice(0, 200_000)
    if (!contenido) return
    if (ya) {
      db.prepare(`UPDATE corpus SET contenido = ?, titulo = ?, meta = json_set(COALESCE(meta, '{}'), '$.modificado', ?) WHERE id = ?`).run(contenido, f.name.slice(0, 300), f.modifiedTime, ya.id)
      res.actualizados++
    } else {
      asegurarFuente(db, { id: 'drive', nombre: 'Su Drive', nivel: 'propia', descripcion: 'Los documentos de las carpetas de Google Drive que él eligió.' })
      ingerir(db, { fuente: 'drive', titulo: f.name, contenido, url: f.webViewLink ?? null, fecha: f.modifiedTime.slice(0, 10), origenId: `drive:${f.id}`, dominio: f.carpeta || raiz, meta: { modificado: f.modifiedTime, drive: f.id, carpeta: f.carpeta || raiz }, por: 'drive' })
      res.nuevos++
    }
  } catch (e) {
    res.errores++
    console.error('  drive → corpus:', f.name, e instanceof Error ? e.message : e)
  }
}

/**
 * Las carpetas elegidas, al corpus (Fragua #136). La primera vez (y una vez por semana, o si cambió qué carpetas
 * eligió) recorre todo y guarda un marcador de la API de cambios de Drive; las demás pide solo lo que cambió desde el
 * marcador: lo nuevo entra, lo editado se actualiza y lo que borró en Drive se retira del corpus (con su rastro).
 */
export async function sincronizarCorpus(db: Db, o: { completo?: boolean; ahora?: number } = {}): Promise<Resultado> {
  const ahora = o.ahora ?? Date.now()
  const res: Resultado = { nuevos: 0, actualizados: 0, retirados: 0, errores: 0, modo: 'cambios' }
  if (!googleConectado(db)) return res
  const propia = ajuste(db, `drive_carpeta:${RAIZ}`)
  const raices = carpetasCorpus(db).filter((c) => c.id !== propia)
  const firma = raices.map((c) => c.id).sort().join(',')
  const marcador = ajuste(db, 'drive_cambios_token')
  const conocidas = new Map<string, string>(Object.entries(JSON.parse(ajuste(db, 'drive_corpus_carpetas') ?? '{}')))
  const alDia = !o.completo && marcador && ajuste(db, 'drive_corpus_firma') === firma && ahora - (Number(ajuste(db, 'drive_completo_en')) || 0) < SEMANA
  if (alDia) {
    try {
      let pagina: string | undefined = marcador
      let nuevo: string | undefined
      while (pagina) {
        const q = new URLSearchParams({ pageToken: pagina, pageSize: '200', includeRemoved: 'true', spaces: 'drive', fields: 'nextPageToken,newStartPageToken,changes(fileId,removed,file(id,name,mimeType,modifiedTime,webViewLink,parents,trashed))' })
        const r = await llamarGoogle<{ nextPageToken?: string; newStartPageToken?: string; changes?: { fileId: string; removed?: boolean; file?: Archivo & { parents?: string[]; trashed?: boolean } }[] }>(db, `${CAMBIOS}?${q}`)
        for (const ch of r.changes ?? []) {
          const f = ch.file
          if (ch.removed || f?.trashed) {
            const ya = piezaPorOrigen(db, `drive:${ch.fileId}`)
            if (ya && ya.estado !== 'retirada') { retirarPieza(db, ya.id, 'Se borró de su Drive', 'drive', ahora); res.retirados++ }
            continue
          }
          const padre = f?.parents?.find((x) => conocidas.has(x))
          if (!f || padre === undefined) continue
          const ruta = conocidas.get(padre)!
          if (f.mimeType === CARPETA) {
            // Una carpeta nueva adentro de las suyas: se recorre entera.
            for (const g of await listar(db, f.id, 1, 400, [], ruta ? `${ruta}/${f.name}` : f.name, conocidas)) await alCorpus(db, g, ruta, res)
          } else if (legible(f.mimeType)) await alCorpus(db, { ...f, carpeta: ruta }, ruta, res)
        }
        pagina = r.nextPageToken
        nuevo = r.newStartPageToken ?? nuevo
      }
      if (nuevo) fijarAjuste(db, 'drive_cambios_token', nuevo)
      fijarAjuste(db, 'drive_corpus_carpetas', JSON.stringify(Object.fromEntries(conocidas)))
      fijarAjuste(db, 'drive_sincronizado', String(ahora))
      return res
    } catch (e) {
      // Un marcador vencido o inválido: se rehace todo.
      if (![400, 404, 410].includes((e as { status?: number }).status ?? 0)) throw e
    }
  }
  res.modo = 'completo'
  // El marcador se pide ANTES de recorrer: lo que cambie mientras tanto entra en la próxima.
  const inicio = await llamarGoogle<{ startPageToken: string }>(db, `${CAMBIOS}/startPageToken`)
  const carpetas = new Map<string, string>()
  for (const c of raices) for (const f of await listar(db, c.id, 0, 400, [], c.nombre, carpetas)) await alCorpus(db, f, c.nombre, res)
  fijarAjuste(db, 'drive_cambios_token', inicio.startPageToken)
  fijarAjuste(db, 'drive_corpus_firma', firma)
  fijarAjuste(db, 'drive_corpus_carpetas', JSON.stringify(Object.fromEntries(carpetas)))
  fijarAjuste(db, 'drive_completo_en', String(ahora))
  fijarAjuste(db, 'drive_sincronizado', String(ahora))
  return res
}

// ─── el estado, para la pantalla ────────────────────────────────────────

export function estadoDrive(db: Db) {
  const raiz = ajuste(db, `drive_carpeta:${RAIZ}`)
  const cola = db.prepare(`SELECT SUM(CASE WHEN hecho = 0 THEN 1 ELSE 0 END) AS pendientes, SUM(hecho) AS subidos FROM drive_cola`).get() as { pendientes: number | null; subidos: number | null }
  const error = (db.prepare(`SELECT error FROM drive_cola WHERE hecho = 0 AND error IS NOT NULL ORDER BY id DESC LIMIT 1`).get() as { error: string } | undefined)?.error ?? null
  return {
    puedeEscribir: puedeEscribir(db),
    completo: driveCompleto(db),
    carpeta: raiz ? `https://drive.google.com/drive/folders/${raiz}` : null,
    medios: ajuste(db, 'drive_medios') !== '0',
    conversaciones: ajuste(db, 'drive_conversaciones') !== '0',
    cola: { pendientes: cola.pendientes ?? 0, subidos: cola.subidos ?? 0, error },
    corpus: carpetasCorpus(db),
    piezas: (db.prepare(`SELECT COUNT(*) AS n FROM corpus WHERE fuente = 'drive'`).get() as { n: number }).n,
    sincronizado: Number(ajuste(db, 'drive_sincronizado')) || null,
  }
}
