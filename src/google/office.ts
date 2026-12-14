/**
 * Los archivos de Office (y sus primos abiertos) que están en su Drive, leídos sin dependencias (Fragua #421).
 *
 * Google Sheets no abre un .xlsx subido tal cual («The document must not be an Office file») y Drive no exporta su
 * texto, así que Deprocast no podía leer justo las planillas con las que se trabaja a diario. Un .xlsx, .docx, .pptx o
 * .ods/.odt/.odp es un zip con XML adentro: se baja por la API de Drive y se lee acá, con el lector de zip del Takeout.
 * Lo que vuelve tiene la misma forma que leer_hoja (pestañas y valores) o que leer_de_drive (texto). Un CSV/TSV se lee
 * con su separador y su codificación detectados. Lo que no se puede abrir (cifrado con contraseña, un .xls o .doc del
 * formato binario viejo) se dice así, claro, en vez de un error genérico.
 */
import { zipDeBuffer, type Zip } from '../takeout/zip.ts'

export type Pestana = { nombre: string; valores: string[][] }
export type TipoOffice = 'xlsx' | 'ods' | 'docx' | 'odt' | 'pptx' | 'odp' | 'csv' | 'tsv' | 'xls' | 'doc' | 'ppt'

const POR_MIME: Record<string, TipoOffice> = {
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'xlsx',
  'application/vnd.ms-excel.sheet.macroenabled.12': 'xlsx',
  'application/vnd.oasis.opendocument.spreadsheet': 'ods',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx',
  'application/vnd.oasis.opendocument.text': 'odt',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation': 'pptx',
  'application/vnd.oasis.opendocument.presentation': 'odp',
  'text/csv': 'csv', 'text/tab-separated-values': 'tsv',
  'application/vnd.ms-excel': 'xls', 'application/msword': 'doc', 'application/vnd.ms-powerpoint': 'ppt',
}

/** Qué es, por su MIME o (si Drive dice octet-stream o nada) por su extensión. null: no es de Office. */
export function tipoOffice(mime: string | null | undefined, nombre = ''): TipoOffice | null {
  const m = String(mime ?? '').toLowerCase()
  if (POR_MIME[m]) return POR_MIME[m]
  if (m.startsWith('application/vnd.google-apps')) return null // nativo de Google: se exporta, no se baja
  const ext = /\.([a-z0-9]{2,5})$/i.exec(nombre)?.[1]?.toLowerCase() ?? ''
  const porExt: Record<string, TipoOffice> = { xlsx: 'xlsx', xlsm: 'xlsx', ods: 'ods', docx: 'docx', odt: 'odt', pptx: 'pptx', odp: 'odp', csv: 'csv', tsv: 'tsv', xls: 'xls', doc: 'doc', ppt: 'ppt' }
  return porExt[ext] ?? null
}

export const esPlanilla = (t: TipoOffice | null) => t === 'xlsx' || t === 'ods' || t === 'csv' || t === 'tsv' || t === 'xls'

// ─── lo que no se puede abrir ───────────────────────────────────────────

const OLE = Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1])

/** Por qué no se puede abrir (cifrado, formato binario viejo, no es un zip), o null si se puede. */
export function porQueNoSeAbre(buf: Buffer, tipo: TipoOffice): string | null {
  const ole = buf.subarray(0, 8).equals(OLE)
  if (tipo === 'xls' || tipo === 'doc' || tipo === 'ppt') {
    return `Es un .${tipo} del formato binario viejo de Office: no lo puedo leer por dentro. Abrilo en Drive con ${tipo === 'xls' ? 'Hojas de cálculo' : tipo === 'doc' ? 'Documentos' : 'Presentaciones'} de Google (o guardalo como .${tipo}x) y te lo leo.`
  }
  if (tipo === 'csv' || tipo === 'tsv') return null
  // Un .xlsx/.docx con contraseña ya no es un zip: Office lo guarda cifrado dentro de un contenedor OLE.
  if (ole) return `El archivo está protegido con contraseña (cifrado): no lo puedo abrir. Sacale la contraseña en Office, o pasámelo sin proteger.`
  if (buf.readUInt32LE(0) !== 0x04034b50) return `No es un .${tipo} válido (por dentro no es el zip que tendría que ser): puede estar dañado o tener otra extensión.`
  return null
}

// ─── XML mínimo ─────────────────────────────────────────────────────────

const ENT: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }
export const desescapar = (s: string) => s.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (_, e: string) => e[0] === '#' ? String.fromCodePoint(e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : Number(e.slice(1))) : ENT[e.toLowerCase()] ?? _)
const atributo = (tag: string, nombre: string) => { const m = new RegExp(`\\s${nombre}="([^"]*)"`).exec(tag); return m ? desescapar(m[1]) : null }
const leer = (z: Zip, ruta: string): string | null => { const e = z.entradas.find((x) => x.nombre === ruta || x.nombre === ruta.replace(/^\//, '')); return e ? z.leer(e).toString('utf8') : null }
/** El texto de los <t> (o <a:t>, <w:t>) de un tramo, en orden. */
const textos = (xml: string, tag = 't') => [...xml.matchAll(new RegExp(`<(?:\\w+:)?${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</(?:\\w+:)?${tag}>`, 'g'))].map((m) => desescapar(m[1]))

// ─── planillas ──────────────────────────────────────────────────────────

/** «C12» → columna 2 (desde 0) y fila 11. */
export function celda(ref: string): { col: number; fila: number } {
  const m = /^([A-Z]+)(\d+)$/i.exec(ref.replace(/\$/g, ''))
  if (!m) return { col: 0, fila: 0 }
  let col = 0
  for (const c of m[1].toUpperCase()) col = col * 26 + (c.charCodeAt(0) - 64)
  return { col: col - 1, fila: Number(m[2]) - 1 }
}

// Formatos de fecha de Excel: los de fábrica (14–22, 45–47) y los propios que tienen d, m o y fuera de comillas.
const FECHA_FABRICA = new Set([14, 15, 16, 17, 18, 19, 20, 21, 22, 45, 46, 47])
const esFormatoFecha = (codigo: string) => /[dmy]/i.test(codigo.replace(/"[^"]*"|\[[^\]]*\]|\\./g, '')) && !/^(general|0|#)/i.test(codigo)

/** Un número de serie de Excel como fecha (y hora, si tiene). */
export function fechaDeSerie(n: number, sistema1904 = false): string {
  const ms = Math.round((n - (sistema1904 ? -1462 : 0) - 25569) * 86_400_000)
  const d = new Date(ms)
  const f = `${String(d.getUTCDate()).padStart(2, '0')}/${String(d.getUTCMonth() + 1).padStart(2, '0')}/${d.getUTCFullYear()}`
  const hh = d.getUTCHours(), mm = d.getUTCMinutes()
  return n % 1 && (hh || mm) ? `${n >= 1 ? `${f} ` : ''}${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}` : f
}

/** Un número como lo mostraría la planilla, sin la cola de coma flotante (0.1+0.2). */
const numero = (v: string) => { const n = Number(v); return Number.isFinite(n) ? String(+n.toPrecision(15)) : v }

function pestanasXlsx(z: Zip): Pestana[] {
  const libro = leer(z, 'xl/workbook.xml') ?? ''
  const rels = leer(z, 'xl/_rels/workbook.xml.rels') ?? ''
  const destino = new Map([...rels.matchAll(/<Relationship\b[^>]*>/g)].map((m) => [atributo(m[0], 'Id') ?? '', atributo(m[0], 'Target') ?? '']))
  const sistema1904 = /date1904="(1|true)"/.test(libro)
  const compartidos = (() => {
    const xml = leer(z, 'xl/sharedStrings.xml')
    return xml ? [...xml.matchAll(/<si>([\s\S]*?)<\/si>/g)].map((m) => textos(m[1].replace(/<rPh\b[\s\S]*?<\/rPh>/g, '')).join('')) : []
  })()
  // Qué estilos son fechas.
  const estilos = leer(z, 'xl/styles.xml') ?? ''
  const propios = new Map([...estilos.matchAll(/<numFmt\b[^>]*>/g)].map((m) => [Number(atributo(m[0], 'numFmtId')), atributo(m[0], 'formatCode') ?? '']))
  const xfs = /<cellXfs\b[^>]*>([\s\S]*?)<\/cellXfs>/.exec(estilos)?.[1] ?? ''
  const fechaPorEstilo = [...xfs.matchAll(/<xf\b[^>]*?\/?>/g)].map((m) => { const id = Number(atributo(m[0], 'numFmtId') ?? 0); return FECHA_FABRICA.has(id) || (propios.has(id) && esFormatoFecha(propios.get(id)!)) })
  const hojas = [...libro.matchAll(/<sheet\b[^>]*>/g)].map((m) => ({ nombre: atributo(m[0], 'name') ?? 'Hoja', rid: atributo(m[0], 'r:id') ?? '' }))
  return hojas.map((h) => {
    const t = destino.get(h.rid) ?? ''
    const ruta = t.startsWith('/') ? t.slice(1) : `xl/${t.replace(/^\.\//, '')}`
    const xml = leer(z, ruta) ?? ''
    const filas: string[][] = []
    for (const c of xml.matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const attrs = c[1], dentro = c[2] ?? ''
      const ref = atributo(` ${attrs}`, 'r')
      if (!ref) continue
      const { col, fila } = celda(ref)
      const tipo = atributo(` ${attrs}`, 't') ?? 'n'
      const v = /<v>([\s\S]*?)<\/v>/.exec(dentro)?.[1]
      let valor = ''
      if (tipo === 's') valor = compartidos[Number(v)] ?? ''
      else if (tipo === 'inlineStr') valor = textos(dentro).join('')
      else if (tipo === 'b') valor = v === '1' ? 'VERDADERO' : 'FALSO'
      else if (tipo === 'str' || tipo === 'e') valor = desescapar(v ?? '')
      else if (v != null) {
        const s = Number(atributo(` ${attrs}`, 's') ?? 0)
        valor = fechaPorEstilo[s] && Number.isFinite(Number(v)) ? fechaDeSerie(Number(v), sistema1904) : numero(v)
      }
      if (valor === '') continue
      while (filas.length <= fila) filas.push([])
      const f = filas[fila]
      while (f.length < col) f.push('')
      f[col] = valor
    }
    return { nombre: h.nombre, valores: filas }
  })
}

function pestanasOds(z: Zip): Pestana[] {
  const xml = leer(z, 'content.xml') ?? ''
  return [...xml.matchAll(/<table:table\b([^>]*)>([\s\S]*?)<\/table:table>/g)].map((t) => {
    const filas: string[][] = []
    for (const r of t[2].matchAll(/<table:table-row\b([^>]*?)(?:\/>|>([\s\S]*?)<\/table:table-row>)/g)) {
      const repite = Math.min(Number(atributo(` ${r[1]}`, 'table:number-rows-repeated') ?? 1), 1000)
      const fila: string[] = []
      for (const c of (r[2] ?? '').matchAll(/<table:(?:covered-)?table-cell\b([^>]*?)(?:\/>|>([\s\S]*?)<\/table:(?:covered-)?table-cell>)/g)) {
        const n = Math.min(Number(atributo(` ${c[1]}`, 'table:number-columns-repeated') ?? 1), 200)
        const valor = [...(c[2] ?? '').matchAll(/<text:p\b[^>]*>([\s\S]*?)<\/text:p>/g)].map((p) => desescapar(p[1].replace(/<text:s\b[^>]*\/>/g, ' ').replace(/<[^>]+>/g, ''))).join('\n')
        for (let i = 0; i < n; i++) fila.push(valor)
      }
      while (fila.length && fila[fila.length - 1] === '') fila.pop()
      for (let i = 0; i < repite; i++) filas.push([...fila])
    }
    while (filas.length && !filas[filas.length - 1].length) filas.pop()
    return { nombre: atributo(` ${t[1]}`, 'table:name') ?? 'Hoja', valores: filas }
  })
}

// ─── CSV y TSV ──────────────────────────────────────────────────────────

/** UTF-8 (con o sin BOM) o, si no lo es, Latin-1/Windows-1252 (el CSV que exporta un Excel en castellano). */
export function decodificar(buf: Buffer): string {
  if (buf[0] === 0xff && buf[1] === 0xfe) return buf.subarray(2).toString('utf16le')
  const utf8 = buf.toString('utf8')
  return utf8.includes('�') ? new TextDecoder('windows-1252').decode(buf) : utf8.replace(/^﻿/, '')
}

/** El separador que más se repite, parejo, en las primeras líneas (fuera de comillas). */
export function separadorDe(texto: string): string {
  const lineas = texto.split(/\r?\n/).filter((l) => l.trim()).slice(0, 20)
  const cuenta = (l: string, s: string) => l.replace(/"[^"]*"/g, '').split(s).length - 1
  let mejor = ',', puntos = -1
  for (const s of ['\t', ';', ',', '|']) {
    const ns = lineas.map((l) => cuenta(l, s))
    const min = Math.min(...ns)
    const parejo = ns.filter((n) => n === ns[0]).length / Math.max(ns.length, 1)
    const p = min > 0 ? min * parejo : 0
    if (p > puntos) { mejor = s; puntos = p }
  }
  return mejor
}

export function filasDeCsv(texto: string, sep = separadorDe(texto)): string[][] {
  const filas: string[][] = []
  let fila: string[] = [], campo = '', comillas = false
  for (let i = 0; i < texto.length; i++) {
    const c = texto[i]
    if (comillas) {
      if (c === '"' && texto[i + 1] === '"') { campo += '"'; i++ } else if (c === '"') comillas = false; else campo += c
    } else if (c === '"' && campo === '') comillas = true
    else if (c === sep) { fila.push(campo); campo = '' }
    else if (c === '\n' || c === '\r') { if (c === '\r' && texto[i + 1] === '\n') i++; fila.push(campo); filas.push(fila); fila = []; campo = '' }
    else campo += c
  }
  if (campo || fila.length) { fila.push(campo); filas.push(fila) }
  return filas
}

// ─── lo que se le pide ──────────────────────────────────────────────────

/** Las pestañas de una planilla de Office (xlsx, ods, csv, tsv). Tira el motivo claro si no se puede abrir. */
export function pestanasDe(buf: Buffer, tipo: TipoOffice, nombre = 'Hoja 1'): Pestana[] {
  const no = porQueNoSeAbre(buf, tipo)
  if (no) throw new Error(no)
  if (tipo === 'csv' || tipo === 'tsv') { const t = decodificar(buf); return [{ nombre: nombre.replace(/\.(csv|tsv)$/i, ''), valores: filasDeCsv(t, tipo === 'tsv' ? '\t' : separadorDe(t)) }] }
  const z = zipDeBuffer(buf)
  try { return tipo === 'ods' ? pestanasOds(z) : pestanasXlsx(z) } finally { z.cerrar() }
}

/** El rango A1 («'Gastos'!A1:F50», «B2:D9» o solo la pestaña) aplicado a unas pestañas. Sin rango: la primera, 200 filas. */
export function recortarRango(pestanas: Pestana[], r?: string | null): { pestana: Pestana; rango: string; valores: string[][] } {
  const m = r ? /^(?:'((?:[^']|'')+)'|([^!]+))?!?([A-Z]+\d+)?(?::([A-Z]+\d+))?$/i.exec(r.trim()) : null
  const nombre = m ? (m[1]?.replace(/''/g, "'") ?? m[2] ?? null) : null
  const sinCeldas = r && !r.includes('!') && !/^[A-Z]+\d+(:[A-Z]+\d+)?$/i.test(r.trim()) ? r.trim().replace(/^'|'$/g, '') : null
  const pestana = pestanas.find((p) => p.nombre === (sinCeldas ?? nombre)) ?? pestanas.find((p) => p.nombre.toLowerCase() === String(sinCeldas ?? nombre ?? '').toLowerCase()) ?? pestanas[0]
  if (!pestana) return { pestana: { nombre: 'Hoja 1', valores: [] }, rango: '', valores: [] }
  const desde = m?.[3] ? celda(m[3]) : { col: 0, fila: 0 }
  const hasta = m?.[4] ? celda(m[4]) : m?.[3] ? desde : { col: 25, fila: 199 }
  const valores = pestana.valores.slice(desde.fila, hasta.fila + 1).map((f) => f.slice(desde.col, hasta.col + 1))
  while (valores.length && !valores[valores.length - 1].some((x) => x !== '')) valores.pop()
  const letra = (n: number) => { let s = ''; for (n++; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s; return s }
  return { pestana, rango: `'${pestana.nombre}'!${letra(desde.col)}${desde.fila + 1}:${letra(hasta.col)}${desde.fila + Math.max(valores.length, 1)}`, valores }
}

/** El texto de un documento o presentación de Office (o de una planilla, por pestañas). */
export function textoDe(buf: Buffer, tipo: TipoOffice, nombre = ''): string {
  if (esPlanilla(tipo)) {
    return pestanasDe(buf, tipo, nombre).map((p) => `## ${p.nombre}\n${p.valores.map((f) => f.join(' | ')).join('\n')}`).join('\n\n')
  }
  const no = porQueNoSeAbre(buf, tipo)
  if (no) throw new Error(no)
  const z = zipDeBuffer(buf)
  try {
    if (tipo === 'docx') {
      const xml = leer(z, 'word/document.xml') ?? ''
      return [...xml.matchAll(/<w:p\b[^>]*?(?:\/>|>([\s\S]*?)<\/w:p>)/g)].map((p) => {
        const dentro = (p[1] ?? '').replace(/<w:tab\b[^>]*\/>/g, '<w:t>\t</w:t>').replace(/<w:br\b[^>]*\/>/g, '<w:t>\n</w:t>')
        return textos(dentro).join('')
      }).join('\n').replace(/\n{3,}/g, '\n\n').trim()
    }
    if (tipo === 'pptx') {
      const diapos = z.entradas.map((e) => /^ppt\/slides\/slide(\d+)\.xml$/.exec(e.nombre)).filter((m): m is RegExpExecArray => !!m).sort((a, b) => Number(a[1]) - Number(b[1]))
      return diapos.map((m) => {
        const xml = leer(z, m[0]) ?? ''
        const parrafos = [...xml.matchAll(/<a:p\b[^>]*>([\s\S]*?)<\/a:p>/g)].map((p) => textos(p[1]).join('')).filter((t) => t.trim())
        return `## Diapositiva ${m[1]}\n${parrafos.join('\n')}`
      }).join('\n\n').trim()
    }
    // odt / odp: los párrafos y títulos de content.xml.
    const xml = leer(z, 'content.xml') ?? ''
    return [...xml.matchAll(/<text:(p|h)\b[^>]*>([\s\S]*?)<\/text:\1>/g)].map((p) => desescapar(p[2].replace(/<text:s\b[^>]*\/>/g, ' ').replace(/<text:tab\b[^>]*\/>/g, '\t').replace(/<text:line-break\b[^>]*\/>/g, '\n').replace(/<[^>]+>/g, ''))).join('\n').trim()
  } finally { z.cerrar() }
}
