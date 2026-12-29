/**
 * La voz de Mastropiero en la charla: lo que el operador dice (se transcribe y entra al chat como suyo, marcado 🎙) y lo
 * que Mastropiero contesta en voz alta (kokoro, frase por frase, con caché para no pedir dos veces lo mismo).
 * Con el Directo prendido, lo que dice en la charla también cuenta como un momento de voz del Directo.
 */
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { ajuste, type Db } from './db.ts'
import { nanTranscribirDetallado, type SegmentoWhisper } from './nan.ts'
import { esRuido, sesionActiva } from './directo.ts'
import { enviar } from './chat/index.ts'

/** Las voces castellanas de kokoro. Santa por defecto (grave): la del maestro, hasta tener una mejor. */
export const VOCES_MASTROPIERO: Record<string, string> = { em_santa: 'Santa (grave)', em_alex: 'Alex', ef_dora: 'Dora' }
export const vozDeMastropiero = (db: Db) => {
  // Primero la del gestor de voces (Fragua #458); si no, la que se eligió antes en Ajustes.
  try { const g = JSON.parse(ajuste(db, 'voces_agentes') ?? '{}')?.mastropiero?.nube; if (g && VOCES_MASTROPIERO[g]) return g } catch { /* sin asignar */ }
  const v = ajuste(db, 'voz_mastropiero')
  return v && VOCES_MASTROPIERO[v] ? v : 'em_santa'
}

let sintetizar = async (texto: string, voz: string): Promise<Buffer> => (await import('./taller.ts')).sintetizar(texto, voz)
/** Cuánto se espera por un tramo de la charla (Fragua #490): 8 s y algo más según lo que pese; nunca los 5 minutos de un audio largo. */
export const plazoDeTurno = (bytes: number) => Math.min(120_000, 8_000 + Math.round(bytes / 40))
let transcribir = async (db: Db, audio: Buffer, nombre: string): Promise<string | { texto: string; segmentos?: SegmentoWhisper[] }> =>
  nanTranscribirDetallado(db, audio, nombre, { palabras: false, segmentos: true, idioma: 'es', plazo: plazoDeTurno(audio.length), esperas: [500, 1000] })
export function _probarVoz(o: { sintetizar?: typeof sintetizar; transcribir?: typeof transcribir }) {
  if (o.sintetizar) sintetizar = o.sintetizar
  if (o.transcribir) transcribir = o.transcribir
}

/** Lo que no se lee en voz alta: las citas [#id] (o «pieza 123», si el agente las lee: Fragua #458), el markdown, los links. */
export function paraDecir(texto: string, citas = false): string {
  return texto
    .replace(/\[#(\d+)\]/g, citas ? ' (pieza $1)' : '')
    .replace(/https?:\/\/\S+/g, 'el link')
    .replace(/[*_`#>|]+/g, '')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/\s+/g, ' ')
    .trim()
}

/** Para probar una voz de la nube antes de asignarla (Fragua #458), con su timbre (#477): el mp3 de una frase corta, sin guardarlo. */
export async function audioDePrueba(texto: string, voz: string, timbre = 'natural', intensidad = 1): Promise<Buffer> {
  if (!VOCES_MASTROPIERO[voz]) throw new Error(`No hay una voz «${voz}» en la nube`)
  const t = paraDecir(texto).slice(0, 240) || 'Hola. Así sueno.'
  return (await import('./timbre-audio.ts')).timbrarMp3(await sintetizar(t, voz), timbre, intensidad)
}

/** El audio de una frase con la voz de Mastropiero (guardado: la misma frase no se pide dos veces). */
export async function decir(db: Db, texto: string, dir: string, voz = vozDeMastropiero(db)): Promise<string | null> {
  let citas = false
  try { citas = !!JSON.parse(ajuste(db, 'voces_agentes') ?? '{}')?.mastropiero?.citas } catch { /* sin asignar */ }
  const t = paraDecir(texto, citas).slice(0, 600)
  if (!t) return null
  const { timbreDeAgente, timbrarMp3 } = await import('./timbre-audio.ts')
  const { timbre, intensidad } = await timbreDeAgente(db)
  const conTimbre = timbre === 'natural' ? '' : `|${timbre}|${intensidad}`
  const archivo = `tts-${crypto.createHash('sha1').update(`${voz}|${t}${conTimbre}`).digest('hex').slice(0, 16)}.mp3`
  const ruta = path.join(dir, archivo)
  if (!fs.existsSync(ruta)) {
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(ruta, await timbrarMp3(await sintetizar(t, voz), timbre, intensidad))
  }
  return `/adjuntos/${archivo}`
}

/**
 * Un tramo de voz del operador en una conversación: se transcribe; si es ruido (silencio, música, las alucinaciones de
 * Whisper) no pasa nada. Si dijo algo, entra al chat como suyo (marcado voz) y Mastropiero contesta como siempre.
 * Con el Directo prendido, además queda como momento de voz del Directo (así el informe lo incluye y no se graba dos veces).
 */
export async function escucharTurno(db: Db, cid: number, audio: Buffer, o: { nombre?: string; segundos?: number | null; hud?: string | null; extra?: string | null; vivo?: boolean; ahora?: number } = {}): Promise<{ texto: string | null }> {
  const ahora = o.ahora ?? Date.now()
  if (audio.length < 1500) return { texto: null }
  const tr = await transcribir(db, audio, o.nombre || 'voz.webm')
  const texto = (typeof tr === 'string' ? tr : tr.texto).trim()
  if (!texto || esRuido(texto)) return { texto: null }
  // La charla en vivo también queda en bruto, en tandas (rollos.ts). Un dictado suelto no: es un mensaje.
  if (o.vivo) {
    const dura = Math.max(1, o.segundos ?? 5), R = await import('./rollos.ts')
    void R.sumarSinFrenar(db, { origen: `charla:${cid}`, pista: 'el', desde: ahora - dura * 1000, hasta: ahora, datos: audio, nombre: o.nombre || 'voz.webm', segmentos: R.dichosDe(tr, dura) }, ahora)
  }
  void import('./google/drive.ts').then((d) => d.alDrive(db, { datos: audio, nombre: o.nombre || 'voz.webm', tipo: 'audio', origen: 'chat', descripcion: texto })).catch(() => {})
  const s = sesionActiva(db)
  if (s) {
    db.prepare(`INSERT INTO directo_momentos (sesion_id, tipo, desde, hasta, texto) VALUES (?, 'voz', ?, ?, ?)`)
      .run(s.id, ahora - Math.max(1, o.segundos ?? 5) * 1000, ahora, texto.slice(0, 8000))
    db.prepare('UPDATE directo_sesiones SET ultimo = ? WHERE id = ?').run(ahora, s.id)
  }
  void enviar(db, cid, texto, { hud: o.hud ?? null, via: 'voz', extra: o.extra ?? null })
  return { texto }
}
