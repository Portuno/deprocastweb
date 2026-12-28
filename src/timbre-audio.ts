/**
 * Los timbres (Fragua #477) sobre un audio ya hecho, en la nube: el mp3 de kokoro se pasa a PCM con ffmpeg, se le aplica
 * el timbre (src/timbres.ts, el mismo que usa el teléfono en la llamada) y vuelve a mp3. Sin ffmpeg, o con el timbre
 * natural, el audio sale como entró: nunca se pierde una nota de voz por el efecto.
 */
import { spawn } from 'node:child_process'
import { aplicarTimbrePcm, timbreDe } from './timbres.ts'
import { leerWav } from './conciencia/huella.ts'
import type { Db } from './db.ts'

const SR = 24000

function ffmpeg(args: string[], entrada: Buffer, ms = 60_000): Promise<Buffer> {
  return new Promise((listo, falla) => {
    const p = spawn('ffmpeg', ['-hide_banner', '-loglevel', 'error', ...args], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true })
    const out: Buffer[] = [], err: Buffer[] = []
    const corte = setTimeout(() => { p.kill(); falla(new Error('ffmpeg tardó demasiado')) }, ms)
    p.stdout.on('data', (d: Buffer) => out.push(d))
    p.stderr.on('data', (d: Buffer) => err.push(d))
    p.on('error', (e) => { clearTimeout(corte); falla(e) })
    p.on('close', (c) => { clearTimeout(corte); if (c === 0) listo(Buffer.concat(out)); else falla(new Error(`ffmpeg: ${Buffer.concat(err).toString().slice(0, 300)}`)) })
    p.stdin.on('error', () => { /* lo dice close */ })
    p.stdin.end(entrada)
  })
}

const aInt16 = (b: Buffer) => new Int16Array(b.buffer.slice(b.byteOffset, b.byteOffset + (b.length & ~1)))
const deInt16 = (x: Int16Array) => Buffer.from(x.buffer, x.byteOffset, x.byteLength)

/** Cualquier audio como muestras mono a 16 kHz (-1 a 1), sin trabar el servidor. null si ffmpeg no está o no lo entiende. */
export async function pcmDeAudio(datos: Buffer, segundos?: number): Promise<Float32Array | null> {
  const w = leerWav(new Uint8Array(datos)) // un WAV ya a 16 kHz no necesita ffmpeg
  if (w?.sr === 16000) return segundos ? w.muestras.subarray(0, segundos * 16000) : w.muestras
  try {
    const x = aInt16(await ffmpeg(['-i', 'pipe:0', ...(segundos ? ['-t', String(segundos)] : []), '-f', 's16le', '-ac', '1', '-ar', '16000', 'pipe:1'], datos))
    return x.length ? Float32Array.from(x, (v) => v / 32768) : null
  } catch { return null }
}

/** Un mp3 con el timbre aplicado (o el mismo, si es natural o no se pudo). */
export async function timbrarMp3(mp3: Buffer, timbre: string, intensidad = 1): Promise<Buffer> {
  if (timbreDe(timbre).id === 'natural' || intensidad <= 0) return mp3
  try {
    const pcm = await ffmpeg(['-i', 'pipe:0', '-f', 's16le', '-ac', '1', '-ar', String(SR), 'pipe:1'], mp3)
    const y = aplicarTimbrePcm(aInt16(pcm), SR, timbre, intensidad)
    return await ffmpeg(['-f', 's16le', '-ar', String(SR), '-ac', '1', '-i', 'pipe:0', '-c:a', 'libmp3lame', '-b:a', '64k', '-f', 'mp3', 'pipe:1'], deInt16(y))
  } catch (e) {
    console.error('  timbre:', e instanceof Error ? e.message : e)
    return mp3
  }
}

/** PCM de 16 bits (la voz de Gemini) con el timbre: no hace falta ffmpeg. */
export const timbrarPcm = (pcm: Buffer, sr: number, timbre: string, intensidad = 1): Buffer => deInt16(aplicarTimbrePcm(aInt16(pcm), sr, timbre, intensidad))

/** El timbre que tiene asignado un agente (Mastropiero, si no se dice). */
export async function timbreDeAgente(db: Db, clave = 'mastropiero'): Promise<{ timbre: string; intensidad: number }> {
  const { vozDe } = await import('./voces-agentes.ts')
  const v = vozDe(db, clave)
  return { timbre: timbreDe(v.timbre).id, intensidad: v.intensidad }
}
