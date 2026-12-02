/**
 * Los avisos automáticos que él puede apagar (Fragua #364/#365): se apaga el ENVÍO, no la función. Las cuotas, el
 * Monedero y el parte siguen consultables cuando él los pide; lo que deja de pasar es que lleguen solos al chat.
 * - Un tipo por familia de aviso, con las rutinas y las alertas que lo mandan.
 * - Queda apagado hasta que él lo vuelva a prender (ajuste `avisos_apagados`, una lista).
 * - Se apaga desde el chat con una frase (silenciar_aviso): anotarlo en la memoria no alcanzaba, el envío seguía.
 */
import { ajuste, fijarAjuste, type Db } from './db.ts'

export const TIPOS_AVISO = ['mercados', 'parte', 'monedero', 'radar', 'mano'] as const
export type TipoAviso = (typeof TIPOS_AVISO)[number]

const DE: Record<TipoAviso, { nombre: string; rutinas: string[]; alertas?: RegExp }> = {
  mercados: { nombre: 'Cuotas y encuestas', rutinas: ['mercados'], alertas: /^mercado:/ },
  parte: { nombre: 'El parte del día', rutinas: ['jornada', 'matinal', 'brujula'] },
  monedero: { nombre: 'El parte del Monedero', rutinas: ['tesoro'] },
  radar: { nombre: 'El radar de oportunidades', rutinas: ['radar'] },
  mano: { nombre: 'La Mano', rutinas: ['mano'] },
}

export function avisosApagados(db: Db): TipoAviso[] {
  try {
    const xs = JSON.parse(ajuste(db, 'avisos_apagados') || '[]')
    return Array.isArray(xs) ? xs.filter((x): x is TipoAviso => (TIPOS_AVISO as readonly string[]).includes(x)) : []
  } catch { return [] }
}

/** Apaga o prende un tipo. Devuelve cómo quedaron todos. */
export function fijarAviso(db: Db, tipo: string, apagado: boolean) {
  if (!(TIPOS_AVISO as readonly string[]).includes(tipo)) throw new Error(`No conozco el aviso «${tipo}». Son: ${TIPOS_AVISO.join(', ')}`)
  const ya = new Set(avisosApagados(db))
  if (apagado) ya.add(tipo as TipoAviso)
  else ya.delete(tipo as TipoAviso)
  fijarAjuste(db, 'avisos_apagados', JSON.stringify([...ya]))
  return estadoAvisos(db)
}

export function estadoAvisos(db: Db) {
  const off = new Set(avisosApagados(db))
  return TIPOS_AVISO.map((id) => ({ id, nombre: DE[id].nombre, apagado: off.has(id) }))
}

/** Si el mensaje de esa rutina no se manda (la rutina corre igual: el envío es lo que se apaga). */
export function rutinaCallada(db: Db, rutinaId: string): boolean {
  const off = avisosApagados(db)
  return off.some((t) => DE[t].rutinas.includes(rutinaId))
}

/** Si una alerta (por su clave) es de un tipo apagado. */
export function alertaCallada(db: Db, clave: string): boolean {
  return avisosApagados(db).some((t) => DE[t].alertas?.test(clave))
}
