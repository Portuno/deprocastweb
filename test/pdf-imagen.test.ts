import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import zlib from 'node:zlib'
import { after, test } from 'node:test'

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mastro-pdfimg-'))
process.env.MASTRO_ADJUNTOS = tmp
after(() => fs.rmSync(tmp, { recursive: true, force: true }))

const { abrir } = await import('../src/db.ts')
const { pdfDesdeMarkdown, bloquesDe } = await import('../src/pdf.ts')
const { imagenParaPdf, imagenesParaPdf, _probarRedImagen } = await import('../src/pdf-imagen.ts')
const { HERRAMIENTAS } = await import('../src/chat/herramientas.ts')

/** Un PNG RGBA de w×h con filtros Sub y Up (para probar que se sacan bien). */
function pngRgba(w: number, h: number) {
  const filas: Buffer[] = []
  for (let y = 0; y < h; y++) {
    const fila = Buffer.alloc(1 + w * 4)
    fila[0] = y % 2 ? 2 : 1
    for (let x = 0; x < w * 4; x++) fila[1 + x] = 7
    filas.push(fila)
  }
  const chunk = (tipo: string, d: Buffer) => { const l = Buffer.alloc(4); l.writeUInt32BE(d.length); return Buffer.concat([l, Buffer.from(tipo, 'latin1'), d, Buffer.alloc(4)]) }
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 6
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(Buffer.concat(filas))), chunk('IEND', Buffer.alloc(0))])
}
/** Lo justo de un JPG para leer su tamaño: SOI + SOF0 (3 canales) + EOI. */
const jpg = (w: number, h: number) => Buffer.from([0xff, 0xd8, 0xff, 0xc0, 0, 17, 8, h >> 8, h & 255, w >> 8, w & 255, 3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1, 0xff, 0xd9])

test('Fragua #343: PNG (con transparencia y filtros) y JPG entran al PDF; WebP se dice por qué no', () => {
  const p = imagenParaPdf(pngRgba(4, 3))
  assert.ok(!('motivo' in p))
  assert.equal(p.ancho, 4)
  // Sub en la fila 0 y Up en la 1: los valores reales se acumulan.
  const color = zlib.inflateSync(p.datos)
  assert.deepEqual([...color.subarray(0, 6)], [7, 7, 7, 14, 14, 14])
  assert.ok(p.smask, 'el alfa va como máscara')
  const j = imagenParaPdf(jpg(640, 480))
  assert.ok(!('motivo' in j) && j.ancho === 640 && j.alto === 480 && /DCTDecode/.test(j.dict))
  const w = imagenParaPdf(Buffer.from('RIFF....WEBPVP8 ', 'latin1'))
  assert.match((w as { motivo: string }).motivo, /WebP.*PNG o JPG/)

  assert.deepEqual(bloquesDe('![El logo](imagen:1)').map((b) => [b.tipo, b.texto, b.ref]), [['imagen', 'El logo', 'imagen:1']])
  const pdf = pdfDesdeMarkdown('Texto\n\n![Una foto](imagen:1)', { titulo: 'Con fotos', imagenes: { 'imagen:1': j }, logo: p as any }).toString('latin1')
  assert.equal((pdf.match(/\/Subtype \/Image/g) ?? []).length, 3, 'foto, logo y su máscara')
  assert.match(pdf, /\/XObject << \/Im1 \d+ 0 R \/Im2 \d+ 0 R >>/)
  assert.match(pdf, /\/SMask \d+ 0 R/)
  const xref = Number(/startxref\n(\d+)/.exec(pdf)![1])
  const offs = pdf.slice(xref).split('\n').filter((l) => / 00000 n $/.test(l)).map((l) => Number(l.slice(0, 10)))
  assert.ok(offs.every((o, i) => pdf.slice(o).startsWith(`${i + 1} 0 obj`)), 'la tabla apunta bien con objetos binarios')
})

test('Fragua #343: de dónde salen (adjunto, URL) y lo que no entra queda dicho', async () => {
  const db = abrir(':memory:')
  fs.writeFileSync(path.join(tmp, 'logo.png'), pngRgba(2, 2))
  _probarRedImagen(async (u) => String(u).includes('foto.jpg') ? new Response(jpg(100, 50)) : new Response('no', { status: 404 }))
  const r = await imagenesParaPdf(db, '# T\n\n![arriba](imagen:2)', [{ url: 'https://x.test/foto.jpg', pie: 'Al final' }, { url: 'https://x.test/falta.png' }, { url: 'http://192.168.0.10/a.png' }], { adjunto: 'logo.png' })
  assert.ok(r.logo)
  assert.ok(r.imagenes['imagen:1'], 'la que no se ubicó va al final')
  assert.match(r.contenido, /!\[Al final\]\(imagen:1\)$/m)
  assert.equal(r.sinImagenes.length, 2)
  assert.match(r.sinImagenes.join(' | '), /la imagen 2: la URL respondió 404/)
  assert.match(r.sinImagenes.join(' | '), /la imagen 3: no busco imágenes en 192\.168\.0\.10/)
  const h = HERRAMIENTAS.find((x) => x.nombre === 'armar_pdf')!
  assert.ok((h.parametros as any).properties.imagenes && (h.parametros as any).properties.logo)
})
