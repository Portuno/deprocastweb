/**
 * De quién es cada frase de una nota de voz, por el sonido (Fragua #395 y #431). Antes una nota se separaba leyendo el
 * texto (el modelo adivinaba por el contenido) y solo si era larga. Ahora cada frase, con los tiempos de Whisper, se
 * compara con la huella que él enseñó (voz-propia.ts):
 * - 'el': suena como él; 'otro': no es su voz; null: no se sabe (corta, ruidosa o en la zona dudosa);
 * - si la voz de otro se parece a la de alguien que él ya vinculó a una persona (hablantes.ts), va con su nombre. A quien
 *   no está vinculado no se lo registra: queda sin nombre.
 * La decisión final la toma separarVoces (tandas.ts), con estas marcas y el contenido. Sin huella enseñada no opina.
 */
import type { Db } from './db.ts'
import { distancia, huellaDe, promediar } from './conciencia/huella.ts'
import { ES_EL, NO_ES, vozPropia } from './voz-propia.ts'
import { frases, type Frase, type Palabra } from './voces.ts'
import { pcmDeAudio } from './timbre-audio.ts'

const SR = 16000
/** Una frase más corta que esto no alcanza para reconocer a nadie. */
const MIN_FRASE = 1.2
/** De una frase larga alcanza con esto (del medio), y así ninguna traba el servidor. */
const MAX_FRASE = 3
/** Con menos habla de otro que esto no se descarta una nota entera. */
const MIN_AJENA = 2.5

export type DeQuien = 'el' | 'otro' | null
export type Oida = { marcas: DeQuien[]; quienes: (string | null)[]; hayOtro: boolean; ajena: boolean; quien: string | null }

type Conocida = { nombre: string; huella: number[] }
/** Las voces que él vinculó a una persona (menos la suya). */
export function conocidas(db: Db): Conocida[] {
  return (db.prepare(`SELECT h.huella, e.nombre FROM voz_hablantes h JOIN entidades e ON e.id = h.entidad_id WHERE COALESCE(json_extract(e.meta, '$.operador'), 0) != 1`).all() as { huella: string; nombre: string }[])
    .flatMap((r) => { try { return [{ nombre: r.nombre, huella: JSON.parse(r.huella) as number[] }] } catch { return [] } })
}
/** El nombre de una voz, si se parece a una sola de las conocidas. */
export function nombreDe(h: number[], xs: Conocida[]): string | null {
  const orden = xs.map((x) => ({ n: x.nombre, d: distancia(h, x.huella) })).sort((a, b) => a.d - b.d)
  const segunda = orden.find((x) => x.n !== orden[0].n)
  return orden[0] && orden[0].d <= ES_EL && (!segunda || segunda.d - orden[0].d >= 0.3) ? orden[0].n : null
}
const promedio = (hs: number[][]) => hs.slice(1).reduce((a, h, i) => promediar(a, i + 1, h), hs[0])
const ceder = () => new Promise<void>((ok) => setImmediate(ok))

/** Las marcas de cada frase (las mismas que arma `frases(palabras)`), a partir de las muestras a 16 kHz. */
export async function marcarFrases(db: Db, m: Float32Array, fs: Frase[]): Promise<Oida | null> {
  const propia = vozPropia(db)
  if (!propia || !fs.length) return null
  const huellas: (number[] | null)[] = []
  for (const f of fs) {
    const medio = (f.desde + f.hasta) / 2, medida = Math.min(MAX_FRASE, f.hasta - f.desde)
    huellas.push(medida < MIN_FRASE ? null : huellaDe(m.subarray(Math.max(0, Math.floor((medio - medida / 2) * SR)), Math.ceil((medio + medida / 2) * SR)), SR))
    await ceder()
  }
  const marcas: DeQuien[] = huellas.map((h) => { if (!h) return null; const d = distancia(h, propia.huella); return d <= ES_EL ? 'el' : d >= NO_ES ? 'otro' : null })
  const deOtro = huellas.filter((h, i): h is number[] => !!h && marcas[i] === 'otro')
  // Una frase rara de él puede sonar a otro; todas juntas, no: si el promedio se le parece, eran de él.
  const hayOtro = deOtro.length > 0 && distancia(promedio(deOtro), propia.huella) > (ES_EL + NO_ES) / 2
  if (!hayOtro) return { marcas: marcas.map((x) => (x === 'otro' ? null : x)), quienes: fs.map(() => null), hayOtro: false, ajena: false, quien: null }
  const xs = conocidas(db)
  const quienes = huellas.map((h, i) => (h && marcas[i] === 'otro' ? nombreDe(h, xs) : null))
  const dura = (x: DeQuien) => fs.reduce((s, f, i) => s + (huellas[i] && marcas[i] === x ? f.hasta - f.desde : 0), 0)
  const ajena = !marcas.includes('el') && dura('otro') >= MIN_AJENA && dura('otro') >= dura(null)
  return { marcas, quienes, hayOtro, ajena, quien: ajena ? nombreDe(promedio(deOtro), xs) : null }
}

/** Oye una nota entera. null si él no enseñó su voz, si no hay tiempos por palabra o si el audio no se pudo leer. */
export async function oirNota(db: Db, datos: Buffer, palabras: Palabra[]): Promise<Oida | null> {
  if (!palabras.length || !vozPropia(db)) return null
  const m = await pcmDeAudio(datos)
  return m ? marcarFrases(db, m, frases(palabras)) : null
}

/** Quién habla en un audio ajeno (reenviado), si es una voz que él ya vinculó a una persona. */
export async function quienHabla(db: Db, datos: Buffer): Promise<string | null> {
  const xs = conocidas(db)
  const m = xs.length ? await pcmDeAudio(datos, 60) : null
  if (!m) return null
  const tramo = Math.min(m.length, SR * 10), desde = Math.floor((m.length - tramo) / 2)
  const h = huellaDe(m.subarray(desde, desde + tramo), SR)
  return h ? nombreDe(h, xs) : null
}
