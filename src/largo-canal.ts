/**
 * El largo de las respuestas según por dónde le escribe (Fragua #350, y lo sumado a #342): por WhatsApp o en el teléfono
 * las respuestas le llegaban largas para una pantalla chica. Ahora cada canal tiene su largo —corto, medio o libre—, que
 * él cambia en la página de Mastropiero (no es una regla escondida en el prompt). El chat sabe por dónde llegó el
 * mensaje y suma la regla de ese largo al turno, sea cual sea el turno. Si en ese mensaje pide detalle, el tope no corre.
 */
import { ajuste, fijarAjuste, json, type Db } from './db.ts'

export const CANALES_LARGO = [
  { id: 'whatsapp', nombre: 'WhatsApp' },
  { id: 'telegram', nombre: 'Telegram' },
  { id: 'movil', nombre: 'App del teléfono' },
  { id: 'pantalla', nombre: 'Pantalla' },
] as const
export type CanalLargo = (typeof CANALES_LARGO)[number]['id']
export const LARGOS = ['corto', 'medio', 'libre'] as const
export type Largo = (typeof LARGOS)[number]

/** Lo de fábrica: corto en el teléfono (WhatsApp, Telegram, la app), libre en la pantalla grande. */
const DE_FABRICA: Record<CanalLargo, Largo> = { whatsapp: 'corto', telegram: 'corto', movil: 'corto', pantalla: 'libre' }

const REGLA: Record<Largo, string> = {
  corto: 'Largo de esta respuesta: CORTO, de 2 a 3 líneas (unas 60 palabras como mucho). Lo útil primero, sin secciones, títulos ni listas salvo que las pida. Si da para más, decí lo esencial y ofrecé el detalle en una frase.',
  medio: 'Largo de esta respuesta: MEDIO, uno o dos párrafos breves (unas 150 palabras como mucho). Listas solo si lo que decís es de verdad una lista.',
  libre: '',
}

export const esCanalLargo = (x: unknown): x is CanalLargo => CANALES_LARGO.some((c) => c.id === x)
export const esLargo = (x: unknown): x is Largo => LARGOS.includes(x as Largo)

/** El largo de cada canal (lo guardado, y lo de fábrica para lo que no tocó). */
export function largos(db: Db): Record<CanalLargo, Largo> {
  const g = json<Record<string, string>>(ajuste(db, 'chat_largo_canal'), {}) ?? {}
  const out = { ...DE_FABRICA }
  for (const c of CANALES_LARGO) if (esLargo(g[c.id])) out[c.id] = g[c.id] as Largo
  return out
}

export function fijarLargo(db: Db, canal: unknown, largo: unknown) {
  if (!esCanalLargo(canal)) throw new Error(`El canal va ${CANALES_LARGO.map((c) => c.id).join(', ')}`)
  if (!esLargo(largo)) throw new Error('El largo va corto, medio o libre')
  fijarAjuste(db, 'chat_largo_canal', JSON.stringify({ ...largos(db), [canal]: largo }))
  return { canal, largo }
}

/** La regla que se suma al turno según el canal (vacía si es libre). Si el mensaje pide detalle, el tope no corre. */
export function reglaDeLargo(db: Db, canal: CanalLargo, mensaje = ''): string {
  const largo = largos(db)[canal]
  if (largo === 'libre') return ''
  if (/\b(en detalle|detallad[oa]|explic[aá]me (todo|bien)|desarroll[aá]|largo|completo|todo el|paso a paso)\b/i.test(mensaje)) return ''
  return REGLA[largo]
}

/** Para la página: cada canal con su largo. */
export const largosParaPagina = (db: Db) => { const l = largos(db); return CANALES_LARGO.map((c) => ({ ...c, largo: l[c.id] })) }
