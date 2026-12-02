/**
 * Imágenes para el PDF hecho a mano (Fragua #343): JPEG va tal cual (DCTDecode); PNG se descomprime, se le sacan los
 * filtros por fila y se separa la transparencia (SMask), y se vuelve a comprimir (FlateDecode). Lo demás (WebP, GIF,
 * SVG, PNG entrelazado o de 16 bits) no entra y se dice por qué.
 * Y de dónde salen: un adjunto del chat (o de su Drive), un artefacto del Taller o una URL de imagen.
 */
import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'
import type { Db } from './db.ts'

export type ImagenPdf = { ancho: number; alto: number; dict: string; datos: Buffer; smask?: { dict: string; datos: Buffer } }

const FIRMA_PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
/** Más que esto se descomprime en memoria y traba: se pide más chica. */
const MAX_PIXELES = 20_000_000

/** La imagen lista para el PDF, o por qué no entra. */
export function imagenParaPdf(b: Buffer): ImagenPdf | { motivo: string } {
  if (b.length > 3 && b[0] === 0xff && b[1] === 0xd8) return jpeg(b) ?? { motivo: 'el JPG no se pudo leer' }
  if (b.length > 8 && b.subarray(0, 8).equals(FIRMA_PNG)) return png(b)
  const tipo = b.subarray(0, 4).toString('latin1') === 'RIFF' ? 'WebP' : b.subarray(0, 3).toString('latin1') === 'GIF' ? 'GIF' : /^\s*<(\?xml|svg)/i.test(b.subarray(0, 64).toString('utf8')) ? 'SVG' : 'ese formato'
  return { motivo: `${tipo} no entra en el PDF: tiene que ser PNG o JPG` }
}

function jpeg(b: Buffer): ImagenPdf | null {
  let i = 2
  while (i + 9 < b.length) {
    if (b[i] !== 0xff) { i++; continue }
    const m = b[i + 1]
    if (m === 0xff) { i++; continue }
    if (m === 0xd8 || m === 0x01 || (m >= 0xd0 && m <= 0xd7)) { i += 2; continue }
    const largo = b.readUInt16BE(i + 2)
    // SOF0..SOF15 (menos DHT, JPG y DAC): ahí están el alto, el ancho y los canales.
    if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) {
      const alto = b.readUInt16BE(i + 5)
      const ancho = b.readUInt16BE(i + 7)
      const canales = b[i + 9]
      if (!ancho || !alto) return null
      const cs = canales === 1 ? '/DeviceGray' : canales === 4 ? '/DeviceCMYK' : '/DeviceRGB'
      return { ancho, alto, dict: `/Width ${ancho} /Height ${alto} /ColorSpace ${cs} /BitsPerComponent 8 /Filter /DCTDecode${canales === 4 ? ' /Decode [1 0 1 0 1 0 1 0]' : ''}`, datos: b }
    }
    i += 2 + largo
  }
  return null
}

function png(b: Buffer): ImagenPdf | { motivo: string } {
  let i = 8
  let cab: { w: number; h: number; bits: number; color: number; entrelazado: number } | null = null
  let paleta: Buffer | null = null
  const idat: Buffer[] = []
  while (i + 8 <= b.length) {
    const largo = b.readUInt32BE(i)
    const tipo = b.toString('latin1', i + 4, i + 8)
    const d = b.subarray(i + 8, i + 8 + largo)
    if (tipo === 'IHDR') cab = { w: d.readUInt32BE(0), h: d.readUInt32BE(4), bits: d[8], color: d[9], entrelazado: d[12] }
    else if (tipo === 'PLTE') paleta = d
    else if (tipo === 'IDAT') idat.push(d)
    else if (tipo === 'IEND') break
    i += 12 + largo
  }
  if (!cab) return { motivo: 'el PNG no se pudo leer' }
  if (cab.bits !== 8 || cab.entrelazado) return { motivo: 'PNG de 16 bits o entrelazado: guardalo como PNG común o JPG' }
  const canales = ({ 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 } as Record<number, number>)[cab.color]
  if (!canales || (cab.color === 3 && !paleta)) return { motivo: 'el PNG no se pudo leer' }
  const { w, h } = cab
  if (w * h > MAX_PIXELES) return { motivo: `la imagen es enorme (${w}×${h}): achicala` }
  let crudo: Buffer
  try { crudo = zlib.inflateSync(Buffer.concat(idat)) } catch { return { motivo: 'el PNG está roto' } }
  const fila = w * canales
  if (crudo.length < (fila + 1) * h) return { motivo: 'el PNG está cortado' }
  const px = Buffer.alloc(fila * h)
  for (let y = 0; y < h; y++) {
    const filtro = crudo[y * (fila + 1)]
    const src = y * (fila + 1) + 1
    const dst = y * fila
    for (let x = 0; x < fila; x++) {
      const crudoX = crudo[src + x]
      const a = x >= canales ? px[dst + x - canales] : 0
      const arriba = y > 0 ? px[dst - fila + x] : 0
      const c = x >= canales && y > 0 ? px[dst - fila + x - canales] : 0
      let v: number
      if (filtro === 0) v = crudoX
      else if (filtro === 1) v = crudoX + a
      else if (filtro === 2) v = crudoX + arriba
      else if (filtro === 3) v = crudoX + ((a + arriba) >> 1)
      else if (filtro === 4) { const p = a + arriba - c, pa = Math.abs(p - a), pb = Math.abs(p - arriba), pc = Math.abs(p - c); v = crudoX + (pa <= pb && pa <= pc ? a : pb <= pc ? arriba : c) }
      else return { motivo: 'el PNG está roto' }
      px[dst + x] = v & 255
    }
  }
  const conAlfa = cab.color === 4 || cab.color === 6
  const colorCanales = conAlfa ? canales - 1 : canales
  let color = px
  let alfa: Buffer | null = null
  if (conAlfa) {
    color = Buffer.alloc(w * h * colorCanales)
    alfa = Buffer.alloc(w * h)
    for (let p = 0, q = 0, k = 0; p < px.length; p += canales, k++) {
      for (let j = 0; j < colorCanales; j++) color[q++] = px[p + j]
      alfa[k] = px[p + colorCanales]
    }
  }
  const cs = cab.color === 3 ? `[/Indexed /DeviceRGB ${paleta!.length / 3 - 1} <${paleta!.toString('hex')}>]` : colorCanales === 1 ? '/DeviceGray' : '/DeviceRGB'
  const img: ImagenPdf = { ancho: w, alto: h, dict: `/Width ${w} /Height ${h} /ColorSpace ${cs} /BitsPerComponent 8 /Filter /FlateDecode`, datos: zlib.deflateSync(color) }
  // Sin nada transparente, la máscara sobra.
  if (alfa && alfa.some((x) => x !== 255)) img.smask = { dict: `/Width ${w} /Height ${h} /ColorSpace /DeviceGray /BitsPerComponent 8 /Filter /FlateDecode`, datos: zlib.deflateSync(alfa) }
  return img
}

// ─── de dónde sale cada imagen ───────────────────────────────────────────

export type FuenteImagen = { artefacto?: number | string | null; adjunto?: string | null; url?: string | null }

/** Un host de la red de la casa o de la máquina: el servidor no va a buscar imágenes ahí. */
const HOST_PRIVADO = /^(localhost|.*\.local|.*\.internal|0\.0\.0\.0|127\.|10\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.|\[?::1\]?|\[?f[cd][0-9a-f]{2}:)/i
const MAX_BYTES = 10 * 1024 * 1024

let red: typeof fetch = (...a) => fetch(...a)
export function _probarRedImagen(f: typeof fetch) { red = f }

/** Los bytes de una imagen, o por qué no se consiguió. */
export async function bytesDeImagen(db: Db, f: FuenteImagen): Promise<{ datos: Buffer } | { motivo: string }> {
  if (f.artefacto != null && f.artefacto !== '') {
    const t = await import('./taller.ts')
    const a = t.leerArtefacto(db, Number(f.artefacto))
    if (!a) return { motivo: `no existe el artefacto ${f.artefacto} del Taller` }
    const archivo = a.archivos.find((x) => /\.(png|jpe?g)$/i.test(x)) ?? a.archivos.find((x) => /\.(webp|gif|svg)$/i.test(x))
    if (!archivo) return { motivo: `el artefacto ${f.artefacto} no tiene imagen` }
    return { datos: fs.readFileSync(path.join(t.carpeta(a.id), archivo)) }
  }
  if (f.adjunto) {
    const { dirAdjuntos } = await import('./chat/adjuntos.ts')
    const local = path.join(dirAdjuntos(), path.basename(String(f.adjunto)))
    if (fs.existsSync(local)) return { datos: fs.readFileSync(local) }
    const d = await (await import('./google/drive.ts')).medioDeAdjunto(db, String(f.adjunto)).catch(() => null)
    return d ? { datos: d } : { motivo: `no encontré el adjunto ${path.basename(String(f.adjunto))}` }
  }
  if (f.url) {
    let u: URL
    try { u = new URL(String(f.url)) } catch { return { motivo: 'la URL no es válida' } }
    if (!/^https?:$/.test(u.protocol) || HOST_PRIVADO.test(u.hostname)) return { motivo: `no busco imágenes en ${u.hostname || 'esa dirección'}` }
    try {
      const r = await red(u, { signal: AbortSignal.timeout(15_000), redirect: 'follow' })
      if (!r.ok) return { motivo: `la URL respondió ${r.status}` }
      if (Number(r.headers.get('content-length') ?? 0) > MAX_BYTES) return { motivo: 'la imagen de la URL pesa más de 10 MB' }
      const datos = Buffer.from(await r.arrayBuffer())
      if (datos.length > MAX_BYTES) return { motivo: 'la imagen de la URL pesa más de 10 MB' }
      return { datos }
    } catch (e) { return { motivo: `no pude bajar la URL (${e instanceof Error ? e.message : e})` } }
  }
  return { motivo: 'no dice de dónde sale (adjunto, artefacto o url)' }
}

/** Busca y prepara una imagen para el PDF: lista para dibujar, o el motivo en una línea. */
export async function imagenDeFuente(db: Db, f: FuenteImagen): Promise<ImagenPdf | { motivo: string }> {
  const b = await bytesDeImagen(db, f)
  return 'motivo' in b ? b : imagenParaPdf(b.datos)
}

type Pedida = FuenteImagen & { pie?: string | null }

/**
 * Todo lo que el PDF necesita de sus imágenes (Fragua #343): el Markdown con cada imagen de la lista ubicada (las que
 * no tienen su «![pie](imagen:N)» van al final), las imágenes listas por referencia, el logo, y las que no entraron con
 * su porqué. En el Markdown también valen «![pie](https://…)», «![pie](artefacto:12)» y «![pie](nombre-del-adjunto)».
 */
export async function imagenesParaPdf(db: Db, md: string, lista: Pedida[], logo: FuenteImagen | null) {
  const xs = lista.slice(0, 20)
  const LINEA = /^\s*!\[([^\]]*)\]\((\S+?)\)\s*$/gm
  const ubicadas = new Set([...md.matchAll(LINEA)].map((m) => m[2]))
  let contenido = md
  xs.forEach((x, k) => { if (!ubicadas.has(`imagen:${k + 1}`)) contenido += `\n\n![${String(x.pie ?? '').replace(/[\[\]\n]/g, ' ')}](imagen:${k + 1})` })
  const imagenes: Record<string, ImagenPdf> = {}
  const sinImagenes: string[] = []
  const refs = [...new Set([...contenido.matchAll(LINEA)].map((m) => m[2]))].slice(0, 30)
  for (const ref of refs) {
    const n = /^imagen:(\d+)$/.exec(ref)
    const art = /^artefacto:(\d+)$/.exec(ref)
    const fuente: FuenteImagen | undefined = n ? xs[Number(n[1]) - 1] : art ? { artefacto: Number(art[1]) } : /^https?:\/\//i.test(ref) ? { url: ref } : { adjunto: ref }
    const nombre = n ? `la imagen ${n[1]}` : ref.length > 60 ? `${ref.slice(0, 57)}…` : ref
    if (!fuente) { sinImagenes.push(`${nombre}: no está en la lista`); continue }
    const r = await imagenDeFuente(db, fuente)
    if ('motivo' in r) sinImagenes.push(`${nombre}: ${r.motivo}`)
    else imagenes[ref] = r
  }
  let logoPdf: ImagenPdf | null = null
  if (logo && (logo.adjunto || logo.artefacto || logo.url)) {
    const r = await imagenDeFuente(db, logo)
    if ('motivo' in r) sinImagenes.push(`el logo: ${r.motivo}`)
    else logoPdf = r
  }
  return { contenido, imagenes, logo: logoPdf, sinImagenes }
}
