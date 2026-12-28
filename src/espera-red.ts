/**
 * Cuánto de un paso fue esperar a la red (Fragua #499). «reproceso:destilado tardó 40 s» parecía una consulta lenta y era
 * el modelo escribiendo: la parte de la base, con 55.000 piezas, son milisegundos. Quien mide un paso (medirPaso) abre
 * una cuenta; quien pide a la red (nan.ts) suma ahí. Varias esperas a la vez cuentan una sola vez: es tiempo de reloj.
 */
import { AsyncLocalStorage } from 'node:async_hooks'

export type Cuenta = { ms: number; abiertas: number; desde: number }
const actual = new AsyncLocalStorage<Cuenta>()

export function conCuenta<T>(f: () => T): { cuenta: Cuenta; r: T } {
  const cuenta: Cuenta = { ms: 0, abiertas: 0, desde: 0 }
  return { cuenta, r: actual.run(cuenta, f) }
}

/** Corre algo que espera a la red y lo suma a la cuenta del paso en curso (si hay uno). */
export async function esperandoRed<T>(f: () => Promise<T>): Promise<T> {
  const c = actual.getStore()
  if (!c) return f()
  if (c.abiertas++ === 0) c.desde = performance.now()
  try { return await f() } finally { if (--c.abiertas === 0) c.ms += performance.now() - c.desde }
}
