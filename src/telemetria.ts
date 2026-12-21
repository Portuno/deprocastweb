/**
 * Las telemetrías juntas (Fragua #444): lo que mandan el teléfono y la escucha —pantalla y apps, pasos, sueño estimado—
 * y lo que anotó de salud, en una sola lectura. Antes el chat tenía que pedir cuatro herramientas por separado y, si no
 * reconocía la pregunta («¿cómo vengo con las telemetrías?»), contestaba sin datos. Cada parte trae si hay datos y de
 * cuándo es el último envío del teléfono: si el teléfono no mandó nada hoy, se dice eso y no «0 minutos».
 */
import { fechaLocal, type Db } from './db.ts'

const hm = (m: number) => (m >= 60 ? `${Math.floor(m / 60)} h ${m % 60} min` : `${m} min`)

/** Hace cuánto llegó algo del teléfono (uso o pasos), en palabras; null si nunca. */
export function ultimoEnvioTelefono(db: Db, ahora = Date.now()): { en: number; hace: string } | null {
  let en = 0
  for (const tabla of ['uso_telefono', 'actividad_dia']) {
    try { en = Math.max(en, Number((db.prepare(`SELECT COALESCE(MAX(actualizado), 0) AS n FROM ${tabla}`).get() as { n: number }).n) || 0) } catch { /* tabla que todavía no existe */ }
  }
  if (!en) return null
  const min = Math.max(0, Math.round((ahora - en) / 60_000))
  return { en, hace: min < 60 ? `hace ${min} min` : min < 48 * 60 ? `hace ${Math.round(min / 60)} h` : `hace ${Math.round(min / 1440)} días` }
}

/** Cada parte por separado: si una falla, las otras igual llegan (y la que falló dice por qué). */
async function parte<T>(f: () => T | Promise<T>): Promise<T | { error: string }> {
  try { return await f() } catch (e) { return { error: e instanceof Error ? e.message : String(e) } }
}

export async function telemetriaDelDia(db: Db, fecha = fechaLocal(), ahora = Date.now()) {
  const envio = ultimoEnvioTelefono(db, ahora)
  const [uso, actividad, sueno, salud] = await Promise.all([
    parte(async () => {
      const u = (await import('./uso-telefono.ts')).usoDelDia(db, fecha)
      if (!u.hayDatos) return { sinDatos: 'El teléfono no mandó uso de ese día.' }
      return { pantalla: hm(u.pantallaMin), distraccion: hm(u.distraccionMin), desbloqueos: u.desbloqueos, apps: u.apps.slice(0, 6).map((a) => `${a.nombre} ${a.min} min`) }
    }),
    parte(async () => {
      const a = (await import('./territorio.ts')).actividadDelDia(db, fecha)
      return a.pasos ? { pasos: a.pasos, meta: a.meta, avance: `${a.avance}%`, minutosCaminando: a.minutosCaminando, km: a.km, fuente: a.fuente } : { sinDatos: 'Sin pasos registrados ese día (ni del teléfono ni de la escucha).' }
    }),
    parte(async () => {
      const s = (await import('./sueno-estimado.ts')).estimarSueno(db, fecha)
      return s ? { ...s, desde: undefined, hasta: undefined, nota: 'Estimado por la actividad, no medido.' } : { sinDatos: 'No alcanza la actividad de esa noche para estimar el sueño.' }
    }),
    parte(async () => {
      const d = (await import('./salud.ts')).resumenDia(db, fecha)
      return { ...d, registros: d.registros.map((r) => ({ hora: r.hora, tipo: r.tipo, titulo: r.titulo })) }
    }),
  ])
  return {
    fecha,
    telefono: envio ? `último envío del teléfono ${envio.hace}` : 'el teléfono nunca mandó telemetría (falta el permiso «Acceso a uso» o la app móvil)',
    uso, actividad, sueno, salud,
  }
}
