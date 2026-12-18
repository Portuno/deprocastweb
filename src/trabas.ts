/**
 * Qué código trabó el servidor (Fragua #393, #388, #377). El vigía de bloqueos nombraba los pasos «en marcha» —el
 * reproceso, el turno del chat—, que esperan a la red casi todo el tiempo y por eso aparecían en todos los bloqueos sin
 * ser los culpables. Esto muestrea la CPU (el perfilador de V8, de a 10 ms, en ventanas de un minuto) y, si en la ventana
 * hubo un bloqueo, busca el tramo ocupado sin pausa más largo y dice en qué función propia (archivo:línea) estuvo.
 * Las ventanas sin bloqueo se tiran sin mirarlas. Solo en la nube (o con MASTRO_PERFIL_TRABAS=1).
 */
import { Session } from 'node:inspector'

type Marco = { functionName: string; url: string; lineNumber: number }
type Nodo = { id: number; callFrame: Marco; children?: number[] }
export type Perfil = { nodes: Nodo[]; samples: number[]; timeDeltas: number[]; startTime?: number }
/** Un bloqueo visto por el vigía: desde y hasta, en microsegundos del reloj monótono (el mismo del perfilador de V8). */
export type Intervalo = { desde: number; hasta: number }
export type Traba = { ms: number; codigo: { donde: string; pct: number }[]; entrada: string | null }

const QUIETO = new Set(['(idle)', '(root)'])
const propio = (url: string) => /[\\/]src[\\/]/.test(url) && !/node_modules/.test(url)
/** El envoltorio de integridad por el que pasa toda consulta (Fragua #418): su tiempo es SQLite, y es de quien consultó. */
const envoltorio = (m: Marco) => /[\\/]src[\\/]integridad\.ts$/.test(m.url)
const lugar = (m: Marco) => `${m.url.replace(/^.*?[\\/]src[\\/]/, 'src/').replace(/\\/g, '/')}:${m.lineNumber + 1} ${m.functionName || '(anónima)'}`

/**
 * Los tramos ocupados sin pausa de más de minMs y, de cada uno, dónde estuvo: el marco propio más profundo de cada
 * muestra (lo que hacía nuestro código, aunque la hoja sea SQLite o el recolector) y la entrada (el propio más arriba).
 */
export function trabasDe(p: Perfil, minMs = 1000, intervalos: Intervalo[] = []): Traba[] {
  const nodos = new Map(p.nodes.map((n) => [n.id, n]))
  const padre = new Map<number, number>()
  for (const n of p.nodes) for (const h of n.children ?? []) padre.set(h, n.id)
  // Fragua #388: con el intervalo del bloqueo, se mira lo que corrió EN ese intervalo. El tramo ocupado más largo de la
  // ventana engañaba: un bucle que cede el turno cada pocos ms (el índice de pasajes al arrancar) quedaba como un solo
  // tramo de 12 s sin pausa y se llevaba la culpa de un bloqueo que hizo otro.
  if (intervalos.length && p.startTime != null) {
    const enIntervalo: { ms: number; muestras: number[] }[] = intervalos.map((iv) => ({ ms: (iv.hasta - iv.desde) / 1000, muestras: [] }))
    let t = p.startTime
    for (let i = 0; i < p.samples.length; i++) {
      t += p.timeDeltas[i] ?? 0
      const n = nodos.get(p.samples[i])
      if (!n || QUIETO.has(n.callFrame.functionName)) continue
      const k = intervalos.findIndex((iv) => t >= iv.desde && t <= iv.hasta)
      if (k >= 0) enIntervalo[k].muestras.push(p.samples[i])
    }
    const vistos = enIntervalo.filter((x) => x.muestras.length && x.ms >= minMs)
    if (vistos.length) return vistos.sort((a, b) => b.ms - a.ms).map((x) => atribuir(x, nodos, padre))
  }
  const tramos: { ms: number; muestras: number[] }[] = []
  let actual: { ms: number; muestras: number[] } | null = null
  for (let i = 0; i < p.samples.length; i++) {
    const n = nodos.get(p.samples[i])
    const ocupado = !!n && !QUIETO.has(n.callFrame.functionName)
    const dt = (p.timeDeltas[i] ?? 0) / 1000
    if (ocupado) {
      actual ??= { ms: 0, muestras: [] }
      actual.ms += dt
      actual.muestras.push(p.samples[i])
    } else if (actual) { tramos.push(actual); actual = null }
  }
  if (actual) tramos.push(actual)
  return tramos.filter((t) => t.ms >= minMs).sort((a, b) => b.ms - a.ms).map((t) => atribuir(t, nodos, padre))
}

/** Dónde estuvo un tramo: el marco propio más profundo de cada muestra, con su porcentaje, y la entrada más común. */
function atribuir(t: { ms: number; muestras: number[] }, nodos: Map<number, Nodo>, padre: Map<number, number>): Traba {
  const donde = new Map<string, number>()
  const entradas = new Map<string, number>()
  for (const id of t.muestras) {
    let hondo: string | null = null
    let arriba: string | null = null
    let ajeno: string | null = null // sin código propio: el primer JS con archivo (no los internos de Node)
    const hoja = nodos.get(id)!
    for (let x: number | undefined = id; x !== undefined; x = padre.get(x)) {
      const m = nodos.get(x)!.callFrame
      if (!propio(m.url)) { if (!ajeno && /^file:/.test(m.url)) ajeno = `${m.functionName || '(anónima)'} (${m.url.split(/[\\/]/).pop()}:${m.lineNumber + 1})`; continue }
      if (!envoltorio(m)) hondo ??= lugar(m)
      arriba = lugar(m)
    }
    const k = hondo ?? ajeno ?? (hoja.callFrame.functionName.startsWith('(') ? hoja.callFrame.functionName : `${hoja.callFrame.functionName || '(anónima)'} (interno)`)
    donde.set(k, (donde.get(k) ?? 0) + 1)
    if (arriba) entradas.set(arriba, (entradas.get(arriba) ?? 0) + 1)
  }
  const total = t.muestras.length
  return {
    ms: Math.round(t.ms),
    codigo: [...donde].sort((a, b) => b[1] - a[1]).slice(0, 4).map(([d, n]) => ({ donde: d, pct: Math.round((n / total) * 100) })),
    entrada: [...entradas].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null,
  }
}

/** Una línea para el bloqueo: «src/x.ts:12 f (80 %) · src/y.ts:3 g (15 %) ← entrada src/z.ts:9 h». */
export const textoTraba = (t: Traba) => `${t.codigo.map((c) => `${c.donde} (${c.pct} %)`).join(' · ')}${t.entrada && t.entrada !== t.codigo[0]?.donde ? ` ← desde ${t.entrada}` : ''}`

let sesion: Session | null = null
let hubo = false
let intervalos: Intervalo[] = []

/** Ahora, en microsegundos del reloj monótono (el mismo que usan las muestras del perfilador). */
export const ahoraUs = () => Number(process.hrtime.bigint() / 1000n)

/** El vigía avisa que hubo un bloqueo (y, si lo sabe, entre cuándo y cuándo): la ventana de ahora se mira al cerrarse. */
export function huboBloqueo(desdeUs?: number, hastaUs?: number) {
  hubo = true
  if (desdeUs != null && hastaUs != null && hastaUs > desdeUs) intervalos.push({ desde: desdeUs, hasta: hastaUs })
}

const post = <T>(s: Session, metodo: string, params?: object) => new Promise<T>((ok, mal) => s.post(metodo, params ?? {}, (e, r) => (e ? mal(e) : ok(r as T))))

/**
 * Prende el muestreo. alVer: qué hacer con las trabas de una ventana que tuvo bloqueos (anotarlas). Devuelve cómo apagarlo.
 */
export async function muestrear(alVer: (trabas: Traba[]) => void, o: { ventanaMs?: number; intervaloUs?: number; minMs?: number } = {}): Promise<() => void> {
  if (sesion) return () => {}
  const s = new Session()
  s.connect()
  sesion = s
  await post(s, 'Profiler.enable')
  await post(s, 'Profiler.setSamplingInterval', { interval: o.intervaloUs ?? 10_000 })
  await post(s, 'Profiler.start')
  let parado = false
  const t = setInterval(() => {
    void (async () => {
      const { profile } = await post<{ profile: Perfil }>(s, 'Profiler.stop')
      const mirar = hubo
      const vistos = intervalos
      hubo = false
      intervalos = []
      if (!parado) await post(s, 'Profiler.start')
      if (!mirar) return
      const trabas = trabasDe(profile, o.minMs ?? 1000, vistos)
      if (trabas.length) alVer(trabas)
    })().catch(() => { /* medir no rompe nada */ })
  }, o.ventanaMs ?? 60_000)
  t.unref()
  return () => {
    parado = true
    clearInterval(t)
    void post(s, 'Profiler.stop').catch(() => {}).finally(() => { s.disconnect(); sesion = null })
  }
}
