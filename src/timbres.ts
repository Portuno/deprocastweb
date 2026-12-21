/**
 * Los timbres de las voces (Fragua #477): lo que se le hace al audio de una voz para que suene a máquina, sin cambiar lo
 * que dice ni el idioma. Un timbre va encima de cualquier voz (kokoro en la nube, Gemini en la llamada) y suena igual en
 * todos lados: este archivo no importa nada, así que la nube lo usa tal cual y el teléfono lo copia
 * (npm run traer-conciencia en depromobile).
 *
 * Cada timbre es una cadena de efectos sobre PCM de 16 bits, mono, que se aplica en streaming (pedazo a pedazo, con
 * estado: la llamada lo usa a medida que llega la voz):
 * - robot: la robotización clásica de vocoder: cada cuadro conserva su espectro pero con la fase en cero, así la voz
 *   queda en una sola nota (zumbido parejo a sr·4/N Hz) y se entiende igual. «grave» usa cuadros más largos (nota más
 *   baja). Mezcla 0 a 1 con la voz limpia;
 * - anillo: modulación en anillo (la voz multiplicada por un seno): metálica y amenazante con pocos Hz;
 * - metal: un peine (eco cortísimo realimentado) que suena a lata, a casco, a pasillo de nave;
 * - crush: menos bits y menos muestras: la voz digital, rota;
 * - radio: pasa banda, como por un intercomunicador.
 * La intensidad (0 a 1) escala todas las mezclas: 0 es la voz limpia.
 */

export type Efecto = {
  robot?: { mezcla: number; grave?: boolean }
  anillo?: { hz: number; mezcla: number }
  metal?: { ms: number; realimenta: number; mezcla: number }
  crush?: { bits: number; cada: number }
  radio?: { bajo: number; alto: number }
  ganancia?: number
}
export type Timbre = { id: string; nombre: string; para: string; actitud: string; efecto: Efecto }

export const TIMBRES: Timbre[] = [
  { id: 'natural', nombre: 'Natural', para: 'La voz tal cual', actitud: '', efecto: {} },
  {
    id: 'androide', nombre: 'Androide', para: 'Casi humana, con algo de máquina',
    actitud: 'Sos una inteligencia artificial y se nota un poco: cadencia pareja, precisa, sin muletillas.',
    efecto: { robot: { mezcla: 0.55 }, metal: { ms: 3, realimenta: 0.35, mezcla: 0.3 } },
  },
  {
    id: 'automata', nombre: 'Autómata', para: 'Una sola nota, de lata',
    actitud: 'Hablás como una máquina: monótono, sin emoción, frases cortas y exactas, como quien lee un informe.',
    efecto: { robot: { mezcla: 1, grave: true }, metal: { ms: 5, realimenta: 0.5, mezcla: 0.35 }, ganancia: 1.2 },
  },
  {
    id: 'centinela', nombre: 'Centinela', para: 'Metálica y amenazante',
    actitud: 'Sos un centinela mecánico: firme, cortante, cada palabra pesada. Nunca dulce.',
    efecto: { anillo: { hz: 32, mezcla: 0.85 }, metal: { ms: 2, realimenta: 0.4, mezcla: 0.3 }, crush: { bits: 10, cada: 1 }, ganancia: 1.3 },
  },
  {
    id: 'nave', nombre: 'Computadora de a bordo', para: 'Calma de cabina',
    actitud: 'Sos la computadora de a bordo de una nave: calma total, voz serena y ordenada, informás con precisión.',
    efecto: { robot: { mezcla: 0.3 }, metal: { ms: 7, realimenta: 0.25, mezcla: 0.25 }, radio: { bajo: 250, alto: 5000 } },
  },
  {
    id: 'transmision', nombre: 'Transmisión', para: 'Desde lejos, por radio',
    actitud: 'Hablás por una transmisión de radio desde lejos: claro, al grano, frases que se entienden a la primera.',
    efecto: { radio: { bajo: 500, alto: 3000 }, crush: { bits: 7, cada: 3 }, ganancia: 1.4 },
  },
  {
    id: 'enjambre', nombre: 'Enjambre', para: 'Muchas máquinas a la vez',
    actitud: 'Sos una mente colectiva de máquinas: hablás en primera persona del plural, parejo y sin dudar.',
    efecto: { robot: { mezcla: 0.75 }, anillo: { hz: 90, mezcla: 0.4 }, metal: { ms: 1.3, realimenta: 0.6, mezcla: 0.4 }, ganancia: 1.3 },
  },
]
export const timbreDe = (id: unknown): Timbre => TIMBRES.find((t) => t.id === String(id ?? '').toLowerCase()) ?? TIMBRES[0]
export const timbreValido = (id: unknown) => TIMBRES.some((t) => t.id === String(id ?? '').toLowerCase())

// ─── la FFT (radix 2, en el lugar) ───

function fft(re: Float64Array, im: Float64Array, inversa: boolean) {
  const n = re.length
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1
    for (; j & bit; bit >>= 1) j ^= bit
    j ^= bit
    if (i < j) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t }
  }
  for (let largo = 2; largo <= n; largo <<= 1) {
    const ang = ((inversa ? 2 : -2) * Math.PI) / largo
    const wr = Math.cos(ang), wi = Math.sin(ang)
    for (let i = 0; i < n; i += largo) {
      let cr = 1, ci = 0
      for (let k = 0; k < largo / 2; k++) {
        const a = i + k, b = a + largo / 2
        const tr = re[b] * cr - im[b] * ci, ti = re[b] * ci + im[b] * cr
        re[b] = re[a] - tr; im[b] = im[a] - ti
        re[a] += tr; im[a] += ti
        const nr = cr * wr - ci * wi
        ci = cr * wi + ci * wr
        cr = nr
      }
    }
  }
  if (inversa) for (let i = 0; i < n; i++) { re[i] /= n; im[i] /= n }
}

/** La robotización en streaming: cuadros de N con salto N/4 (ventana de Hann), fase en cero. Atrasa N − N/4 muestras. */
function crearRobot(sr: number, grave: boolean) {
  const objetivo = grave ? 0.043 : 0.021 // segundos por cuadro: ~94 Hz o ~187 Hz de zumbido a 24 kHz
  let n = 256
  while (n < sr * objetivo) n <<= 1
  const salto = n / 4
  const ventana = new Float64Array(n)
  for (let i = 0; i < n; i++) ventana[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / n)
  const norma = 1.5 // suma de Hann² con 75 % de solape
  const entrada = new Float64Array(n)
  const acumulado = new Float64Array(n)
  const re = new Float64Array(n), im = new Float64Array(n)
  const nuevo = new Float64Array(salto)
  let llenos = 0
  // Entre un cuadro y el siguiente entran «salto» muestras y salen «salto»: alcanza con un buffer y dónde va.
  const listos = new Float64Array(salto)
  let leidos = salto
  return {
    atraso: n - salto,
    muestra(x: number): number | null {
      nuevo[llenos++] = x
      if (llenos === salto) {
        llenos = 0
        entrada.copyWithin(0, salto)
        entrada.set(nuevo, n - salto)
        for (let i = 0; i < n; i++) { re[i] = entrada[i] * ventana[i]; im[i] = 0 }
        fft(re, im, false)
        for (let i = 0; i < n; i++) { re[i] = Math.sqrt(re[i] * re[i] + im[i] * im[i]); im[i] = 0 }
        fft(re, im, true)
        for (let i = 0; i < n; i++) acumulado[i] += (re[i] * ventana[i]) / norma
        listos.set(acumulado.subarray(0, salto))
        leidos = 0
        acumulado.copyWithin(0, salto)
        acumulado.fill(0, n - salto)
      }
      return leidos < salto ? listos[leidos++] : null
    },
    vaciar() { entrada.fill(0); acumulado.fill(0); llenos = 0; leidos = salto },
  }
}

/** Un biquad (RBJ): pasa altos o pasa bajos de segundo orden. */
function crearBiquad(sr: number, hz: number, tipo: 'altos' | 'bajos') {
  const w = (2 * Math.PI * Math.min(hz, sr * 0.45)) / sr
  const alfa = Math.sin(w) / (2 * Math.SQRT1_2), c = Math.cos(w)
  const b0 = tipo === 'bajos' ? (1 - c) / 2 : (1 + c) / 2
  const b1 = tipo === 'bajos' ? 1 - c : -(1 + c)
  const a0 = 1 + alfa, a1 = -2 * c, a2 = 1 - alfa
  let x1 = 0, x2 = 0, y1 = 0, y2 = 0
  return {
    muestra(x: number) {
      const y = (b0 * x + b1 * x1 + b0 * x2 - a1 * y1 - a2 * y2) / a0
      x2 = x1; x1 = x; y2 = y1; y1 = y
      return y
    },
    vaciar() { x1 = x2 = y1 = y2 = 0 },
  }
}

export type Procesador = {
  /** Un pedazo de PCM de 16 bits; devuelve lo que ya salió (con el robot, al principio sale menos: tiene atraso). */
  procesar(pcm: Int16Array): Int16Array
  /** Lo que quedó adentro (el atraso del robot), para cerrar un archivo. */
  terminar(): Int16Array
  /** Olvida lo que estaba sonando (cuando él interrumpe al agente). */
  vaciar(): void
  /** true si no hace nada (timbre natural o intensidad 0). */
  neutro: boolean
}

export function crearProcesador(timbre: string | Timbre, sr: number, intensidad = 1): Procesador {
  const t = typeof timbre === 'string' ? timbreDe(timbre) : timbre
  const k = Math.max(0, Math.min(1, Number.isFinite(intensidad) ? intensidad : 1))
  const e = t.efecto
  const neutro = k === 0 || Object.keys(e).length === 0
  const robot = e.robot && e.robot.mezcla > 0 ? crearRobot(sr, !!e.robot.grave) : null
  const mezclaRobot = (e.robot?.mezcla ?? 0) * k
  // La voz limpia se atrasa lo mismo que el robot, para mezclarlas en fase.
  const seco = new Float64Array(robot ? robot.atraso + 1 : 1)
  let ps = 0
  const metalN = e.metal ? Math.max(1, Math.round((e.metal.ms / 1000) * sr)) : 0
  const metal = new Float64Array(metalN || 1)
  let pm = 0
  let faseAnillo = 0
  const pasoAnillo = e.anillo ? (2 * Math.PI * e.anillo.hz) / sr : 0
  const niveles = e.crush ? 2 ** (Math.max(2, Math.min(16, e.crush.bits)) - 1) : 0
  let retenido = 0, cuenta = 0
  const altos = e.radio ? crearBiquad(sr, e.radio.bajo, 'altos') : null
  const bajos = e.radio ? crearBiquad(sr, e.radio.alto, 'bajos') : null
  const ganancia = 1 + ((e.ganancia ?? 1) - 1) * k

  function cadena(x: number): number {
    let y = x
    if (e.anillo) y = y * (1 - e.anillo.mezcla * k) + y * Math.sin(faseAnillo) * e.anillo.mezcla * k
    faseAnillo += pasoAnillo
    if (faseAnillo > 2 * Math.PI) faseAnillo -= 2 * Math.PI
    if (e.metal && metalN) {
      const atras = metal[pm]
      const z = y + atras * e.metal.realimenta
      metal[pm] = z
      pm = (pm + 1) % metalN
      y = y * (1 - e.metal.mezcla * k) + z * e.metal.mezcla * k
    }
    if (e.crush) {
      if (cuenta++ % Math.max(1, Math.round(e.crush.cada)) === 0) retenido = Math.round(y * niveles) / niveles
      y = y * (1 - k) + retenido * k
    }
    if (altos && bajos) { const z = bajos.muestra(altos.muestra(y)); y = y * (1 - k) + z * k }
    y *= ganancia
    return Math.tanh(y * 1.2) / Math.tanh(1.2) // un techo suave: sin saturar feo
  }

  function una(x: number): number | null {
    if (!robot) return cadena(x)
    seco[ps] = x
    ps = (ps + 1) % seco.length
    const r = robot.muestra(x)
    if (r == null) return null
    const limpio = seco[ps] // el de hace «atraso» muestras
    // La voz robotizada pierde nivel (la fase en cero junta la energía en pulsos): se compensa para que suene tan fuerte como la limpia.
    return cadena(limpio * (1 - mezclaRobot) + r * 3.2 * mezclaRobot)
  }

  const aPcm = (v: number) => { const r = Math.round(v * 32767); return r > 32767 ? 32767 : r < -32768 ? -32768 : r }
  return {
    neutro,
    procesar(pcm) {
      if (neutro) return pcm
      const out = new Int16Array(pcm.length)
      let j = 0
      for (let i = 0; i < pcm.length; i++) { const y = una(pcm[i] / 32768); if (y != null) out[j++] = aPcm(y) }
      return j === out.length ? out : out.slice(0, j)
    },
    terminar() {
      if (neutro || !robot) return new Int16Array(0)
      const out = new Int16Array(robot.atraso)
      let j = 0
      for (let i = 0; i < robot.atraso; i++) { const y = una(0); if (y != null) out[j++] = aPcm(y) }
      return out.slice(0, j)
    },
    vaciar() { robot?.vaciar(); seco.fill(0); metal.fill(0); altos?.vaciar(); bajos?.vaciar() },
  }
}

/** Un archivo entero de una vez (la nube: notas de voz, la prueba de una voz). */
export function aplicarTimbrePcm(pcm: Int16Array, sr: number, timbre: string, intensidad = 1): Int16Array {
  const p = crearProcesador(timbre, sr, intensidad)
  if (p.neutro) return pcm
  const a = p.procesar(pcm), b = p.terminar()
  const out = new Int16Array(a.length + b.length)
  out.set(a); out.set(b, a.length)
  return out
}

// ─── base64 (el teléfono recibe y manda la voz así; sin Buffer ni atob) ───

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
const DE_B64 = new Int16Array(128).fill(-1)
for (let i = 0; i < 64; i++) DE_B64[B64.charCodeAt(i)] = i

export function pcmDeBase64(s: string): Int16Array {
  const limpio = s.replace(/[^A-Za-z0-9+/]/g, '')
  const bytes = new Uint8Array(Math.floor((limpio.length * 3) / 4))
  let j = 0
  for (let i = 0; i < limpio.length; i += 4) {
    const a = DE_B64[limpio.charCodeAt(i)], b = DE_B64[limpio.charCodeAt(i + 1)]
    const c = i + 2 < limpio.length ? DE_B64[limpio.charCodeAt(i + 2)] : -1
    const d = i + 3 < limpio.length ? DE_B64[limpio.charCodeAt(i + 3)] : -1
    bytes[j++] = (a << 2) | (b >> 4)
    if (c >= 0) bytes[j++] = ((b & 15) << 4) | (c >> 2)
    if (d >= 0) bytes[j++] = ((c & 3) << 6) | d
  }
  const n = Math.floor(j / 2)
  const out = new Int16Array(n)
  for (let i = 0; i < n; i++) { const v = bytes[2 * i] | (bytes[2 * i + 1] << 8); out[i] = v >= 32768 ? v - 65536 : v }
  return out
}

export function pcmABase64(pcm: Int16Array): string {
  const bytes = new Uint8Array(pcm.length * 2)
  for (let i = 0; i < pcm.length; i++) { bytes[2 * i] = pcm[i] & 0xff; bytes[2 * i + 1] = (pcm[i] >> 8) & 0xff }
  let s = ''
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i], b = i + 1 < bytes.length ? bytes[i + 1] : 0, c = i + 2 < bytes.length ? bytes[i + 2] : 0
    s += B64[a >> 2] + B64[((a & 3) << 4) | (b >> 4)]
    s += i + 1 < bytes.length ? B64[((b & 15) << 2) | (c >> 6)] : '='
    s += i + 2 < bytes.length ? B64[c & 63] : '='
  }
  return s
}
