/**
 * El tablero del teléfono (Mobile 2.13): lo que la app muestra al abrir, en una sola vuelta.
 * - La agenda: lo que queda de hoy y lo próximo (Google Calendar o los .ics, más lo de Deprocast con fecha: misiones y
 *   la Línea), sin el horario fijo de fondo.
 * - El correo: los no leídos de la bandeja (lo suyo y el ruido no cuentan).
 * - Las conexiones: Google (con los permisos que faltan), Gmail, Calendario, Telegram y WhatsApp; cada una ok o qué le
 *   pasa, en pocas palabras.
 * Lo de la run, lo que suena y lo que espera en Validar lo pone el teléfono (ya lo tiene).
 * Nada de esto puede trabar la apertura: Google tiene 4 segundos; si no llega, el tablero sale sin agenda y lo dice.
 */
import type { Db } from './db.ts'
import { fechaLocal } from './db.ts'

export type Conexion = { id: string; nombre: string; ok: boolean; detalle: string | null }
export type EventoTablero = { titulo: string; fecha: string; hora: string | null; fin: string | null; lugar: string | null; capa: string; url: string | null }

const conLimite = <T>(p: Promise<T>, ms: number): Promise<T | null> => Promise.race([p, new Promise<null>((r) => setTimeout(() => r(null), ms).unref?.())])
const HORA = 3_600_000

/** El momento de un evento (hora local del servidor, que es la de él). Los de todo el día, a las 00:00. */
const momento = (e: { fecha: string; hora: string | null }) => new Date(`${e.fecha}T${e.hora ?? '00:00'}:00`).getTime()

export async function agendaParaTelefono(db: Db, ahora = Date.now()): Promise<{ hoy: EventoTablero[]; proximo: EventoTablero | null; aviso: string | null }> {
  const hoy = fechaLocal(ahora)
  const hasta = fechaLocal(ahora + 7 * 24 * HORA)
  const { itemsDelCalendario } = await import('./agenda.ts')
  const r = await conLimite(itemsDelCalendario(db, hoy, hasta, new Set(['google', 'linea', 'mision'])), 4000).catch((e) => ({ items: [], aviso: e instanceof Error ? e.message : String(e) }))
  if (!r) return { hoy: [], proximo: null, aviso: 'El calendario tardó demasiado' }
  const items = r.items
    .filter((x) => !x.fondo)
    .map((x) => ({ titulo: x.titulo, fecha: x.fecha, hora: x.todoElDia ? null : x.hora, fin: x.todoElDia ? null : x.fin, lugar: x.lugar, capa: x.capa, url: x.url }))
  // Lo mismo con dos títulos (Google y la misión o la Línea) es uno solo (Fragua #374).
  const unidos = (await import('./modulos-telefono.ts')).unirRepetidos(items).map(({ tambien: _, ...x }) => x as EventoTablero)
    .sort((a, b) => momento(a) - momento(b))
  // Lo de hoy que no terminó (un evento con hora sigue «de hoy» hasta su fin, o una hora después de empezar).
  const sigue = (e: EventoTablero) => {
    if (!e.hora) return true
    const fin = e.fin ? new Date(`${e.fecha}T${e.fin}:00`).getTime() : momento(e) + HORA
    return fin > ahora
  }
  const deHoy = unidos.filter((e) => e.fecha === hoy && sigue(e)).slice(0, 8)
  const proximo = unidos.find((e) => e.hora && momento(e) >= ahora - 5 * 60_000 && sigue(e)) ?? unidos.find((e) => e.fecha > hoy) ?? null
  return { hoy: deHoy, proximo, aviso: r.aviso }
}

export async function conexionesParaTelefono(db: Db, ahora = Date.now()): Promise<Conexion[]> {
  const out: Conexion[] = []
  const g = (await import('./google/oauth.ts')).estadoGoogle(db)
  out.push({ id: 'google', nombre: 'Google', ok: g.conectado && !g.error && !g.faltan.length, detalle: !g.conectado ? (g.configurado ? 'Sin conectar' : 'Sin configurar') : g.error ? 'Hay que reconectar' : g.faltan.length ? `Faltan permisos: ${g.faltan.join(', ')}` : g.email })
  if (g.conectado) {
    const m = (await import('./google/gmail.ts')).estadoGmail(db)
    const viejo = !m.sincronizado || ahora - m.sincronizado > 6 * HORA
    out.push({ id: 'gmail', nombre: 'Gmail', ok: !viejo, detalle: !m.sincronizado ? 'Nunca sincronizó' : viejo ? `Sin traer desde ${fechaLocal(m.sincronizado)}` : null })
  }
  const cal = (await import('./agenda.ts')).estadoCalendario()
  out.push({ id: 'calendario', nombre: 'Calendario', ok: cal.conectado || cal.soloLectura, detalle: cal.conectado ? null : cal.soloLectura ? 'Solo lectura (.ics)' : 'Sin conectar' })
  const tg = (await import('./telegram.ts')).estadoTelegram()
  if (tg.configurado) out.push({ id: 'telegram', nombre: 'Telegram', ok: tg.chat, detalle: tg.chat ? null : 'Falta escribirle al bot' })
  const w = (await import('./whatsapp.ts')).estadoWhatsapp(db)
  if (w.configurado) out.push({ id: 'whatsapp', nombre: 'WhatsApp', ok: !!w.vinculado, detalle: !w.vinculado ? 'Sin vincular' : w.ventanaAbierta ? null : 'Ventana cerrada (escribile para abrirla)' })
  return out
}

export async function tableroParaTelefono(db: Db, ahora = Date.now()) {
  const [agenda, conexiones] = await Promise.all([agendaParaTelefono(db, ahora), conexionesParaTelefono(db, ahora)])
  const google = conexiones.find((c) => c.id === 'google')
  let correo: { noLeidos: number; conectado: boolean } = { noLeidos: 0, conectado: false }
  if (google && google.detalle !== 'Sin conectar' && google.detalle !== 'Sin configurar') {
    try { correo = { noLeidos: (await import('./google/gmail.ts')).estadoGmail(db).noLeidos, conectado: true } } catch { /* sin tabla de correos todavía */ }
  }
  return { en: ahora, agenda, correo, conexiones }
}
