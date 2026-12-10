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
export type Perfil = { nodes: Nodo[]; samples: number[]; timeDeltas: number[] }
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
export function trabasDe(p: Perfil, minMs = 1000): Traba[] {
  const nodos = new Map(p.nodes.map((n) => [n.id, n]))
  const padre = new Map<number, number>()
  for (const n of p.nodes) for (const h of n.children ?? []) padre.set(h, n.id)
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
  return tramos.filter((t) => t.ms >= minMs).sort((a, b) => b.ms - a.ms).map((t) => {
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
  })
}

/** Una línea para el bloqueo: «src/x.ts:12 f (80 %) · src/y.ts:3 g (15 %) ← entrada src/z.ts:9 h». */
export const textoTraba = (t: Traba) => `${t.codigo.map((c) => `${c.donde} (${c.pct} %)`).join(' · ')}${t.entrada && t.entrada !== t.codigo[0]?.donde ? ` ← desde ${t.entrada}` : ''}`

let sesion: Session | null = null
let hubo = false

/** El vigía avisa que hubo un bloqueo: la ventana de ahora se mira al cerrarse. */
export function huboBloqueo() { hubo = true }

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
      hubo = false
      if (!parado) await post(s, 'Profiler.start')
      if (!mirar) return
      const trabas = trabasDe(profile, o.minMs ?? 1000)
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
