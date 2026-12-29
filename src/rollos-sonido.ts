/**
 * El sonido de los rollos (rollos.ts) en disco: leer un trozo, armar el audio de una tanda con cada trozo en su segundo y
 * callar unos segundos de un audio ya armado. Todo con ffmpeg aparte, sin trabar el servidor ni tener una tanda entera
 * de muestras en memoria.
 */
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { resolverRuta } from './db.ts'
import { leerWav } from './conciencia/huella.ts'
import { SR, type Tramo } from './rollos-oido.ts'

/** el: su micrófono. agente: la voz de la IA. medio: lo que suena en la pantalla. */
export type Pista = 'el' | 'agente' | 'medio'
/** Un pedazo de sonido: cuándo sonó (ms) y su archivo en dirRollos(). */
export type Pedazo = { id: number; pista: Pista; desde: number; hasta: number; archivo: string }

/** Los trozos que esperan a su tanda. En los tests nunca es la carpeta de datos de verdad. */
export const dirRollos = () => path.resolve(process.env.MASTRO_ROLLOS ?? (process.env.NODE_TEST_CONTEXT ? path.join(os.tmpdir(), `mastro-rollos-${process.pid}`) : path.join(path.dirname(resolverRuta()), 'rollos')))

/** Opus con menos esfuerzo: suena igual a estos bitrates y una tanda de 80 minutos se arma en la mitad del tiempo. */
const OPUS = ['-c:a', 'libopus', '-compression_level', '3', '-b:a']

/** Una pasada de ffmpeg con entrada por stdin; devuelve lo que sale. */
function ffmpeg(args: string[], entrada: Buffer, ms: number): Promise<Buffer> {
  return new Promise((listo, falla) => {
    const p = spawn('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', ...args], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true })
    const out: Buffer[] = []
    let err = ''
    const corte = setTimeout(() => { p.kill(); falla(new Error('ffmpeg tardó demasiado')) }, ms)
    p.stdout.on('data', (d: Buffer) => out.push(d))
    p.stderr.on('data', (d) => { err += d })
    p.on('error', (e) => { clearTimeout(corte); falla(e) })
    p.on('close', (c) => { clearTimeout(corte); if (c === 0) listo(Buffer.concat(out)); else falla(new Error(`ffmpeg: ${err.slice(0, 300)}`)) })
    p.stdin.on('error', () => { /* lo dice close */ })
    p.stdin.end(entrada)
  })
}

/** Las muestras de un trozo (mono), ya con lo mudo en cero. null si el archivo no está o no se entiende. */
export async function muestras(t: Pedazo, sr: number, mudos: Tramo[]): Promise<Int16Array | null> {
  const datos = await fs.promises.readFile(path.join(dirRollos(), t.archivo)).catch(() => null)
  if (!datos) return null
  const w = leerWav(datos)
  let m: Int16Array
  if (w?.sr === sr) m = Int16Array.from(w.muestras, (v) => Math.max(-32768, Math.min(32767, Math.round(v * 32768))))
  else {
    const b = await ffmpeg(['-i', 'pipe:0', '-f', 's16le', '-ac', '1', '-ar', String(sr), 'pipe:1'], datos, 120_000).catch(() => null)
    if (!b?.length) return null
    m = new Int16Array(new Uint8Array(b.subarray(0, b.length & ~1)).buffer)
  }
  const en = (ms: number) => Math.min(m.length, Math.max(0, Math.round(((ms - t.desde) / 1000) * sr)))
  for (const x of mudos) m.fill(0, en(x.desde), en(x.hasta))
  return m
}

/** Una tanda entera en un ogg (opus): el segundo N es el N desde `desde`. Con dos pistas, la suya va a la izquierda. */
export async function armarAudio(ts: Pedazo[], desde: number, hasta: number, mudos: Tramo[], nombre: string): Promise<Buffer> {
  const sr = ts.some((t) => t.pista !== 'el' || !t.archivo.endsWith('.wav')) ? 24000 : SR
  const canales = new Set(ts.map((t) => t.pista === 'el')).size
  await fs.promises.mkdir(dirRollos(), { recursive: true })
  const salida = path.join(dirRollos(), `armado-${nombre}.ogg`)
  const p = spawn('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-f', 's16le', '-ar', String(sr), '-ac', String(canales), '-i', 'pipe:0', ...OPUS, canales === 2 ? '72k' : '48k', salida], { stdio: ['pipe', 'ignore', 'pipe'], windowsHide: true })
  let err = ''
  p.stderr.on('data', (d) => { err += d })
  p.stdin.on('error', () => { /* lo dice el cierre */ })
  const cierre = new Promise<void>((ok, mal) => { p.on('error', mal); p.on('close', (c) => (c === 0 ? ok() : mal(new Error(`ffmpeg: ${err.slice(0, 300)}`)))) })
  cierre.catch(() => { /* se espera abajo */ })
  try {
    const PASO = 30_000, abiertos = new Map<number, Int16Array | null>()
    for (let a = desde; a < hasta && p.exitCode == null; a += PASO) {
      const largo = Math.ceil((Math.min(PASO, hasta - a) / 1000) * sr), y = new Int16Array(largo * canales)
      for (const t of ts) {
        if (t.hasta <= a) { abiertos.delete(t.id); continue }
        if (t.desde >= a + PASO) continue
        if (!abiertos.has(t.id)) abiertos.set(t.id, await muestras(t, sr, mudos))
        const m = abiertos.get(t.id)
        if (!m) continue
        const corre = Math.round(((t.desde - a) / 1000) * sr), c = canales === 2 && t.pista !== 'el' ? 1 : 0
        for (let i = Math.max(0, corre); i < Math.min(largo, corre + m.length); i++) y[i * canales + c] = m[i - corre]
      }
      if (!p.stdin.write(Buffer.from(y.buffer))) await Promise.race([once(p.stdin, 'drain').catch(() => cierre), cierre]) // si ffmpeg se cae, lo cuenta él
      await new Promise<void>((ok) => setImmediate(ok))
    }
    p.stdin.end()
    await cierre
    return await fs.promises.readFile(salida)
  } finally {
    p.kill()
    fs.rmSync(salida, { force: true })
  }
}

/** El mismo ogg con esos segundos en silencio. */
export async function callarEnOgg(datos: Buffer, segundos: Tramo[]): Promise<Buffer> {
  const filtro = segundos.map((t) => `volume=enable='between(t,${t.desde.toFixed(3)},${t.hasta.toFixed(3)})':volume=0`).join(',')
  return ffmpeg(['-i', 'pipe:0', '-af', filtro, ...OPUS, '72k', '-f', 'ogg', 'pipe:1'], datos, 10 * 60_000)
}
