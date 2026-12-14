/**
 * El registro de los turnos del chat como métrica (Fragua #238): no el error suelto, la tendencia. Cada turno con su
 * tipo, cuánto tardó, las herramientas que usó y cómo salió —acierto (👍), desvío (👎), error (se cortó o falló) o sin
 * marcar—, con su causa. Por día: turnos, tasa de acierto, errores y tiempo medio; por tipo de turno, el tiempo; y las
 * causas que más se repiten (cada una puede ir a La Fragua desde Errores).
 *
 * Marcar desde el chat: escribir «error» (o «error: no era eso») marca la respuesta anterior como desvío, con su causa.
 */
import { fechaLocal, json, type Db } from './db.ts'

export type Resultado = 'acierto' | 'desvio' | 'error' | null
type Fila = { id: number; conversacion_id: number; tipo: string; total_ms: number; vueltas: number; en: number; desde_id: number | null; hasta_id: number | null; tokens: number | null; contexto: number | null; etapas: string | null; pasos: string | null }

/** Los turnos de los últimos días, cada uno con lo que pasó en su ventana de tiempo. */
export function turnos(db: Db, dias = 14, ahora = Date.now(), limite = 400) {
  const filas = db.prepare(`SELECT id, conversacion_id, tipo, total_ms, vueltas, en, desde_id, hasta_id, tokens, contexto, etapas, pasos FROM chat_tiempos WHERE en >= ? ORDER BY en DESC, id DESC LIMIT ?`).all(ahora - dias * 86_400_000, limite) as Fila[]
  // Por los ids que abarca el turno; los turnos viejos (sin ids), por su ventana de tiempo.
  const porIds = db.prepare(`SELECT id, rol, herramienta, texto FROM mensajes WHERE conversacion_id = ? AND id > ? AND id <= ? ORDER BY id`)
  const enVentana = db.prepare(`SELECT id, rol, herramienta, texto FROM mensajes WHERE conversacion_id = ? AND en >= ? AND en <= ? ORDER BY id`)
  const fb = db.prepare(`SELECT valor, nota FROM devoluciones WHERE superficie = 'chat' AND ref = ?`)
  return filas.map((f) => {
    const ms = (f.hasta_id != null ? porIds.all(f.conversacion_id, f.desde_id ?? 0, f.hasta_id) : enVentana.all(f.conversacion_id, f.en, f.en + f.total_ms + 2000)) as { id: number; rol: string; herramienta: string | null; texto: string | null }[]
    const herramientas = [...new Set(ms.filter((m) => m.rol === 'herramienta' && m.herramienta).map((m) => m.herramienta!))]
    const error = ms.find((m) => m.rol === 'error')
    const ultima = ms.filter((m) => m.rol === 'asistente' && m.texto?.trim()).at(-1)
    const v = ultima ? (fb.get(String(ultima.id)) as { valor: number; nota: string | null } | undefined) : undefined
    const resultado: Resultado = error ? 'error' : v ? (v.valor > 0 ? 'acierto' : 'desvio') : null
    return {
      en: f.en, fecha: fechaLocal(f.en), tipo: f.tipo, ms: f.total_ms, vueltas: f.vueltas, herramientas, resultado, tokens: f.tokens ?? null, contexto: f.contexto ?? null,
      causa: error ? (error.texto ?? '').slice(0, 200) : v?.nota ?? null, respuesta: ultima ? (ultima.texto ?? '').slice(0, 160) : null,
      ...desglose(f),
    }
  })
}

const mediana = (xs: number[]) => { if (!xs.length) return null; const s = [...xs].sort((a, b) => a - b); return s[Math.floor(s.length / 2)] }

/** Los pasos de preparar un turno que se miran (las etapas que guarda el chat). */
const PREPARAR: string[] = ['historial', 'archivo', 'arch_vector', 'arch_busqueda', 'arch_quantomos', 'prompt']
/** Un turno lento: pasa de esto (se cuenta por día y se marca en la lista). */
export const LENTO_MS = 30_000
const percentil = (xs: number[], p: number) => { if (!xs.length) return null; const s = [...xs].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.floor(p * s.length))] }
const suma = (xs: number[]) => xs.reduce((a, b) => a + b, 0)

/**
 * En qué se fue el tiempo de un turno (desde el 10/12/2026, cuando se guardan los pasos y las llamadas; los anteriores
 * traen solo las etapas): cuánto esperó antes de que el modelo arrancara (historial, archivo, prompt), cuánto trabajó el
 * modelo, cuánto las herramientas, y lo que más tardó. Solo números y nombres de herramientas.
 */
export function desglose(f: { total_ms: number; etapas: string | null; pasos: string | null }) {
  const etapas = json<Record<string, number>>(f.etapas, {})
  const { pasos = [], llamadas = [] } = json<{ pasos?: { que: string; ms: number }[]; llamadas?: { modelo: string; agente?: string | null; ms: number | null; tokens: number | null; status?: number | null }[] }>(f.pasos, {})
  // Las del chat (las de antes del 11/12 no dicen agente: eran solo del chat). Las de una herramienta (armar la run) ya
  // cuentan en el tiempo de esa herramienta.
  const conMs = llamadas.filter((l) => l.ms != null && (!l.agente || l.agente === 'mastropiero' || l.agente === 'copiloto'))
  const modelo = conMs.length ? suma(conMs.map((l) => l.ms!)) : null
  const herramientas = pasos.length ? suma(pasos.filter((p) => p.que !== 'modelo').map((p) => p.ms)) : null
  // Antes del modelo: hasta la primera respuesta, menos lo que tardó esa primera llamada.
  const antes = etapas.primera != null && conMs[0] ? Math.max(0, etapas.primera - conMs[0].ms!) : null
  const candidatos: [string, number][] = [
    ...(antes != null ? [['preparar', antes] as [string, number]] : []),
    ...pasos.filter((p) => p.que !== 'modelo').map((p) => [p.que, p.ms] as [string, number]),
    ...conMs.map((l) => ['modelo', l.ms!] as [string, number]),
  ]
  const lento = candidatos.sort((a, b) => b[1] - a[1])[0]
  return {
    antes_ms: antes, modelo_ms: modelo, herramientas_ms: herramientas,
    // Qué parte del turno trabajó el modelo: lo demás fue espera (preparar, herramientas, el servidor).
    enModelo: modelo != null && f.total_ms > 0 ? Math.min(1, +(modelo / f.total_ms).toFixed(2)) : null,
    lento: lento ? { que: lento[0], ms: lento[1] } : null,
    modelos: [...new Set(llamadas.map((l) => l.modelo))],
    // Llamadas que se quedaron sin respuesta el tiempo entero (y pasaron al modelo siguiente).
    agotadas: llamadas.filter((l) => l.status === 504).length,
    pasosHerramienta: pasos.filter((p) => p.que !== 'modelo'),
    preparar: Object.fromEntries(PREPARAR.filter((k) => etapas[k] != null).map((k) => [k, etapas[k]])) as Record<string, number>,
  }
}

type ConDesglose = { ms: number; tokens: number | null } & ReturnType<typeof desglose>
/** Lo de un grupo de turnos: mediana, p90, cuántos lentos, la espera típica y qué parte se fue en el modelo. */
function resumenDe(xs: ConDesglose[]) {
  const conModelo = xs.filter((t) => t.modelo_ms != null)
  return {
    msP90: percentil(xs.map((t) => t.ms), 0.9), msMax: xs.length ? Math.max(...xs.map((t) => t.ms)) : null, lentos: xs.filter((t) => t.ms > LENTO_MS).length,
    agotadas: suma(xs.map((t) => t.agotadas)),
    antesMediana: mediana(xs.map((t) => t.antes_ms).filter((x): x is number => x != null)),
    enModelo: conModelo.length ? +(suma(conModelo.map((t) => t.modelo_ms!)) / suma(conModelo.map((t) => t.ms))).toFixed(2) : null,
  }
}

/** Las herramientas que más tiempo se llevaron en el período (de los pasos guardados). */
function herramientasLentas(xs: ConDesglose[], max = 6) {
  const por = new Map<string, number[]>()
  for (const t of xs) for (const p of t.pasosHerramienta) por.set(p.que, [...(por.get(p.que) ?? []), p.ms])
  return [...por].map(([herramienta, ms]) => ({ herramienta, veces: ms.length, ms: suma(ms), msMediana: mediana(ms) }))
    .sort((a, b) => b.ms - a.ms).slice(0, max)
}

/** Lo que tarda preparar un turno, en mediana, por paso (historial, archivo y sus partes, prompt). */
function preparacion(xs: ConDesglose[]) {
  return Object.fromEntries(PREPARAR.map((k) => [k, mediana(xs.map((t) => t.preparar[k]).filter((x): x is number => x != null))]).filter(([, v]) => v != null)) as Record<string, number>
}

/** Los agregados: por día, por tipo de turno y las causas que más se repiten. */
export function registroTurnos(db: Db, dias = 14, ahora = Date.now()) {
  const ts = turnos(db, dias, ahora)
  const porDia = new Map<string, typeof ts>()
  for (const t of ts) porDia.set(t.fecha, [...(porDia.get(t.fecha) ?? []), t])
  const tasa = (xs: typeof ts) => { const marcados = xs.filter((t) => t.resultado === 'acierto' || t.resultado === 'desvio'); return marcados.length ? +(marcados.filter((t) => t.resultado === 'acierto').length / marcados.length).toFixed(2) : null }
  const dia = [...porDia].sort((a, b) => a[0].localeCompare(b[0])).map(([fecha, xs]) => ({
    fecha, turnos: xs.length, aciertos: xs.filter((t) => t.resultado === 'acierto').length, desvios: xs.filter((t) => t.resultado === 'desvio').length,
    errores: xs.filter((t) => t.resultado === 'error').length, tasa: tasa(xs), msMediana: mediana(xs.map((t) => t.ms)),
    // Fragua #339: cuántos tokens se lleva un turno, y cuánto de eso es el contexto que viaja con cada mensaje.
    tokensMediana: mediana(xs.map((t) => t.tokens).filter((x): x is number => x != null)), contextoMediana: mediana(xs.map((t) => t.contexto).filter((x): x is number => x != null)),
    ...resumenDe(xs),
  }))
  const porTipo = [...ts.reduce((m, t) => m.set(t.tipo, [...(m.get(t.tipo) ?? []), t.ms]), new Map<string, number[]>())]
    .map(([tipo, ms]) => ({ tipo, n: ms.length, msMediana: mediana(ms) })).sort((a, b) => b.n - a.n)
  // Las causas: los errores (por su primera frase) y los desvíos (por su nota).
  const causas = new Map<string, { causa: string; tipo: 'error' | 'desvio'; veces: number }>()
  for (const t of ts.filter((x) => (x.resultado === 'error' || x.resultado === 'desvio') && x.causa)) {
    const k = `${t.resultado}|${t.causa!.split(/[.:·]/)[0].trim().toLowerCase().slice(0, 80)}`
    const x = causas.get(k) ?? { causa: t.causa!.split(/[.·]/)[0].trim().slice(0, 120), tipo: t.resultado as 'error' | 'desvio', veces: 0 }
    x.veces++
    causas.set(k, x)
  }
  // Fragua #342: cuánto se lleva un turno según cómo salió (si los desvíos gastan más, el gasto se va en lo que sale mal).
  const tokensPorResultado = (['acierto', 'desvio', 'error', null] as Resultado[]).map((r) => {
    const xs = ts.filter((t) => t.resultado === r && t.tokens != null)
    return { resultado: r ?? 'sin marcar', turnos: xs.length, tokensMediana: mediana(xs.map((t) => t.tokens!)) }
  }).filter((x) => x.turnos)
  return { dias, total: ts.length, tasa: tasa(ts), velocidad: { msMediana: mediana(ts.map((t) => t.ms)), ...resumenDe(ts), herramientas: herramientasLentas(ts), preparar: preparacion(ts) }, porDia: dia, porTipo, tokensPorResultado, causas: [...causas.values()].sort((a, b) => b.veces - a.veces).slice(0, 10), ultimos: ts.slice(0, 60) }
}

/** «error» (o «error: no era eso») en el chat: la respuesta anterior queda marcada como desvío, con su causa. null si no es eso. */
export function marcarErrorDesdeElChat(db: Db, cid: number, texto: string, ahora = Date.now()): string | null {
  const m = /^\s*(?:error|eso est[aá] mal|est[aá] mal)\s*(?:[:,.-]\s*(.{0,200}))?\s*$/i.exec(texto)
  if (!m) return null
  const ultima = db.prepare(`SELECT id FROM mensajes WHERE conversacion_id = ? AND rol = 'asistente' AND TRIM(COALESCE(texto, '')) != '' AND COALESCE(modelo, '') != 'rutina' AND COALESCE(via, '') != 'rapida' ORDER BY id DESC LIMIT 1`).get(cid) as { id: number } | undefined
  if (!ultima) return null
  const causa = m[1]?.trim() || 'marcado «error» desde el chat'
  db.prepare(`INSERT INTO devoluciones (superficie, ref, valor, nota, en) VALUES ('chat', ?, -1, ?, ?)
    ON CONFLICT(superficie, ref) DO UPDATE SET valor = -1, nota = excluded.nota, en = excluded.en`).run(String(ultima.id), causa, ahora)
  return `📌 Anotado: la respuesta anterior fue un error${m[1] ? ` («${causa}»)` : ''}. Queda en Revisión → Turnos, con su causa.`
}

/**
 * Los últimos turnos del chat por etapa (para /version, como las trabas): cuánto tardó cada uno y en qué se fue el
 * tiempo (historial, archivo, prompt, primera respuesta del modelo). Solo números: ni el texto ni de quién.
 */
export function turnosVistos(d: Db, n = 8) {
  try {
    return (d.prepare('SELECT en, tipo, total_ms, etapas, vueltas, tokens, pasos FROM chat_tiempos ORDER BY id DESC LIMIT ?').all(n) as { en: number; tipo: string; total_ms: number; etapas: string | null; vueltas: number; tokens: number | null; pasos: string | null }[])
      .reverse().map((t) => ({ en: new Date(t.en).toISOString(), tipo: t.tipo, ms: t.total_ms, vueltas: t.vueltas, tokens: t.tokens, etapas: json<Record<string, number>>(t.etapas, {}), ...json<{ pasos?: { que: string; ms: number }[]; llamadas?: { modelo: string; ms: number | null; tokens: number | null }[] }>(t.pasos, {}) }))
  } catch { return [] }
}

/**
 * La velocidad del chat para /version: las últimas 24 horas y los últimos 7 días, sin leer mensajes (solo chat_tiempos),
 * para mirarla desde afuera sin entrar a la base ni esperar a que él mande algo.
 */
export function velocidadVista(d: Db, ahora = Date.now()) {
  try {
    const filas = d.prepare('SELECT en, total_ms, tokens, etapas, pasos FROM chat_tiempos WHERE en >= ? ORDER BY en').all(ahora - 7 * 86_400_000) as { en: number; total_ms: number; tokens: number | null; etapas: string | null; pasos: string | null }[]
    const ts = filas.map((f) => ({ en: f.en, ms: f.total_ms, tokens: f.tokens, ...desglose(f) }))
    const de = (xs: typeof ts) => ({ turnos: xs.length, msMediana: mediana(xs.map((t) => t.ms)), ...resumenDe(xs), tokensMediana: mediana(xs.map((t) => t.tokens).filter((x): x is number => x != null)) })
    return { lentoDesde: LENTO_MS, horas24: de(ts.filter((t) => t.en >= ahora - 86_400_000)), dias7: { ...de(ts), herramientas: herramientasLentas(ts, 3), preparar: preparacion(ts) } }
  } catch { return null }
}

/** El resumen de velocidad de los turnos entre dos momentos (para el autoanálisis de la semana). */
export function velocidadEntre(d: Db, desde: number, hasta: number) {
  const filas = d.prepare('SELECT total_ms, tokens, etapas, pasos FROM chat_tiempos WHERE en >= ? AND en < ?').all(desde, hasta) as { total_ms: number; tokens: number | null; etapas: string | null; pasos: string | null }[]
  return resumenDe(filas.map((f) => ({ ms: f.total_ms, tokens: f.tokens, ...desglose(f) })))
}
