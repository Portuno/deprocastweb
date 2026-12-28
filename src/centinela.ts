/**
 * El centinela (Fragua #492): cada minuto mira lo que falla y, sobre todo, lo que se queda callado, para que lo sepa él
 * antes de chocárselo. El vigía (vigia.ts) mira cada 15 minutos la salud de cada pieza; esto es lo urgente:
 * - errores: el mismo error tres veces en diez minutos, o una llamada que se cayó y no volvió;
 * - silencios: un mensaje suyo sin respuesta, una tarea de fondo que empezó y no termina (las que siguen la saltean sin
 *   decir nada), rutinas y encargos que no corrieron a su hora.
 * Solo lee y avisa; no arregla nada solo. Sin modelo: no gasta tokens.
 */
import { fechaLocal, type Db } from './db.ts'
import { pulso } from './fallos.ts'
import { modoDe } from './gasto.ts'
import { topeAlcanzado } from './nan.ts'
import { pendientes } from './rutinas.ts'
import { enPausaPorSaldo } from './sin-saldo.ts'
import type { Problema } from './vigia.ts'

const MIN = 60_000
const hm = (t: number) => new Date(t).toLocaleTimeString('es-AR', { hour: '2-digit', minute: '2-digit', hour12: false })

/** Errores repetidos: cuántos iguales, y en cuánto rato. */
const REPETIDO = 3
const RAFAGA = 10 * MIN
/** Un mensaje suyo sin respuesta: si nadie lo está pensando, y si lo está pensando hace demasiado. */
const SIN_RESPUESTA = 6 * MIN
const PENSANDO_MUCHO = 25 * MIN
/** Una tarea de fondo abierta: las que esperan al modelo pieza por pieza pueden tardar; las demás son cortas. */
const COLGADA = 30 * MIN
const COLGADA_LARGA = 3 * 60 * MIN
const LARGAS = /^(rutina|previos|reproceso|youtube|observatorio|vectores|drive$|programados|takeout)/
/** Lo que tenía hora y no corrió. */
const ATRASO = 90 * MIN

export type Marca = { nombre: string; desde: number; hasta: number | null }
/** Lo que pasa en el proceso y no está en la base: las tareas en marcha, si una charla se está pensando, desde cuándo corre. */
export type Proceso = { enMarcha?: Marca[]; estaPensando?: (cid: number) => boolean; arranco?: number; ahora?: number }

/** Lo que falla y se repite ahora mismo (del pulso de este proceso; lo ajeno y lo que se recuperó solo no cuentan). */
export function rafagas(ahora: number): Problema[] {
  const por = new Map<string, { n: number; mensaje: string; origen: string }>()
  for (const f of pulso) {
    if (ahora - f.en > RAFAGA || f.ajeno || f.recuperado) continue
    const g = por.get(f.huella) ?? { n: 0, mensaje: f.mensaje, origen: f.origen }
    g.n++
    g.mensaje = f.mensaje
    por.set(f.huella, g)
  }
  // La clave es la del vigía: el mismo error no se avisa dos veces por los dos caminos.
  return [...por].filter(([, g]) => g.n >= REPETIDO || g.origen === 'llamada')
    .map(([huella, g]) => ({ clave: `error:${huella}`, texto: g.origen === 'llamada' ? g.mensaje.slice(0, 200) : `falló ${g.n} veces en los últimos 10 minutos (${g.origen}): ${g.mensaje.slice(0, 140)}` }))
}

/** El último mensaje suyo a Mastropiero (de las últimas 3 horas), si nadie le contestó. */
function sinRespuesta(db: Db, p: Proceso, ahora: number): Problema[] {
  const ms = db.prepare(`SELECT m.conversacion_id AS cid, MAX(m.id) AS id, MAX(m.en) AS en FROM mensajes m JOIN conversaciones c ON c.id = m.conversacion_id
    WHERE m.rol = 'operador' AND c.con = 'mastropiero' AND COALESCE(m.via, '') <> 'encargo' AND m.en > ? GROUP BY m.conversacion_id`).all(ahora - 3 * 60 * MIN) as { cid: number; id: number; en: number }[]
  return ms.filter((m) => {
    if (ahora - m.en < (p.estaPensando?.(m.cid) ? PENSANDO_MUCHO : SIN_RESPUESTA)) return false
    return !db.prepare(`SELECT 1 FROM mensajes WHERE conversacion_id = ? AND id > ? AND rol = 'asistente' AND TRIM(COALESCE(texto, '')) <> '' AND COALESCE(modelo, '') <> 'rutina' LIMIT 1`).get(m.cid, m.id)
  }).map((m) => ({ clave: `silencio:mensaje:${m.id}`, texto: `tu mensaje de las ${hm(m.en)} quedó sin respuesta` }))
}

/** Las tareas de fondo que empezaron y no terminan. Los pedidos («GET /…») no: una pantalla abierta es un pedido largo. */
function colgadas(p: Proceso, ahora: number): Problema[] {
  const vieja = new Map<string, number>()
  for (const m of p.enMarcha ?? []) {
    if (m.hasta !== null || /^[A-Z]+ \//.test(m.nombre)) continue
    if (ahora - m.desde > (LARGAS.test(m.nombre) ? COLGADA_LARGA : COLGADA)) vieja.set(m.nombre, Math.min(m.desde, vieja.get(m.nombre) ?? Infinity))
  }
  return [...vieja].map(([nombre, desde]) => ({ clave: `silencio:tarea:${nombre}`, texto: `«${nombre}» empezó a las ${hm(desde)} y no terminó` }))
}

/** Rutinas y encargos con hora que no corrieron. Con lo de fondo en pausa, sin saldo o con el tope del día, es lo esperado. */
function atrasados(db: Db, p: Proceso, ahora: number): Problema[] {
  if (process.env.MASTRO_SIN_RUTINAS || (p.arranco && ahora - p.arranco < 30 * MIN)) return []
  if (modoDe(db, 'fondo', ahora) === 'pausa' || enPausaPorSaldo(db, ahora) || topeAlcanzado(db, ahora)) return []
  const d = new Date(ahora)
  const minuto = d.getHours() * 60 + d.getMinutes()
  // La que nunca corrió (una base recién hecha) todavía no tiene con qué estar atrasada.
  const rs = pendientes(db, ahora).filter((r) => { if (!r.ultimaFecha) return false; const [h, m] = r.hora.split(':').map(Number); return (minuto - (h * 60 + m)) * MIN > ATRASO })
  const es = db.prepare('SELECT id, titulo, proximo FROM programados WHERE activo = 1 AND proximo IS NOT NULL AND proximo < ?').all(ahora - ATRASO) as { id: number; titulo: string; proximo: number }[]
  const lista = (xs: string[]) => `${xs.slice(0, 3).join(', ')}${xs.length > 3 ? ` y ${xs.length - 3} más` : ''}`
  return [
    ...(rs.length ? [{ clave: `silencio:rutinas:${fechaLocal(ahora)}`, texto: `no ${rs.length === 1 ? 'corrió' : 'corrieron'} a su hora: ${lista(rs.map((r) => `«${r.nombre}» (${r.hora})`))}` }] : []),
    ...(es.length ? [{ clave: `silencio:encargos:${es.map((e) => `${e.id}@${e.proximo}`).join(',').slice(0, 120)}`, texto: `${es.length === 1 ? 'un encargo no salió' : 'encargos que no salieron'} a su hora: ${lista(es.map((e) => `«${e.titulo.slice(0, 50)}»`))}` }] : []),
  ]
}

/** Lo que se quedó callado y tendría que haber hablado. */
export function silencios(db: Db, p: Proceso = {}): Problema[] {
  const ahora = p.ahora ?? Date.now()
  return [...sinRespuesta(db, p, ahora), ...colgadas(p, ahora), ...atrasados(db, p, ahora)]
}

/** Por WhatsApp; con la ventana cerrada, en la charla de Hoy, que también sale por Telegram: lo urgente no se queda en una pantalla. */
async function avisar(db: Db, texto: string, ahora: number): Promise<boolean> {
  if (await (await import('./whatsapp.ts')).decirPorWhatsapp(db, texto, ahora).catch(() => false)) return true
  const { conversacionHoy, mensajeDeMastropiero } = await import('./chat/index.ts')
  return mensajeDeMastropiero(db, conversacionHoy(db).id, texto, { urgente: true }, ahora)
}

/** La ronda del minuto: lo urgente, avisado una vez (comparte la memoria de lo avisado con el vigía). */
export async function rondaCentinela(db: Db, p: Proceso & { decir?: (texto: string) => Promise<boolean> } = {}): Promise<{ avisados: Problema[]; mandado: boolean }> {
  const ahora = p.ahora ?? Date.now()
  const problemas = [...rafagas(ahora), ...silencios(db, { ...p, ahora })]
  if (!problemas.length) return { avisados: [], mandado: false }
  const { avisarProblemas } = await import('./vigia.ts')
  return avisarProblemas(db, problemas, { ahora, decir: p.decir ?? ((t) => avisar(db, t, ahora)) })
}
