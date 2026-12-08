/**
 * Google Sheets y la búsqueda en Drive (plan v35). Mastropiero encuentra una planilla por nombre, la lee, escribe un
 * rango, agrega filas o crea una nueva. Los valores van «como si los escribiera él» (USER_ENTERED): una fórmula sigue
 * siendo fórmula y una fecha, fecha.
 */
import type { Db } from '../db.ts'
import { llamarGoogle } from './oauth.ts'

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

/** Leer una planilla: sin rango, sus pestañas y las primeras 200 filas de la primera. */
export async function leerHoja(db: Db, hoja: string, r?: string) {
  const id = idDeHoja(hoja)
  const meta = await llamarGoogle<any>(db, `${SHEETS}/${id}?fields=properties.title,sheets.properties(title,gridProperties(rowCount,columnCount))`)
  const pestanas = (meta.sheets ?? []).map((s: any) => ({ nombre: s.properties.title, filas: s.properties.gridProperties?.rowCount, columnas: s.properties.gridProperties?.columnCount }))
  const cual = r || `'${pestanas[0]?.nombre ?? 'Hoja 1'}'!A1:Z200`
  const v = await llamarGoogle<any>(db, `${SHEETS}/${id}/values/${rango(cual)}`)
  return { id, titulo: meta.properties?.title, link: link(id), pestanas, rango: v.range, valores: v.values ?? [] }
}

/** La pestaña que nombra un rango A1 («'Por persona'!A1» → «Por persona»; «Hoja 2!B3» → «Hoja 2»), o null si no nombra ninguna. */
export function pestanaDe(r: string): string | null {
  const m = /^\s*(?:'((?:[^']|'')+)'|([^!']+))!/.exec(r)
  return m ? (m[1]?.replace(/''/g, "'") ?? m[2]!.trim()) : null
}
/** Google no encuentra la pestaña del rango («Unable to parse range: 'X'!A1»). */
const sinPestana = (e: unknown) => /unable to parse range/i.test(e instanceof Error ? e.message : String(e))

/**
 * Fragua #403: si el rango apunta a una pestaña que todavía no existe, se crea y se vuelve a intentar (antes fallaba
 * con «Unable to parse range» y no se podía entregar un archivo con varias pestañas).
 */
async function conPestana<T extends object>(db: Db, id: string, r: string, f: () => Promise<T>): Promise<T & { pestanaCreada?: string }> {
  try {
    return (await f()) as T & { pestanaCreada?: string }
  } catch (e) {
    const nombre = pestanaDe(r)
    if (!nombre || !sinPestana(e)) throw e
    await crearPestana(db, id, nombre)
    return { ...(await f()), pestanaCreada: nombre }
  }
}

/** Escribir un rango (reemplaza lo que había ahí). Si la pestaña no existe, la crea. */
export async function escribirHoja(db: Db, hoja: string, r: string, valores: unknown[][]) {
  const id = idDeHoja(hoja)
  return conPestana(db, id, r, async () => {
    const x = await llamarGoogle<any>(db, `${SHEETS}/${id}/values/${rango(r)}?valueInputOption=USER_ENTERED`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ values: valores }) })
    return { id, link: link(id), rango: x.updatedRange as string, celdas: (x.updatedCells ?? 0) as number }
  })
}

/** Agregar filas al final de una tabla (o de una pestaña). Si la pestaña no existe, la crea. */
export async function agregarFilas(db: Db, hoja: string, r: string, filas: unknown[][]) {
  const id = idDeHoja(hoja)
  return conPestana(db, id, r, async () => {
    const x = await llamarGoogle<any>(db, `${SHEETS}/${id}/values/${rango(r)}:append?valueInputOption=USER_ENTERED&insertDataOption=INSERT_ROWS`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ values: filas }) })
    return { id, link: link(id), rango: x.updates?.updatedRange as string, filas: (x.updates?.updatedRows ?? 0) as number }
  })
}

/**
 * Una pestaña nueva en una planilla que ya existe (Fragua #403), con filas si se las pasa. Si ya hay una con ese nombre
 * no se duplica: se usa esa (y las filas se escriben desde A1).
 */
export async function crearPestana(db: Db, hoja: string, nombre: string, filas: unknown[][] = []) {
  const id = idDeHoja(hoja)
  const titulo = nombre.trim().slice(0, 100)
  if (!titulo) throw new Error('Falta el nombre de la pestaña.')
  if (/[[\]*?:/\\]/.test(titulo)) throw new Error('El nombre de la pestaña no puede llevar [ ] * ? : / \\')
  let ya = false
  let sheetId: number | null = null
  try {
    const x = await llamarGoogle<any>(db, `${SHEETS}/${id}:batchUpdate`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ requests: [{ addSheet: { properties: { title: titulo } } }] }) })
    sheetId = x.replies?.[0]?.addSheet?.properties?.sheetId ?? null
  } catch (e) {
    if (!/already exists|ya existe/i.test(e instanceof Error ? e.message : String(e))) throw e
    ya = true
  }
  const r = filas.length ? await escribirHoja(db, id, `'${titulo.replace(/'/g, "''")}'!A1`, filas) : null
  return { id, link: sheetId != null ? `${link(id)}#gid=${sheetId}` : link(id), pestana: titulo, yaExistia: ya, celdas: r?.celdas ?? 0 }
}

/**
 * Una planilla nueva en su Drive, con encabezados y filas si las hay. Con `pestanas`, nace con varias (bruto, una por
 * persona…), cada una con sus filas; las filas sueltas van a la primera.
 */
export async function crearHoja(db: Db, titulo: string, filas: unknown[][] = [], pestanas: { nombre: string; filas?: unknown[][] }[] = []) {
  if (!titulo.trim()) throw new Error('Falta el nombre de la planilla.')
  const nombres = [...new Set(pestanas.map((p) => String(p?.nombre ?? '').trim().slice(0, 100)).filter(Boolean))]
  const cuerpo = { properties: { title: titulo.trim() }, ...(nombres.length ? { sheets: nombres.map((n) => ({ properties: { title: n } })) } : {}) }
  const x = await llamarGoogle<any>(db, SHEETS, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(cuerpo) })
  const id = x.spreadsheetId as string
  const primera = x.sheets?.[0]?.properties?.title ?? nombres[0] ?? 'Hoja 1'
  if (filas.length) await escribirHoja(db, id, `'${primera.replace(/'/g, "''")}'!A1`, filas)
  for (const p of pestanas) if (p?.filas?.length && String(p.nombre ?? '').trim()) await escribirHoja(db, id, `'${String(p.nombre).trim().slice(0, 100).replace(/'/g, "''")}'!A1`, p.filas)
  return { id, titulo: titulo.trim(), link: link(id), filas: filas.length, pestanas: nombres.length ? nombres : [primera] }
}
