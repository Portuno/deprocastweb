/**
 * El contexto del turno con jerarquía (Fragua #342). Dos cosas, sin gastar una llamada más al modelo:
 * - el tema de la charla antes de buscar: un mensaje corto o que remite a lo anterior («¿y eso cuánto sale?», «lo de
 *   ayer», un dictado partido) no se busca solo en su archivo, por parecido de palabras: se busca con lo último que
 *   venían hablando (sus mensajes de los últimos minutos y el comienzo de la última respuesta);
 * - lo que le llegó por mensajes (WhatsApp primero), ordenado por lo que más le importa: si es alguien de su gente, si
 *   le escribió directo y no en un grupo, si lo nombró, si tiene una misión abierta con esa persona, cuántos mensajes y
 *   qué tan reciente. El turno lo recibe ya ordenado, arriba, no como ruido entre otras cosas. Solo quién y cuándo:
 *   el texto de esos mensajes nunca llega.
 */
import { fechaLocal, type Db } from '../db.ts'

const VENTANA_TEMA = 30 * 60_000
/** Un mensaje que remite a lo anterior: pronombres, «lo de…», «y…» al principio, o que es una pregunta corta. */
const REMITE = /\b(eso|esto|esa|ese|esos|esas|aquello|lo de|lo que (te )?dije|lo anterior|lo mismo|ah[ií]|entonces|tambi[eé]n|el otro|la otra)\b|^(y|pero|entonces|o sea|tipo)\b/i

/** Lo que se busca en su archivo: el mensaje solo, o con el tema de la charla si es corto o remite a lo anterior. */
export function temaDelTurno(db: Db, cid: number, texto: string, ahora = Date.now()): string {
  const t = texto.trim()
  const palabras = t.split(/\s+/).filter(Boolean).length
  if (palabras >= 25 && !REMITE.test(t)) return t
  const filas = db.prepare(`SELECT rol, texto FROM mensajes WHERE conversacion_id = ? AND rol IN ('operador', 'asistente') AND en >= ? AND texto IS NOT NULL ORDER BY id DESC LIMIT 10`).all(cid, ahora - VENTANA_TEMA) as { rol: string; texto: string }[]
  // Lo de él (sin el mensaje de ahora, que ya está guardado) y el comienzo de la última respuesta.
  const suyos = filas.filter((m) => m.rol === 'operador' && m.texto.trim() && !t.includes(m.texto.trim())).slice(0, 3).reverse().map((m) => m.texto.trim().slice(0, 300))
  const respuesta = filas.find((m) => m.rol === 'asistente' && m.texto.trim())?.texto.trim().slice(0, 300)
  const antes = [...suyos, respuesta].filter(Boolean)
  if (!antes.length) return t
  return `${t}\n\n(Tema de la charla: ${antes.join(' · ')})`.slice(0, 1600)
}

type Fila = { en: number; app: string; remitente: string; conversacion: string | null; grupo: number; persona_id: number | null }

/** Lo que le llegó por mensajes en las últimas horas, de a quién, ordenado por lo que más le importa. */
export function recibidosOrdenados(db: Db, mensaje = '', ahora = Date.now(), horas = 12) {
  if (!db.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'mensajes_recibidos'`).get()) return []
  const filas = db.prepare('SELECT en, app, remitente, conversacion, grupo, persona_id FROM mensajes_recibidos WHERE en >= ? AND en <= ? ORDER BY en').all(ahora - horas * 3_600_000, ahora + 60_000) as Fila[]
  const por = new Map<string, { quien: string; app: string; grupo: boolean; personaId: number | null; n: number; ultima: number }>()
  for (const f of filas) {
    const quien = f.grupo && f.conversacion ? f.conversacion : f.remitente
    const k = `${f.app.toLowerCase()}|${quien}`
    const x = por.get(k) ?? { quien, app: f.app, grupo: !!f.grupo, personaId: f.persona_id, n: 0, ultima: 0 }
    x.n++
    x.ultima = Math.max(x.ultima, f.en)
    x.personaId ??= f.persona_id
    por.set(k, x)
  }
  const conMision = new Set((db.prepare(`SELECT DISTINCT entidad_id AS id FROM misiones WHERE entidad_id IS NOT NULL AND estado IN ('activa', 'sugerida', 'parcial')`).all() as { id: number }[]).map((r) => r.id))
  const m = mensaje.toLowerCase()
  return [...por.values()].map((x) => {
    const nombrado = x.quien.length >= 3 && m.includes(x.quien.toLowerCase().split(/\s+/)[0])
    const porque: string[] = []
    let puntos = 0
    if (/whatsapp/i.test(x.app)) puntos += 2
    if (!x.grupo) { puntos += 2; porque.push('directo') } else porque.push('grupo')
    if (x.personaId) { puntos += 3; porque.push('de su gente') }
    if (x.personaId && conMision.has(x.personaId)) { puntos += 2; porque.push('misión abierta') }
    if (nombrado) { puntos += 4; porque.push('lo nombró') }
    const hace = ahora - x.ultima
    puntos += hace < 3_600_000 ? 2 : hace < 3 * 3_600_000 ? 1 : 0
    puntos += Math.min(2, Math.log2(x.n))
    return { ...x, puntos: Math.round(puntos * 10) / 10, porque }
  }).sort((a, b) => b.puntos - a.puntos || b.ultima - a.ultima)
}

/** El bloque del turno: los primeros seis, una línea cada uno (vacío si no llegó nada). */
export function recibidosParaPrompt(db: Db, mensaje = '', ahora = Date.now()): string {
  const xs = recibidosOrdenados(db, mensaje, ahora).slice(0, 6)
  if (!xs.length) return ''
  const hora = (ms: number) => { const d = new Date(ms); return `${fechaLocal(ms) === fechaLocal(ahora) ? '' : `${d.getDate()}/${d.getMonth() + 1} `}${d.toTimeString().slice(0, 5)}` }
  return `Lo que le llegó por mensajes (12 h), ordenado por lo que más le importa (solo quién y cuándo, no el texto: si pregunta qué dijeron, no lo sabés):\n${xs.map((x) => `- ${x.quien} (${x.app}${x.n > 1 ? `, ${x.n} mensajes` : ''}, el último ${hora(x.ultima)}; ${x.porque.join(', ')})`).join('\n')}`
}
