/**
 * Notas atadas a un lugar y las zonas privadas, desde el mapa del teléfono (Mobile 2.19, Fragua #371 y #372).
 * - Una nota corta escrita o dictada desde una parada o desde donde está: queda en el corpus (propia) con el lugar y la
 *   hora puestos (meta.lugar), así sale después por lugar («lo que anoté en Xàtiva», buscar_por_lugar).
 * - Las notas de cerca de un punto (para la parada que está mirando) o de un lugar por nombre.
 * - Las zonas privadas del recorrido (las mismas de privacidad_recorrido): verlas en el mapa, sumar y sacar.
 */
import type { Db } from './db.ts'
import { fechaLocal } from './db.ts'
import { insertar } from './corpus.ts'
import { metros } from './ubicacion.ts'
import { fijarPrivacidad, leerPrivacidad } from './territorio.ts'

const hhmm = (ms: number) => new Date(ms).toTimeString().slice(0, 5)

export function notaEnLugar(db: Db, b: { texto?: unknown; lat?: unknown; lon?: unknown; en?: unknown; lugar?: unknown }, ahora = Date.now()): { id: number; titulo: string } {
  const texto = String(b.texto ?? '').trim().slice(0, 4000)
  const lat = Number(b.lat), lon = Number(b.lon)
  if (!texto) throw new Error('La nota está vacía.')
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) throw new Error('La nota necesita el lugar.')
  const en = Number.isFinite(Number(b.en)) && Number(b.en) > 0 ? Math.min(Number(b.en), ahora) : ahora
  const lugar = b.lugar ? String(b.lugar).trim().slice(0, 100) : null
  const titulo = `Nota en ${lugar ?? 'un lugar'} · ${texto.split('\n')[0].slice(0, 70)}`
  const id = insertar(db, {
    fuente: 'operador', nivel: 'propia', estado: 'disponible', fecha: fechaLocal(en), etiquetas: ['nota', 'lugar', 'mapa'],
    titulo, contenido: `${texto}\n\n— ${lugar ?? 'Un lugar'} (${lat.toFixed(5)}, ${lon.toFixed(5)}), ${fechaLocal(en)} ${hhmm(en)}.`,
    meta: { texto, canal: 'mapa', en, lugar: { lat, lon, nombre: lugar } },
  }, en)
  if (id == null) throw new Error('No pude guardar la nota.')
  return { id, titulo }
}

/** Las notas (y piezas ubicadas) a menos de «radio» metros de un punto, las últimas primero. */
export function notasCerca(db: Db, lat: number, lon: number, radio = 250) {
  const filas = db.prepare(`SELECT id, titulo, contenido, fecha, creado_en, json_extract(meta, '$.texto') AS texto, json_extract(meta, '$.lugar.lat') AS lat, json_extract(meta, '$.lugar.lon') AS lon
    FROM corpus WHERE nivel = 'propia' AND json_extract(meta, '$.lugar.lat') BETWEEN ? AND ? AND json_extract(meta, '$.lugar.lon') BETWEEN ? AND ?
    ORDER BY creado_en DESC LIMIT 400`).all(lat - radio / 111_000, lat + radio / 111_000, lon - radio / 70_000, lon + radio / 70_000) as any[]
  return filas
    .filter((f) => metros({ lat, lon }, { lat: f.lat, lon: f.lon }) <= radio)
    .slice(0, 40)
    .map((f) => ({ id: f.id as number, titulo: f.titulo as string, texto: String(f.texto ?? f.contenido ?? '').slice(0, 400), fecha: f.fecha as string | null, en: f.creado_en as number }))
}

/** Lo que anotó en un lugar por su nombre (sus lugares o el mapa): las piezas ubicadas y las de sus visitas. */
export async function notasDeLugar(db: Db, q: string) {
  const { buscarPorLugar } = await import('./territorio.ts')
  return buscarPorLugar(db, q)
}

export function privacidadParaTelefono(db: Db) {
  const p = leerPrivacidad(db)
  return { zonas: p.zonas, franjas: p.franjas, pausadoHasta: p.pausadoHasta && p.pausadoHasta > Date.now() ? p.pausadoHasta : null }
}

export function cambiarPrivacidad(db: Db, b: { que?: unknown; nombre?: unknown; lat?: unknown; lon?: unknown; radio?: unknown }) {
  const p = leerPrivacidad(db)
  if (b.que === 'zona') {
    const lat = Number(b.lat), lon = Number(b.lon)
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) throw new Error('La zona necesita el lugar.')
    fijarPrivacidad(db, { zonas: [...p.zonas, { nombre: String(b.nombre ?? '').trim() || 'Zona', lat, lon, radio: Number(b.radio) || 200 }] })
  } else if (b.que === 'quitar_zona') {
    const n = String(b.nombre ?? '').toLowerCase()
    fijarPrivacidad(db, { zonas: p.zonas.filter((z) => z.nombre.toLowerCase() !== n) })
  } else throw new Error('que: zona | quitar_zona')
  return privacidadParaTelefono(db)
}
