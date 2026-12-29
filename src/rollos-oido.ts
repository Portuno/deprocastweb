/**
 * El oído de los rollos (rollos.ts): lo que se saca del sonido sin ningún modelo, en el propio servidor.
 * - dónde hay habla, para mandarle a Whisper solo eso (en el silencio inventa frases);
 * - qué más se oye: golpes, ruido parejo, sonido sin palabras, silencios largos. Son heurísticas: se dicen «probable»;
 * - qué frases suenan a la misma voz (las huellas de conciencia/huella.ts);
 * - cómo se dijo cada frase: volumen y tono, para estimar el ánimo con algo más que las palabras.
 */
import { distancia, promediar } from './conciencia/huella.ts'
import { crearRasgos } from './conciencia/rasgos.ts'

export const SR = 16000
const CUADRO = SR / 10
export type Tramo = { desde: number; hasta: number }
export type Cuadro = { db: number; voz: number }

/** Volumen y probabilidad de voz cada 100 ms. */
export function cuadros(m: Float32Array): Cuadro[] {
  const r = crearRasgos(SR), out: Cuadro[] = []
  for (let i = 0; i + CUADRO <= m.length; i += CUADRO) { const x = r.cuadro(m.subarray(i, i + CUADRO)); out.push({ db: x.db, voz: x.voz }) }
  return out
}
/** El piso de ruido: lo que suena cuando no pasa nada (el percentil 10; si habla todo el tiempo, nunca más de −45). */
export function piso(cs: Cuadro[]): number {
  const xs = cs.map((c) => c.db).filter((d) => d > -100).sort((a, b) => a - b) // el silencio digital no es un piso
  return xs.length ? Math.min(-45, xs[Math.floor(xs.length / 10)]) : -90
}

/** Los tramos con sonido que puede ser habla (segundos), con un margen, y juntos si los separa menos de medio segundo. */
export function tramosConHabla(cs: Cuadro[]): Tramo[] {
  const umbral = Math.max(-58, piso(cs) + 9)
  const out: Tramo[] = []
  cs.forEach((c, i) => {
    if (c.db < umbral) return
    const desde = Math.max(0, i / 10 - 0.25), hasta = Math.min(cs.length / 10, (i + 1) / 10 + 0.25), u = out.at(-1)
    if (u && desde <= u.hasta + 0.5) u.hasta = hasta
    else out.push({ desde, hasta })
  })
  return out.filter((t) => t.hasta - t.desde >= 0.7)
}

export type Sonido = { desde: number; hasta: number; que: string; detalle: string | null }
/** Lo que se oye fuera del habla. `habla`: los tramos ya transcriptos, en segundos del mismo audio. */
export function sonidosDe(cs: Cuadro[], habla: Tramo[]): Sonido[] {
  if (!cs.length) return []
  const p = piso(cs), out: Sonido[] = []
  const hablado = new Uint8Array(cs.length)
  for (const t of habla) for (let i = Math.max(0, Math.floor(t.desde * 10) - 3); i < Math.min(cs.length, Math.ceil(t.hasta * 10) + 3); i++) hablado[i] = 1
  for (let i = 0; i < cs.length;) {
    if (hablado[i] || cs[i].db < p + 12 || cs[i].db < -50) { i++; continue }
    let j = i
    while (j < cs.length && !hablado[j] && (cs[j].db >= p + 9 || (cs[j + 1]?.db ?? -160) >= p + 9)) j++
    const xs = cs.slice(i, j), pico = Math.max(...xs.map((c) => c.db)), dura = (j - i) / 10
    const media = xs.reduce((s, c) => s + c.db, 0) / xs.length
    const vaiven = Math.sqrt(xs.reduce((s, c) => s + (c.db - media) ** 2, 0) / xs.length)
    const t = { desde: i / 10, hasta: j / 10, detalle: `${Math.round(pico)} dB` }
    if (dura <= 0.4 && pico >= p + 25) out.push({ ...t, que: 'golpe' })
    else if (dura >= 4 && vaiven < 2.5) out.push({ ...t, que: 'ruido parejo' })
    else if (dura >= 2) out.push({ ...t, que: 'sonido sin palabras' })
    i = Math.max(j, i + 1)
  }
  return out
}
/** Muchos golpes seguidos (teclear, platos) son una sola cosa; y dos sonidos iguales pegados, también. */
export function juntarSonidos(xs: Sonido[]): Sonido[] {
  const out: (Sonido & { n: number })[] = []
  for (const s of [...xs].sort((a, b) => a.desde - b.desde)) {
    const u = out.findLast((o) => o.que === s.que)
    if (u && s.desde - u.hasta <= (s.que === 'golpe' ? 4 : 2)) { u.hasta = Math.max(u.hasta, s.hasta); u.n++ } else out.push({ ...s, n: 1 })
  }
  return out.map(({ n, ...s }) => (s.que === 'golpe' && n > 2 ? { ...s, que: 'golpes', detalle: `${n}` } : s))
}

/** Lo que Whisper anota entre corchetes o con ♪ no es algo dicho: es un sonido. */
export function sonidoEnTexto(texto: string): string | null {
  const m = /^\s*[[(*♪]+\s*([^\])*♪]*?)\s*[\])*♪]+\.?\s*$/.exec(texto)
  if (!m) return /^[\s♪]+$/.test(texto) && texto.trim() ? 'música' : null
  return m[1].toLowerCase() || 'música'
}

// ─── las voces ──────────────────────────────────────────────────────────

export type Voceada = { huella: number[]; dura: number }
/**
 * Agrupa frases por cómo suenan: cada una va con el grupo más cercano si está a menos de `umbral` (la distancia entre
 * dos frases de una misma persona ronda 1), y al final se juntan los grupos que quedaron cerca. Devuelve a qué grupo va
 * cada una, ordenados por cuánto hablan, y la huella de cada grupo.
 */
export function agruparVoces(xs: (Voceada | null)[], umbral = 1.6): { grupo: (number | null)[]; huellas: number[][] } {
  type G = { huella: number[]; n: number; dura: number; quienes: number[] }
  let gs: G[] = []
  // Primero las frases largas: su huella es la más firme y arma el grupo.
  const orden = xs.map((x, i) => ({ x, i })).filter((o): o is { x: Voceada; i: number } => !!o.x).sort((a, b) => b.x.dura - a.x.dura)
  for (const { x, i } of orden) {
    let mejor: G | null = null, d = Infinity
    for (const g of gs) { const y = distancia(x.huella, g.huella); if (y < d) { d = y; mejor = g } }
    if (mejor && d <= umbral) { mejor.huella = promediar(mejor.huella, mejor.n, x.huella); mejor.n++; mejor.dura += x.dura; mejor.quienes.push(i) } else gs.push({ huella: x.huella, n: 1, dura: x.dura, quienes: [i] })
  }
  for (let junto = true; junto;) {
    junto = false
    for (let a = 0; a < gs.length && !junto; a++) for (let b = a + 1; b < gs.length && !junto; b++) {
      if (distancia(gs[a].huella, gs[b].huella) > umbral) continue
      const A = gs[a], B = gs[b], n = A.n + B.n
      gs[a] = { huella: A.huella.map((v, k) => (v * A.n + B.huella[k] * B.n) / n), n, dura: A.dura + B.dura, quienes: [...A.quienes, ...B.quienes] }
      gs.splice(b, 1); junto = true
    }
  }
  // Un grupo de una frase suelta y corta no es una persona más: queda sin saber.
  gs = gs.filter((g) => g.dura >= 3 || g.n >= 3 || gs.length === 1).sort((a, b) => b.dura - a.dura)
  const grupo: (number | null)[] = xs.map(() => null)
  gs.forEach((g, k) => { for (const i of g.quienes) grupo[i] = k })
  return { grupo, huellas: gs.map((g) => g.huella) }
}

const mediana = (xs: number[]) => { const o = xs.filter(Number.isFinite).sort((a, b) => a - b); return o.length ? o[Math.floor(o.length / 2)] : NaN }
export type Modo = { db: number; tono: number; ritmo: number }
/** Cómo sonó un momento contra lo habitual de esa voz: «más fuerte, más agudo, más rápido». Vacío si fue como siempre. */
export function comoSono(x: Modo, suyos: Modo[]): string {
  if (suyos.length < 4) return ''
  const d = x.db - mediana(suyos.map((s) => s.db)), t = x.tono - mediana(suyos.map((s) => s.tono)), r = x.ritmo / mediana(suyos.map((s) => s.ritmo))
  return [d >= 5 ? 'más fuerte' : d <= -5 ? 'más bajo' : '', t >= 2.5 ? 'más agudo' : t <= -2.5 ? 'más grave' : '', r >= 1.4 ? 'más rápido' : r <= 0.65 ? 'más lento' : ''].filter(Boolean).join(', ')
}
/** El volumen (dBFS) de un pedazo de muestras. */
export function nivel(m: Float32Array): number {
  let s = 0
  for (let i = 0; i < m.length; i++) s += m[i] * m[i]
  return s ? 10 * Math.log10(s / m.length) : -160
}
