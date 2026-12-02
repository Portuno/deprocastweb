/**
 * Sin saldo de modelos (Fragua #359 y #349): cuando toda la cadena contesta 402 (se acabaron los créditos del
 * período), seguir intentando solo junta decenas de fallos (rutinas, la liga: Generativo falló 30 de 30).
 * - La primera vez se le avisa UNA vez (chat y canales), con el motivo del proveedor.
 * - Lo de fondo (rutinas, liga, todo lo que no es el chat con él) queda en pausa: no sale ningún pedido. Cada 30
 *   minutos se deja pasar uno, de prueba; si contesta, vuelve todo y se le avisa.
 * - El chat con él sigue intentando siempre (es la forma más rápida de saber que se recargó).
 * - Una rutina frenada por esto no se da por corrida: sale cuando vuelve el saldo.
 */
import { ajuste, fijarAjuste, type Db } from './db.ts'

export const PRUEBA_CADA = 30 * 60_000
type Estado = { desde: number; prueba: number; motivo: string }

export class SinSaldo extends Error {}

export function estadoSinSaldo(db: Db): Estado | null {
  try {
    const v = ajuste(db, 'modelos_sin_saldo')
    return v ? (JSON.parse(v) as Estado) : null
  } catch { return null }
}

const avisar = (db: Db, texto: string, clave: string) =>
  void import('./chat/index.ts').then((c) => c.mensajeDeMastropiero(db, c.conversacionHoy(db).id, texto, { clave })).catch(() => {})

/** Toda la cadena dio 402: queda anotado y, si es la primera vez, se le avisa. */
export function marcarSinSaldo(db: Db, motivo: string, ahora = Date.now()) {
  const ya = estadoSinSaldo(db)
  fijarAjuste(db, 'modelos_sin_saldo', JSON.stringify({ desde: ya?.desde ?? ahora, prueba: ahora, motivo: motivo.slice(0, 300) }))
  if (!ya) avisar(db, `⚠ Se acabó el saldo de los modelos (${motivo.slice(0, 160)}). Pausé lo de fondo (rutinas y liga) para no juntar fallos; pruebo cada 30 minutos y aviso cuando vuelva. El chat con usted sigue intentando.`, `saldo:sin:${ahora}`)
}

/** Algo contestó: si estaba sin saldo, vuelve todo y se le avisa. */
export function saldoVolvio(db: Db, ahora = Date.now()) {
  const ya = estadoSinSaldo(db)
  if (!ya) return
  fijarAjuste(db, 'modelos_sin_saldo', '')
  avisar(db, `✓ Volvió el saldo de los modelos (estuvo cortado ${Math.max(1, Math.round((ahora - ya.desde) / 60_000))} min): lo de fondo sigue.`, `saldo:volvio:${ya.desde}`)
}

/**
 * Antes de un pedido de fondo: si no hay saldo, no sale (SinSaldo), salvo uno de prueba cada 30 minutos.
 * El chat con él nunca se frena acá.
 */
export function frenarSinSaldo(db: Db, categoria: string, ahora = Date.now()) {
  if (categoria === 'chat') return
  const e = estadoSinSaldo(db)
  if (!e) return
  if (ahora - e.prueba >= PRUEBA_CADA) {
    fijarAjuste(db, 'modelos_sin_saldo', JSON.stringify({ ...e, prueba: ahora }))
    return // este pasa, de prueba
  }
  throw new SinSaldo(`Sin saldo de modelos desde ${new Date(e.desde).toLocaleTimeString('es-AR', { hour: '2-digit', minute: '2-digit' })}: lo de fondo espera a que se recargue.`)
}

/** Para las rutinas y la liga: si conviene ni empezar (sin saldo y sin que toque la prueba). */
export function enPausaPorSaldo(db: Db, ahora = Date.now()): string | null {
  const e = estadoSinSaldo(db)
  return e && ahora - e.prueba < PRUEBA_CADA ? 'Sin saldo de modelos: lo de fondo espera a que se recargue.' : null
}
