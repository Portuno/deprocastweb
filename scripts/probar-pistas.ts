/**
 * Fase 1 de guardar las conversaciones con IAs: ¿se pueden grabar a la vez, en Linux, el micrófono y lo que suena en la
 * compu, en dos pistas separadas y sincronizadas? Es solo una prueba: no transcribe, no sube nada, no toca la base.
 *
 * Uso: npm run probar-pistas                 → graba 2 minutos (Enter corta antes) y da el veredicto
 *      npm run probar-pistas -- --segundos=30
 *      npm run probar-pistas -- --sincro     → 10 s de pitidos por los PARLANTES: mide el desfase entre pistas
 *      MIC=… SALIDA=…                        → otros dispositivos (los nombres salen de `pactl list short sources`)
 *
 * Necesita ffmpeg y pactl (PulseAudio o PipeWire con pipewire-pulse). No importa nada del repo: el archivo anda suelto.
 * Deja data/pruebas-pistas/<fecha>/{microfono.wav, sistema.wav, informe.txt}.
 */
import fs from 'node:fs'
import path from 'node:path'
import { execFileSync, spawn, spawnSync } from 'node:child_process'

const SR = 8000
/** Un tramo de 20 ms: alcanza para ver sílabas y pausas. */
const PASO = SR / 50
/** Menos habla que esto en una pista no prueba que se la escuche. */
const MIN_VOZ = 3
/** Desde acá, el micrófono sube y baja con el sistema: está oyendo los parlantes. */
const FUGA = 0.5

export type Medida = { segundos: number; pico: number; voz: number }
export type Resultado = { mic: Medida; sis: Medida; fuga: number; ok: boolean; problemas: string[] }

/** El volumen (RMS) de cada tramo. */
export function envolvente(x: Float32Array, paso = PASO): Float32Array {
  const e = new Float32Array(Math.floor(x.length / paso))
  for (let i = 0; i < e.length; i++) {
    let s = 0
    for (let j = i * paso; j < (i + 1) * paso; j++) s += x[j] * x[j]
    e[i] = Math.sqrt(s / paso)
  }
  return e
}
const db = (v: number) => Math.max(-100, 20 * Math.log10(v || 1e-9))

/** Cuánto hay de algo que sube y baja sobre su propio fondo, como el habla: un zumbido o un soplido parejo no cuentan. */
export function medir(x: Float32Array): Medida {
  const e = Array.from(envolvente(x), db).sort((a, b) => a - b)
  const umbral = Math.max(-55, (e[Math.floor(e.length * 0.1)] ?? -100) + 10)
  let pico = 0
  for (const v of x) pico = Math.max(pico, Math.abs(v))
  return { segundos: x.length / SR, pico: db(pico), voz: e.filter((v) => v > umbral).length * (PASO / SR) }
}

/**
 * El parecido entre los volúmenes de las dos pistas (-1 a 1) y a cuántos segundos de distancia es mayor (mic − sistema).
 * Con `soloSistema` mira nada más los turnos del sistema (medio segundo alrededor de donde suena): así su propia voz, que
 * va en otros turnos, no tapa que el micrófono esté oyendo los parlantes.
 */
export function parecido(mic: Float32Array, sis: Float32Array, desde: number, hasta: number, paso = PASO, soloSistema = false): { r: number; desfase: number } {
  const a = envolvente(mic, paso), b = envolvente(sis, paso)
  const cerca = Math.round((0.5 * SR) / paso), turno = new Uint8Array(b.length).fill(soloSistema ? 0 : 1)
  if (soloSistema) b.forEach((v, i) => { if (db(v) > -45) turno.fill(1, Math.max(0, i - cerca), i + cerca + 1) })
  let r = 0, mejor = 0
  for (let k = Math.round((desde * SR) / paso); k <= Math.round((hasta * SR) / paso); k++) {
    let n = 0, sa = 0, sb = 0, saa = 0, sbb = 0, sab = 0
    for (let i = Math.max(0, -k); i < b.length && i + k < a.length; i++) {
      if (!turno[i]) continue
      const p = a[i + k], q = b[i]
      n++; sa += p; sb += q; saa += p * p; sbb += q * q; sab += p * q
    }
    const den = Math.sqrt((n * saa - sa * sa) * (n * sbb - sb * sb))
    const v = n > 20 && den > 0 ? (n * sab - sa * sb) / den : 0
    if (v > r) { r = v; mejor = k }
  }
  return { r, desfase: (mejor * paso) / SR }
}

export function juzgar(mic: Float32Array, sis: Float32Array): Resultado {
  const m = medir(mic), s = medir(sis), fuga = parecido(mic, sis, 0, 0.5, PASO, true).r
  const problemas: string[] = []
  const pista = (n: string, x: Medida, pista: string) => {
    if (!x.segundos) problemas.push(`${n}: no llegó ningún dato.`)
    else if (x.pico <= -80) problemas.push(`${n}: grabó, pero es silencio. ${pista}`)
    else if (x.voz < MIN_VOZ) problemas.push(`${n}: hay sonido, pero solo ${x.voz.toFixed(1)} s parecen habla. ${pista}`)
  }
  pista('Micrófono', m, 'Puede estar silenciado, o ser otro: probá con MIC=…')
  pista('Sistema', s, 'La llamada puede estar sonando por otra salida: probá con SALIDA=…')
  if (m.segundos && s.segundos && Math.abs(m.segundos - s.segundos) > 0.5) problemas.push(`Las pistas no duran lo mismo: ${m.segundos.toFixed(1)} s y ${s.segundos.toFixed(1)} s.`)
  if (fuga >= FUGA) problemas.push(`El micrófono también oye a la IA (parecido ${fuga.toFixed(2)}): con parlantes, lo que dijo ella quedaría como dicho por vos. Repetila con auriculares.`)
  return { mic: m, sis: s, fuga, ok: !problemas.length, problemas }
}

/** Un solo ffmpeg para las dos: con -isync, el sistema se acomoda a la hora de inicio del micrófono, y lo que falta va en silencio. */
export function argumentos(mic: string[], sis: string[], carpeta: string, segundos: number, isync: boolean, ext: 'wav' | 'flac' = 'wav'): string[] {
  const salida = (i: number, n: string) => ['-map', `${i}:a`, '-af', 'aresample=async=1:first_pts=0', '-t', String(segundos), '-c:a', ext === 'flac' ? 'flac' : 'pcm_s16le', path.join(carpeta, `${n}.${ext}`)]
  return ['-hide_banner', '-loglevel', 'error', '-y', '-thread_queue_size', '1024', ...mic, '-thread_queue_size', '1024', ...(isync ? ['-isync', '0'] : []), ...sis,
    ...salida(0, 'microfono'), ...salida(1, 'sistema')]
}

export function leer(archivo: string, segundos?: number): Float32Array {
  if (!fs.existsSync(archivo)) return new Float32Array()
  const r = spawnSync('ffmpeg', ['-loglevel', 'error', '-i', archivo, ...(segundos ? ['-t', String(segundos)] : []), '-f', 's16le', '-ac', '1', '-ar', String(SR), 'pipe:1'], { maxBuffer: 1 << 28 })
  const b = r.stdout ?? Buffer.alloc(0)
  return Float32Array.from({ length: b.length >> 1 }, (_, i) => b.readInt16LE(i * 2) / 32768)
}

const pactl = (...a: string[]) => execFileSync('pactl', a, { encoding: 'utf8', env: { ...process.env, LC_ALL: 'C' } }).trim()

/** Graba con el aviso a la vista; Enter o Ctrl+C cortan y lo grabado queda. */
export function grabar(args: string[], segundos: number): Promise<string> {
  return new Promise((listo, falla) => {
    const p = spawn('ffmpeg', args, { stdio: ['pipe', 'ignore', 'pipe'] })
    let err = ''
    const t0 = Date.now()
    const cortar = () => { try { p.stdin.write('q') } catch { /* ya cerró */ } setTimeout(() => p.kill('SIGTERM'), 3000).unref(); setTimeout(() => p.kill('SIGKILL'), 6000).unref() }
    const reloj = setInterval(() => process.stdout.write(`\r\x1b[31m● GRABANDO\x1b[0m micrófono y sistema · ${Math.floor((Date.now() - t0) / 1000)} de ${segundos} s · Enter corta `), 500)
    // Si una pista no manda nada, ffmpeg la espera para siempre: se corta igual.
    const tope = setTimeout(cortar, (segundos + 5) * 1000)
    process.on('SIGINT', cortar)
    process.stdin.once('data', cortar)
    process.stdin.resume() // si antes hubo preguntas, quedó en pausa
    p.stdin.on('error', () => { /* lo dice close */ })
    p.stderr.on('data', (d: Buffer) => { err += d })
    const fin = () => { clearInterval(reloj); clearTimeout(tope); process.off('SIGINT', cortar); process.stdin.pause(); process.stdout.write('\r\x1b[K■ Cortado: ya no graba.\n') }
    p.on('error', (e) => { fin(); falla(e) })
    p.on('close', () => { fin(); listo(err.trim()) })
  })
}

/** El micrófono y la salida por defecto (o MIC=… y SALIDA=…). Si falta algo, lo dice y termina. */
export function elegirFuentes(): { mic: string; sis: string; fuentes: string; isync: boolean } {
  if (process.platform !== 'linux') { console.error('Esto es para Linux (PulseAudio o PipeWire).'); process.exit(2) }
  for (const [c, a] of [['ffmpeg', '-version'], ['pactl', '--version']]) if (spawnSync(c, [a]).error) { console.error(`Falta ${c}. En Debian o Ubuntu: sudo apt install ffmpeg pulseaudio-utils`); process.exit(2) }
  // `pactl info` y no `get-default-sink`, que no está en las versiones viejas.
  const info = pactl('info')
  const mic = process.env.MIC || (/^Default Source: (.+)$/m.exec(info)?.[1] ?? '')
  const sis = process.env.SALIDA || `${/^Default Sink: (.+)$/m.exec(info)?.[1] ?? ''}.monitor`
  const fuentes = pactl('list', 'short', 'sources')
  const nombres = fuentes.split('\n').map((l) => l.split('\t')[1])
  const mal = !nombres.includes(mic) ? `no encuentro el micrófono «${mic}»` : mic.endsWith('.monitor') ? `el micrófono por defecto es en realidad una salida («${mic}»)` : !nombres.includes(sis) ? `no encuentro la salida «${sis}»` : ''
  if (mal) { console.error(`No arranco: ${mal}. Elegí con MIC=… o SALIDA=… entre:\n${fuentes}`); process.exit(2) }
  const isync = /-isync/.test(spawnSync('ffmpeg', ['-hide_banner', '-h', 'long'], { encoding: 'utf8', maxBuffer: 1 << 26 }).stdout ?? '')
  return { mic, sis, fuentes, isync }
}

async function principal() {
  const { mic, sis, fuentes, isync } = elegirFuentes()

  const sincro = process.argv.includes('--sincro')
  const pedido = Number(process.argv.find((a) => a.startsWith('--segundos='))?.split('=')[1])
  const segundos = sincro ? 10 : pedido > 0 ? pedido : 120

  const d = new Date(), dos = (n: number) => String(n).padStart(2, '0')
  const carpeta = path.resolve('data', 'pruebas-pistas', `${d.getFullYear()}-${dos(d.getMonth() + 1)}-${dos(d.getDate())}-${dos(d.getHours())}${dos(d.getMinutes())}${dos(d.getSeconds())}${sincro ? '-sincro' : ''}`)
  fs.mkdirSync(carpeta, { recursive: true })
  console.log(`Micrófono: ${mic}\nSistema:   ${sis}`)
  if (!sincro) console.log('Con auriculares, y con la llamada ya abierta. Hablá vos, dejá que conteste, y así.')

  const pitidos = sincro ? setTimeout(() => {
    const p = spawn('ffmpeg', ['-loglevel', 'error', '-re', '-f', 'lavfi', '-i', "aevalsrc='0.4*sin(2*PI*1000*t)*(lt(mod(t,1.3),0.08)+lt(mod(t,1.9),0.08))/2':s=48000:d=7", '-f', 'pulse', '-device', sis.replace(/\.monitor$/, ''), 'pitidos'], { stdio: 'ignore' })
    p.on('error', () => { /* el veredicto dirá que no hubo sonido */ })
  }, 1500) : null
  const error = await grabar(argumentos(['-f', 'pulse', '-i', mic], ['-f', 'pulse', '-i', sis], carpeta, segundos, isync), segundos)
  if (pitidos) clearTimeout(pitidos)

  const a = leer(path.join(carpeta, 'microfono.wav')), b = leer(path.join(carpeta, 'sistema.wav'))
  const lineas = [`Micrófono: ${mic}`, `Sistema: ${sis}`]
  let ok: boolean
  if (sincro) {
    const p = parecido(a, b, -1, 1, SR / 200)
    ok = p.r >= FUGA && Math.abs(p.desfase) <= 0.15
    lineas.push(p.r < FUGA ? 'SINCRONÍA: no se pudo medir. El micrófono no oyó los pitidos: sacá los auriculares y subí el volumen.'
      : `SINCRONÍA: ${ok ? 'BIEN' : 'MAL'}. El micrófono va ${Math.round(p.desfase * 1000)} ms respecto del sistema (hasta 150 es aceptable; incluye lo que tarda el parlante).`)
  } else {
    const r = juzgar(a, b)
    ok = r.ok
    const fila = (n: string, m: Medida) => `${n}: ${m.segundos.toFixed(1)} s grabados, ${m.voz.toFixed(1)} s con habla, pico ${m.pico.toFixed(0)} dB`
    lineas.push(fila('Pista del micrófono', r.mic), fila('Pista del sistema', r.sis), `Parecido entre pistas: ${r.fuga.toFixed(2)} (desde ${FUGA}, se mezclan)`,
      ok ? 'VEREDICTO: FUNCIONA. Hay habla en las dos pistas y no se mezclan. Falta tu oído: escuchalas.' : 'VEREDICTO: NO FUNCIONA', ...r.problemas.map((x) => `- ${x}`))
  }
  if (!isync) lineas.push('Aviso: este ffmpeg es viejo y no tiene -isync; las pistas pueden arrancar corridas. Medilo con --sincro.')
  if (error) lineas.push('', 'ffmpeg dijo:', error.slice(0, 1500))
  if (!ok) lineas.push('', 'Fuentes de audio:', fuentes, '', 'Salidas:', pactl('list', 'short', 'sinks'))
  fs.writeFileSync(path.join(carpeta, 'informe.txt'), lineas.join('\n') + '\n')
  console.log(`\n${lineas.join('\n')}\n\nQuedó en ${carpeta}`)
  process.exit(ok ? 0 : 1)
}

if (import.meta.main) await principal()
