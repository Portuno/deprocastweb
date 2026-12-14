/**
 * Google Sheets y la búsqueda en Drive (plan v35). Mastropiero encuentra una planilla por nombre, la lee, escribe un
 * rango, agrega filas o crea una nueva. Los valores van «como si los escribiera él» (USER_ENTERED): una fórmula sigue
 * siendo fórmula y una fecha, fecha.
 */
import type { Db } from '../db.ts'
import { llamarGoogle, llamarGoogleCrudo } from './oauth.ts'

const SHEETS = 'https://sheets.googleapis.com/v4/spreadsheets'
const DRIVE = 'https://www.googleapis.com/drive/v3/files'

/** El id de una planilla, desde el link entero o el id suelto. */
export function idDeHoja(x: string): string {
  const m = /\/spreadsheets\/d\/([a-zA-Z0-9_-]{20,})/.exec(x)
  const id = m?.[1] ?? x.trim()
  if (!/^[a-zA-Z0-9_-]{20,}$/.test(id)) throw new Error('No reconozco esa planilla: pasá el link o su id.')
  return id
}
const link = (id: string) => `https://docs.google.com/spreadsheets/d/${id}/edit`
const rango = (r: string) => encodeURIComponent(r)

const TIPOS: Record<string, string> = {
  planilla: 'application/vnd.google-apps.spreadsheet',
  documento: 'application/vnd.google-apps.document',
  presentacion: 'application/vnd.google-apps.presentation',
  carpeta: 'application/vnd.google-apps.folder',
  pdf: 'application/pdf',
}

/** Buscar en su Drive por nombre (y tipo): lo más reciente primero. */
export async function buscarEnDrive(db: Db, consulta: string, tipo?: string, limite = 15) {
  const partes = [`name contains '${consulta.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`, 'trashed = false']
  if (tipo && TIPOS[tipo]) partes.push(`mimeType = '${TIPOS[tipo]}'`)
  const q = new URLSearchParams({ q: partes.join(' and '), fields: 'files(id,name,mimeType,modifiedTime,webViewLink)', pageSize: String(Math.min(limite, 50)), orderBy: 'modifiedTime desc' })
  const r = await llamarGoogle<any>(db, `${DRIVE}?${q}`)
  return (r.files ?? []).map((f: any) => ({ id: f.id, nombre: f.name, tipo: Object.entries(TIPOS).find(([, m]) => m === f.mimeType)?.[0] ?? f.mimeType, modificado: f.modifiedTime, link: f.webViewLink }))
}

/**
 * Leer una planilla: sin rango, sus pestañas y las primeras 200 filas de la primera. Fragua #421: si es un .xlsx, .ods
 * o .csv subido a Drive (Sheets no los abre: «The document must not be an Office file»), se baja y se lee igual, con
 * la misma forma de respuesta.
 */
export type LecturaHoja = {
  id: string; titulo: string; link: string | null; pestanas: { nombre: string; filas?: number; columnas?: number }[]; rango: string; valores: unknown[][]
  /** Si es un archivo de Office (xlsx, ods, csv, tsv) y no una planilla de Google. */
  formato?: string; nota?: string
}
export async function leerHoja(db: Db, hoja: string, r?: string): Promise<LecturaHoja> {
  // Un link de Drive a un archivo (/file/d/…) no es de Sheets: directo a leerlo como archivo.
  if (!/\/spreadsheets\/d\//.test(hoja) && /\/file\/d\/|[?&]id=/.test(hoja)) return leerHojaDeArchivo(db, hoja, r)
  const id = idDeHoja(hoja)
  let meta: any
  try {
    meta = await llamarGoogle<any>(db, `${SHEETS}/${id}?fields=properties.title,sheets.properties(title,gridProperties(rowCount,columnCount))`)
  } catch (e) {
    if (/office file|not supported for this document|FAILED_PRECONDITION|not a spreadsheet|404|not found/i.test(e instanceof Error ? e.message : String(e))) return leerHojaDeArchivo(db, id, r)
    throw e
  }
  const pestanas = (meta.sheets ?? []).map((s: any) => ({ nombre: s.properties.title, filas: s.properties.gridProperties?.rowCount, columnas: s.properties.gridProperties?.columnCount }))
  const cual = r || `'${pestanas[0]?.nombre ?? 'Hoja 1'}'!A1:Z200`
  const v = await llamarGoogle<any>(db, `${SHEETS}/${id}/values/${rango(cual)}`)
  return { id, titulo: meta.properties?.title, link: link(id), pestanas, rango: v.range, valores: v.values ?? [] }
}

/** Una planilla que es un archivo (xlsx, ods, csv, tsv) en su Drive: se baja y se lee sin Sheets. */
export async function leerHojaDeArchivo(db: Db, archivo: string, r?: string): Promise<LecturaHoja> {
  const { idDeArchivo } = await import('./drive.ts')
  const { esPlanilla, pestanasDe, recortarRango, tipoOffice } = await import('./office.ts')
  const id = idDeArchivo(archivo)
  const meta = await llamarGoogle<{ name: string; mimeType: string; webViewLink?: string }>(db, `${DRIVE}/${encodeURIComponent(id)}?fields=name,mimeType,webViewLink`)
  const tipo = tipoOffice(meta.mimeType, meta.name)
  if (meta.mimeType === TIPOS.planilla) return leerHoja(db, `https://docs.google.com/spreadsheets/d/${id}`, r)
  if (!tipo || !esPlanilla(tipo)) throw new Error(`«${meta.name}» no es una planilla (${meta.mimeType}): para leerlo, leer_de_drive.`)
  const buf = await llamarGoogleCrudo(db, `${DRIVE}/${encodeURIComponent(id)}?alt=media`)
  const pestanas = pestanasDe(buf, tipo, meta.name)
  const corte = recortarRango(pestanas, r)
  return {
    id, titulo: meta.name, link: meta.webViewLink ?? null, formato: tipo,
    pestanas: pestanas.map((p) => ({ nombre: p.nombre, filas: p.valores.length, columnas: Math.max(0, ...p.valores.map((f) => f.length)) })),
    rango: corte.rango, valores: corte.valores,
    nota: `Es un archivo .${tipo} (no una planilla de Google): lo leí tal cual está en Drive. Para escribirle, hay que convertirlo a planilla de Google.`,
  }
}

/** La pestaña que nombra un rango A1 («'Por persona'!A1» o «Damnificados!B2»), o null si no nombra ninguna. */
export function pestanaDe(r: string): string | null {
  const m = /^'((?:[^']|'')+)'!/.exec(r) ?? /^([^!']+)!/.exec(r)
  return m ? m[1].replace(/''/g, "'") : null
}
/** Fragua #403: el nombre de una pestaña en un rango, con comillas (y las comillas de adentro dobladas). */
export const enPestana = (nombre: string, celda = 'A1') => `'${nombre.replace(/'/g, "''")}'!${celda}`

/** Fragua #403: suma una pestaña a una planilla que ya existe. Si ya estaba, no falla: la devuelve. */
export async function crearPestana(db: Db, hoja: string, nombre: string) {
  const id = idDeHoja(hoja)
  const n = nombre.trim().slice(0, 100)
  if (!n) throw new Error('Falta el nombre de la pestaña.')
  try {
    const x = await llamarGoogle<any>(db, `${SHEETS}/${id}:batchUpdate`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ requests: [{ addSheet: { properties: { title: n } } }] }) })
    return { id, link: link(id), pestana: n, nueva: true, gid: x.replies?.[0]?.addSheet?.properties?.sheetId ?? null }
  } catch (e) {
    if (/already exists|ya existe/i.test(e instanceof Error ? e.message : String(e))) return { id, link: link(id), pestana: n, nueva: false, gid: null }
    throw e
  }
}

/** Si Google no entiende el rango porque la pestaña no existe, se crea y se vuelve a pedir (una vez). */
async function conPestana<T>(db: Db, hoja: string, r: string, pedir: () => Promise<T>): Promise<T> {
  try { return await pedir() } catch (e) {
    const p = pestanaDe(r)
    if (!p || !/unable to parse range/i.test(e instanceof Error ? e.message : String(e))) throw e
    await crearPestana(db, hoja, p)
    return pedir()
  }
}

/** Escribir un rango (reemplaza lo que había ahí). Si la pestaña del rango no existe, la crea. */
export async function escribirHoja(db: Db, hoja: string, r: string, valores: unknown[][]) {
  const id = idDeHoja(hoja)
  const x = await conPestana(db, hoja, r, () => llamarGoogle<any>(db, `${SHEETS}/${id}/values/${rango(r)}?valueInputOption=USER_ENTERED`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ values: valores }) }))
  return { id, link: link(id), rango: x.updatedRange, celdas: x.updatedCells ?? 0 }
}

/** Agregar filas al final de una tabla (o de una pestaña). Si la pestaña no existe, la crea. */
export async function agregarFilas(db: Db, hoja: string, r: string, filas: unknown[][]) {
  const id = idDeHoja(hoja)
  const x = await conPestana(db, hoja, r, () => llamarGoogle<any>(db, `${SHEETS}/${id}/values/${rango(r)}:append?valueInputOption=USER_ENTERED&insertDataOption=INSERT_ROWS`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ values: filas }) }))
  return { id, link: link(id), rango: x.updates?.updatedRange, filas: x.updates?.updatedRows ?? 0 }
}

/**
 * Una planilla nueva en su Drive, con encabezados y filas si las hay. pestanas (Fragua #403): varias de una vez («bruto»,
 * una por persona…), cada una con sus filas; la primera de la lista es la primera pestaña.
 */
export async function crearHoja(db: Db, titulo: string, filas: unknown[][] = [], pestanas: { nombre: string; filas?: unknown[][] }[] = []) {
  if (!titulo.trim()) throw new Error('Falta el nombre de la planilla.')
  const conNombre = pestanas.map((p) => ({ nombre: String(p.nombre ?? '').trim().slice(0, 100), filas: Array.isArray(p.filas) ? p.filas : [] })).filter((p) => p.nombre)
  const cuerpo: any = { properties: { title: titulo.trim() } }
  if (conNombre.length) cuerpo.sheets = conNombre.map((p) => ({ properties: { title: p.nombre } }))
  const x = await llamarGoogle<any>(db, SHEETS, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(cuerpo) })
  const id = x.spreadsheetId as string
  if (filas.length) await escribirHoja(db, id, enPestana(conNombre[0]?.nombre ?? x.sheets?.[0]?.properties?.title ?? 'Hoja 1'), filas)
  for (const p of conNombre) if (p.filas.length) await escribirHoja(db, id, enPestana(p.nombre), p.filas)
  return { id, titulo: titulo.trim(), link: link(id), filas: filas.length, pestanas: conNombre.map((p) => p.nombre) }
}
