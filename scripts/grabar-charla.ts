/**
 * Grabar una charla de voz con una IA, en Linux: el micrófono y lo que suena en la compu, en dos pistas (FLAC, sin
 * pérdida). Arranca y se corta a mano, con el aviso a la vista. Al cortar, sube las dos a Deprocast, que las guarda tal
 * cual y las transcribe por separado (src/charlas-ia.ts).
 *
 * La primera vez: npm run grabar-charla -- --servidor=https://… --vincular=123456   (el código, en Perfil → Vincular un teléfono)
 * Después:        npm run grabar-charla
 *                 npm run grabar-charla -- --subir    → solo sube lo que quedó pendiente
 *
 * Las grabaciones quedan también acá, en ~/.local/share/deprocast/charlas. Micrófono y salida: MIC=… y SALIDA=…
 */
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import readline from 'node:readline/promises'
import { spawn } from 'node:child_process'
import { argumentos, elegirFuentes, grabar, juzgar, leer } from './probar-pistas.ts'

/** Lo más largo de una charla: dos pistas de hora y media entran en lo que Deprocast recibe. */
const MAX_SEGUNDOS = 90 * 60
type Ficha = { clave: string; inicio: number; fin: number; ia: string; para: string; espero: string; subida?: number }
type Config = { servidor: string; token: string }

const PISTAS = ['microfono', 'sistema'] as const
export const dirCharlas = () => path.join(process.env.XDG_DATA_HOME || path.join(os.homedir(), '.local', 'share'), 'deprocast', 'charlas')
const archivoConfig = () => path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'), 'deprocast', 'grabador.json')

async function pedir(c: { servidor: string; token?: string }, ruta: string, cuerpo: unknown | Blob): Promise<any> {
  const crudo = cuerpo instanceof Blob
  const r = await fetch(`${c.servidor}/api/dispositivo/${ruta}`, {
    method: 'POST', body: crudo ? cuerpo : JSON.stringify(cuerpo), signal: AbortSignal.timeout(20 * 60_000),
    headers: { 'content-type': crudo ? 'application/octet-stream' : 'application/json', ...(c.token ? { authorization: `Bearer ${c.token}` } : {}) },
  })
  const j = await r.json().catch(() => ({}))
  if (!r.ok) throw new Error(j.error ?? `el servidor contestó ${r.status}`)
  return j
}

async function vincular(servidor: string, codigo: string): Promise<Config> {
  const u = new URL(servidor)
  // El token y el audio viajan por ahí: sin cifrar, solo a esta misma compu.
  if (u.protocol !== 'https:' && !['localhost', '127.0.0.1'].includes(u.hostname)) throw new Error('La dirección tiene que empezar con https://')
  const c = { servidor: servidor.replace(/\/+$/, '') }
  const r = await pedir(c, 'vincular', { codigo, nombre: `Grabador · ${os.hostname()}`, plataforma: 'otro', tipo: 'compu' })
  const config = { ...c, token: r.token as string }
  fs.mkdirSync(path.dirname(archivoConfig()), { recursive: true })
  fs.writeFileSync(archivoConfig(), JSON.stringify(config), { mode: 0o600 })
  return config
}

const shaDe = async (archivo: string) => { const h = crypto.createHash('sha256'); for await (const x of fs.createReadStream(archivo)) h.update(x); return h.digest('hex') }

/** Sube una charla. Se puede cortar y repetir: la clave y el sha dicen qué ya está. El original de acá no se toca. */
export async function subir(c: Config, carpeta: string): Promise<number> {
  const ficha: Ficha = JSON.parse(fs.readFileSync(path.join(carpeta, 'charla.json'), 'utf8'))
  const { id } = await pedir(c, 'charla-ia', ficha)
  for (const p of PISTAS) {
    const archivo = path.join(carpeta, `${p}.flac`)
    await pedir(c, `charla-ia/pista?${new URLSearchParams({ id: String(id), cual: p, sha: await shaDe(archivo) })}`, await fs.openAsBlob(archivo))
  }
  fs.writeFileSync(path.join(carpeta, 'charla.json'), JSON.stringify({ ...ficha, subida: Date.now() }, null, 2))
  return id
}

export const pendientes = () => (fs.existsSync(dirCharlas()) ? fs.readdirSync(dirCharlas()) : []).map((n) => path.join(dirCharlas(), n))
  .filter((d) => { try { return !JSON.parse(fs.readFileSync(path.join(d, 'charla.json'), 'utf8')).subida } catch { return false } })

/** El aviso del escritorio: a la vista aunque la terminal quede tapada. */
function notificar(titulo: string, texto: string, fijo = false) {
  spawn('notify-send', ['-a', 'Deprocast', '-u', fijo ? 'critical' : 'normal', ...(fijo ? ['-t', '0'] : []), titulo, texto], { stdio: 'ignore' }).on('error', () => { /* sin notify-send queda el de la terminal */ })
}

async function principal() {
  const opcion = (n: string) => process.argv.find((a) => a.startsWith(`--${n}=`))?.slice(n.length + 3)
  let config: Config | null = fs.existsSync(archivoConfig()) ? JSON.parse(fs.readFileSync(archivoConfig(), 'utf8')) : null
  if (opcion('vincular')) {
    const servidor = opcion('servidor') ?? config?.servidor
    if (!servidor) throw new Error('Falta la dirección de tu Deprocast: --servidor=https://…')
    config = await vincular(servidor, opcion('vincular')!)
    console.log('Vinculado.')
  }
  if (!config) throw new Error('Primero vinculá esta compu: npm run grabar-charla -- --servidor=https://… --vincular=CÓDIGO (sale de Perfil → Vincular un teléfono)')

  const subirPendientes = async () => {
    for (const d of pendientes()) {
      process.stdout.write(`Subiendo ${path.basename(d)}… `)
      try { await subir(config, d); console.log('listo.') } catch (e) { console.log(`no salió (${e instanceof Error ? e.message : e}). Queda guardada: npm run grabar-charla -- --subir`) }
    }
  }
  if (process.argv.includes('--subir') || opcion('vincular')) return subirPendientes()

  const { mic, sis, isync } = elegirFuentes()
  console.log(`Micrófono: ${mic}\nSistema:   ${sis}\nCon auriculares. Si puede entrar la voz de otra persona o algo de un cliente, no grabes.\n`)
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout })
  const ia = (await rl.question('¿Qué IA es? (si hay más de una, separalas con coma) ')).trim()
  const para = (await rl.question('¿Para qué está? ')).trim()
  const espero = (await rl.question('¿Qué esperás de ella? ')).trim()
  await rl.question('Enter para grabar. ')
  rl.close()

  const inicio = Date.now(), d = new Date(inicio), dos = (n: number) => String(n).padStart(2, '0')
  const carpeta = path.join(dirCharlas(), `${d.getFullYear()}-${dos(d.getMonth() + 1)}-${dos(d.getDate())}-${dos(d.getHours())}${dos(d.getMinutes())}${dos(d.getSeconds())}`)
  fs.mkdirSync(carpeta, { recursive: true, mode: 0o700 })
  notificar('● Grabando la charla', 'Micrófono y sonido de la compu. Se corta con Enter en la terminal.', true)
  // Una voz: un canal a 48 kHz. FLAC no pierde nada de lo capturado.
  const entrada = (n: string) => ['-f', 'pulse', '-sample_rate', '48000', '-channels', '1', '-i', n]
  const error = await grabar(argumentos(entrada(mic), entrada(sis), carpeta, MAX_SEGUNDOS, isync, 'flac'), MAX_SEGUNDOS)
  const fin = Date.now()
  notificar('■ Ya no graba', `Duró ${Math.round((fin - inicio) / 60_000)} min.`)
  if (fin - inicio >= MAX_SEGUNDOS * 1000) console.log('Llegó al máximo de hora y media y se cortó sola.')
  if (error) console.log(`ffmpeg dijo: ${error.slice(0, 500)}`)

  const faltan = PISTAS.filter((p) => !fs.existsSync(path.join(carpeta, `${p}.flac`)))
  if (faltan.length) throw new Error(`No quedó la pista de ${faltan.join(' ni la de ')}. No subo nada; mirá qué pasa con npm run probar-pistas`)
  const ficha: Ficha = { clave: crypto.randomUUID(), inicio, fin, ia, para, espero }
  fs.writeFileSync(path.join(carpeta, 'charla.json'), JSON.stringify(ficha, null, 2))

  // Los primeros diez minutos alcanzan para saber si una pista quedó muda.
  const r = juzgar(leer(path.join(carpeta, 'microfono.flac'), 600), leer(path.join(carpeta, 'sistema.flac'), 600))
  if (r.problemas.length) {
    console.log(`Ojo:\n${r.problemas.map((x) => `- ${x}`).join('\n')}`)
    const rl2 = readline.createInterface({ input: process.stdin, output: process.stdout })
    const si = /^s/i.test((await rl2.question('¿Subirla igual? (s/N) ')).trim())
    rl2.close()
    if (!si) {
      fs.renameSync(path.join(carpeta, 'charla.json'), path.join(carpeta, 'charla-sin-subir.json'))
      return console.log(`No la subí. Quedó en ${carpeta}`)
    }
  }
  await subirPendientes()
  console.log(`El original quedó en ${carpeta}\nLa ves en Hoy → Charlas con IAs.`)
}

if (import.meta.main) principal().catch((e) => { console.error(e instanceof Error ? e.message : e); process.exitCode = 1 })
