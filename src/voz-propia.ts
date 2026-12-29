/**
 * Reconocer su voz (Fragua #459). Él la enseña una vez, diciendo unas frases de referencia en el teléfono. De esas frases
 * queda solo la huella, un vector de 24 números (conciencia/huella.ts), en un ajuste de su base; el audio no se guarda.
 * Con la huella, cada grabación, nota de voz o llamada sale marcada como suya o no:
 * - es él (distancia ≤ ES_EL): sigue como siempre, como pieza suya, y el dictado va solo al chat;
 * - no es él (distancia ≥ NO_ES): no entra como pieza suya ni se manda al chat. Queda como voz de otro, igual que un audio
 *   reenviado;
 * - entre los dos umbrales, o sin huella: no se sabe, y se trata como hasta ahora.
 * Es reconocimiento de voz: no crea cuentas ni perfiles de otras personas. Las otras voces siguen siendo «Hablante N»
 * (hablantes.ts), solo números en su base.
 */
import { spawnSync } from 'node:child_process'
import { ajuste, fijarAjuste, type Db } from './db.ts'
import { distancia, huellaDe, leerWav, parecido, promediar } from './conciencia/huella.ts'

/** En distancia de huellas (conciencia/huella.ts): lo que varía una misma persona de una frase a otra es cerca de 1. */
export const ES_EL = 1.6
export const NO_ES = 2.1
const CLAVE = 'voz_propia'
export type VozPropia = { huella: number[]; frases: number; en: number }
export type Marca = { es: boolean | null; parecido: number | null }

export function vozPropia(db: Db): VozPropia | null {
  try {
    const v = JSON.parse(ajuste(db, CLAVE) ?? 'null')
    return v && Array.isArray(v.huella) && v.huella.length ? v : null
  } catch { return null }
}

/** La huella de un WAV, de hasta 15 s del medio: alcanza para reconocer la voz y no traba el servidor (Fragua #134). */
export function huellaDeWav(buf: Uint8Array): number[] | null {
  const wav = leerWav(buf)
  if (!wav) return null
  const tramo = Math.min(wav.muestras.length, wav.sr * 15)
  const desde = Math.max(0, Math.floor((wav.muestras.length - tramo) / 2))
  return huellaDe(wav.muestras.subarray(desde, desde + tramo), wav.sr)
}

/** La huella de cualquier audio (ogg, m4a, mp3…): si no es un WAV, ffmpeg lo pasa a WAV mono de 16 kHz (el primer minuto). */
export function huellaDeAudio(datos: Buffer): number[] | null {
  const directa = huellaDeWav(new Uint8Array(datos))
  if (directa) return directa
  try {
    const r = spawnSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-i', 'pipe:0', '-t', '60', '-ac', '1', '-ar', '16000', '-f', 'wav', 'pipe:1'], { input: datos, maxBuffer: 8 * 1024 * 1024, timeout: 30_000 })
    return r.status === 0 && r.stdout?.length ? huellaDeWav(new Uint8Array(r.stdout)) : null
  } catch { return null }
}

/**
 * Enseña su voz con frases de referencia (WAV; otro formato pasa por ffmpeg). Con `sumar`, las frases nuevas se promedian con lo que ya sabía. Si no,
 * reemplazan la huella. Devuelve cuántas frases sirvieron y qué tan parecidas eran entre sí (si hay una muy distinta,
 * conviene repetir).
 */
export function ensenarVoz(db: Db, audios: Uint8Array[], o: { sumar?: boolean; ahora?: number } = {}): { frases: number; consistencia: number | null } {
  const huellas = audios.map((x) => huellaDeAudio(Buffer.from(x))).filter((h): h is number[] => !!h)
  if (!huellas.length) throw new Error('Ninguna frase tenía voz suficiente: decilas más cerca y un poco más largas.')
  let pares = 0, suma = 0, minimo = 1
  for (let i = 0; i < huellas.length; i++) for (let j = i + 1; j < huellas.length; j++) { const p = parecido(huellas[i], huellas[j]); suma += p; pares++; minimo = Math.min(minimo, p) }
  const previa = o.sumar ? vozPropia(db) : null
  let huella = previa?.huella ?? huellas[0]
  let n = previa?.frases ?? 1
  for (const h of previa ? huellas : huellas.slice(1)) { huella = promediar(huella, n, h); n++ }
  fijarAjuste(db, CLAVE, JSON.stringify({ huella, frases: n, en: o.ahora ?? Date.now() } satisfies VozPropia))
  // Una frase sola sumada a lo que ya sabía: qué tan parecida es a eso.
  const contra = !pares && previa ? parecido(huellas[0], previa.huella) : null
  return { frases: n, consistencia: pares ? Math.round(minimo * 100) / 100 : contra != null ? Math.round(contra * 100) / 100 : null }
}

/** Suma a su voz una huella ya sacada (él dijo «soy yo» en una grabación). */
export function sumarHuella(db: Db, huella: number[], ahora = Date.now()) {
  const v = vozPropia(db)
  fijarAjuste(db, CLAVE, JSON.stringify({ huella: v ? promediar(v.huella, v.frases, huella) : huella, frases: (v?.frases ?? 0) + 1, en: ahora } satisfies VozPropia))
}

export const olvidarVozPropia = (db: Db) => fijarAjuste(db, CLAVE, '')

/** ¿Esta huella es la de él? null = no se sabe (sin huella enseñada, sin huella del audio, o en la zona dudosa). */
export function esEl(db: Db, huella: number[] | null): Marca {
  const propia = vozPropia(db)
  if (!propia || !huella) return { es: null, parecido: null }
  const p = Math.round(parecido(huella, propia.huella) * 1000) / 1000
  const d = distancia(huella, propia.huella)
  return { es: d <= ES_EL ? true : d >= NO_ES ? false : null, parecido: p }
}

/** Lo que ve la app: si la sabe, con cuántas frases y desde cuándo (nunca la huella). */
export function estadoVozPropia(db: Db): { sabe: boolean; frases: number; en: number | null } {
  const v = vozPropia(db)
  return { sabe: !!v, frases: v?.frases ?? 0, en: v?.en ?? null }
}
