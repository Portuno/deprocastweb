/**
 * El gasto de IA (dic 2026): el registro de cada llamada a un modelo y el control para pausarlo o potenciarlo.
 * - Toda llamada queda en `llamadas` (NaN, Gemini, las imágenes y la voz del Taller): cuándo, quién la pidió, el modelo,
 *   la entrada, lo que salió de la caché, la salida, los créditos estimados y cuánto tardó.
 * - Cinco categorías, según quién la pide: el chat (lo que le pedís), el Directo y la voz (transcribir, ver), la liga
 *   (los agentes), lo de fondo (reproceso, rutinas, el escriba, YouTube…) y el Taller (imágenes, voces, videos).
 * - Cada categoría tiene su modo: pausa (con fecha o sin), normal o potente (el modelo más capaz primero). Una pausa
 *   frena antes de gastar: el pedido no sale.
 * - El saldo del mes (lo que tiene en NaN): lo gastado, el ritmo de los últimos días y qué día se acaba a ese ritmo.
 *   Avisa al 50, 75 y 90 % y si no llega a fin de mes; con autopausa, al llegar al X % frena todo menos el chat (el
 *   mes siguiente se reanuda solo).
 * Los créditos son una estimación con los precios de NaN (nan.ts, PRECIOS): NaN no da el saldo por la API.
 */
import type { DatabaseSync } from 'node:sqlite'
import { ajuste, fechaLocal, fijarAjuste, json } from './db.ts'

type Db = DatabaseSync

export const CATEGORIAS = [
  { id: 'chat', nombre: 'Chat' },
  { id: 'directo', nombre: 'Directo y voz' },
  { id: 'liga', nombre: 'Liga' },
  { id: 'fondo', nombre: 'De fondo' },
  { id: 'taller', nombre: 'Taller' },
] as const
export type Categoria = (typeof CATEGORIAS)[number]['id']
export const MODOS = ['pausa', 'normal', 'potente'] as const
export type Modo = (typeof MODOS)[number]
export const esCategoria = (x: unknown): x is Categoria => CATEGORIAS.some((c) => c.id === x)
const nombreDe = (c: Categoria) => CATEGORIAS.find((x) => x.id === c)!.nombre

const DIRECTO = new Set(['directo', 'lectura-imagen', 'diarizador', 'escucha', 'transcripcion', 'transcripciones', 'hablantes', 'voz', 'rollos'])
const TALLER = new Set(['taller', 'video', 'presentacion', 'meditacion', 'estudio', 'podcast'])
const MODELOS_TALLER = /^(kokoro|flux|qwen-image|sd|imagen)/i
const CHAT = new Set(['mastropiero', 'copiloto'])

/** De qué categoría es una llamada (al pedirla o en el registro). */
export function categoriaDe(x: { modelo?: string | null; clase?: string | null; agenteId?: string | null; fondo?: boolean | number | null }): Categoria {
  const a = String(x.agenteId ?? '')
  const m = String(x.modelo ?? '')
  if (m === 'whisper' || DIRECTO.has(a)) return 'directo'
  if (TALLER.has(a) || MODELOS_TALLER.test(m)) return 'taller'
  if (/^[A-Z]{3}-\d{4}$/.test(a) || (x.clase && x.clase !== 'mastropiero' && x.clase !== 'diario')) return 'liga'
  if (CHAT.has(a) && !x.fondo) return 'chat'
  return 'fondo'
}

// ─── los modos ───────────────────────────────────────────────────────────

type EstadoModo = { modo: Modo; hasta?: number | null; por?: 'auto' | null; mes?: string | null }
const mesDe = (ahora: number) => fechaLocal(ahora).slice(0, 7)

/** Los modos guardados, sin los vencidos (una pausa con fecha que ya pasó, una autopausa de otro mes). */
export function modos(db: Db, ahora = Date.now()): Record<Categoria, EstadoModo> {
  const g = json<Record<string, EstadoModo>>(ajuste(db, 'gasto_modos'), {}) ?? {}
  const out = {} as Record<Categoria, EstadoModo>
  for (const c of CATEGORIAS) {
    const e = g[c.id]
    const vencido = !e || !MODOS.includes(e.modo) || (e.hasta != null && e.hasta <= ahora) || (e.por === 'auto' && e.mes !== mesDe(ahora))
    out[c.id] = vencido ? { modo: 'normal' } : e
  }
  return out
}

export function modoDe(db: Db, c: Categoria, ahora = Date.now()): Modo {
  try { return modos(db, ahora)[c].modo } catch { return 'normal' }
}

/** Cambia el modo de una categoría (o de todas menos el chat, con «todo»). hasta: hasta cuándo dura (solo la pausa). */
export function fijarModo(db: Db, categoria: Categoria | 'todo', modo: Modo, o: { hasta?: number | null; por?: 'auto'; ahora?: number } = {}) {
  if (!MODOS.includes(modo)) throw new Error('El modo va pausa, normal o potente')
  const ahora = o.ahora ?? Date.now()
  const g = json<Record<string, EstadoModo>>(ajuste(db, 'gasto_modos'), {}) ?? {}
  const cuales: Categoria[] = categoria === 'todo' ? CATEGORIAS.map((c) => c.id).filter((c) => c !== 'chat') : [categoria]
  if (categoria !== 'todo' && !esCategoria(categoria)) throw new Error('Categoría desconocida')
  for (const c of cuales) {
    if (modo === 'normal') delete g[c]
    else g[c] = { modo, hasta: modo === 'pausa' && o.hasta && o.hasta > ahora ? o.hasta : null, por: o.por ?? null, mes: o.por ? mesDe(ahora) : null }
  }
  fijarAjuste(db, 'gasto_modos', JSON.stringify(g))
  return modos(db, ahora)
}

/** Lo que tira la puerta cuando una categoría está en pausa: el pedido no sale. */
export class EnPausa extends Error {
  categoria: Categoria
  constructor(c: Categoria, hasta?: number | null) {
    super(`${nombreDe(c)} está en pausa${hasta ? ` hasta las ${new Date(hasta).toTimeString().slice(0, 5)}` : ''} (lo reanudás desde Gasto, en la app).`)
    this.name = 'EnPausa'
    this.categoria = c
  }
}

/** La puerta: antes de cada pedido a un modelo. Si su categoría está en pausa, no sale. */
export function puerta(db: Db, c: Categoria, ahora = Date.now()) {
  let e: EstadoModo
  try { e = modos(db, ahora)[c] } catch { return }
  if (e.modo === 'pausa') throw new EnPausa(c, e.hasta)
}

// ─── el saldo, el ritmo y los avisos ─────────────────────────────────────

export const limiteDelMes = (db: Db): number | null => { const n = Number(ajuste(db, 'gasto_limite_mes')); return Number.isFinite(n) && n > 0 ? n : null }
export const autopausa = (db: Db): number | null => { const n = Number(ajuste(db, 'gasto_autopausa')); return [80, 90, 95].includes(n) ? n : null }
export function fijarAjustesGasto(db: Db, b: { limite?: unknown; autopausa?: unknown }) {
  if (b.limite !== undefined) {
    const n = b.limite == null || b.limite === '' ? null : Math.round(Number(b.limite))
    if (n != null && !(n > 0)) throw new Error('El saldo del mes va en créditos (un número mayor que cero)')
    fijarAjuste(db, 'gasto_limite_mes', n == null ? '' : String(n))
  }
  if (b.autopausa !== undefined) {
    const n = b.autopausa == null || b.autopausa === '' ? null : Number(b.autopausa)
    if (n != null && ![80, 90, 95].includes(n)) throw new Error('La autopausa va al 80, 90 o 95 %, o apagada')
    fijarAjuste(db, 'gasto_autopausa', n == null ? '' : String(n))
  }
  return { limite: limiteDelMes(db), autopausa: autopausa(db) }
}

const inicioDelDia = (ahora: number) => { const d = new Date(ahora); return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime() }
const inicioDelMes = (ahora: number) => { const d = new Date(ahora); return new Date(d.getFullYear(), d.getMonth(), 1).getTime() }
const finDelMes = (ahora: number) => { const d = new Date(ahora); return new Date(d.getFullYear(), d.getMonth() + 1, 1).getTime() }
const r2 = (n: number) => Math.round(n * 100) / 100

/** El mes: lo gastado, el ritmo (los últimos 3 días, o desde el 1 si van menos) y qué día se acaba a ese ritmo. */
export function saldoDelMes(db: Db, ahora = Date.now()) {
  const desde = inicioDelMes(ahora)
  const gastado = r2((db.prepare(`SELECT COALESCE(SUM(creditos), 0) AS c FROM llamadas WHERE en >= ?`).get(desde) as { c: number }).c)
  const ventana = Math.max(inicioDelDia(ahora) - 2 * 86_400_000, desde)
  const dias = Math.max(0.25, (ahora - ventana) / 86_400_000)
  const enVentana = (db.prepare(`SELECT COALESCE(SUM(creditos), 0) AS c FROM llamadas WHERE en >= ?`).get(ventana) as { c: number }).c
  const ritmoDia = r2(enVentana / dias)
  const limite = limiteDelMes(db)
  const queda = limite != null ? r2(limite - gastado) : null
  let seAcaba: string | null = null
  if (queda != null && ritmoDia > 0) seAcaba = fechaLocal(ahora + (Math.max(0, queda) / ritmoDia) * 86_400_000)
  const alcanza = queda == null ? null : queda <= 0 ? false : ritmoDia <= 0 ? true : ahora + (queda / ritmoDia) * 86_400_000 >= finDelMes(ahora)
  return { mes: mesDe(ahora), gastado, limite, queda, pct: limite ? Math.round((gastado / limite) * 100) : null, ritmoDia, seAcaba, alcanza }
}

/**
 * Lo que hay que avisar del saldo (y la autopausa, si corresponde): 50, 75 y 90 % una vez por mes cada uno, y que a
 * este ritmo no llega a fin de mes, una vez por día. Lo llama el vigía cada 15 minutos.
 */
export function revisarSaldo(db: Db, ahora = Date.now()): { avisos: string[]; pausado: boolean } {
  const s = saldoDelMes(db, ahora)
  if (s.limite == null || s.pct == null) return { avisos: [], pausado: false }
  const reg = json<{ mes?: string; umbrales?: number[]; ritmo?: string }>(ajuste(db, 'gasto_avisados'), {}) ?? {}
  if (reg.mes !== s.mes) { reg.mes = s.mes; reg.umbrales = []; reg.ritmo = undefined }
  const avisos: string[] = []
  const miles = (n: number) => Math.round(n).toLocaleString('es-AR')
  const nuevo = [90, 75, 50].find((u) => s.pct! >= u && !(reg.umbrales ?? []).includes(u))
  if (nuevo) {
    reg.umbrales = [...new Set([...(reg.umbrales ?? []), ...[50, 75, 90].filter((u) => u <= nuevo)])]
    avisos.push(`Gasto de IA: ${s.pct} % del mes (${miles(s.gastado)} de ${miles(s.limite)} créditos).${s.seAcaba ? ` A este ritmo se acaba el ${s.seAcaba.slice(8, 10)}/${s.seAcaba.slice(5, 7)}.` : ''}`)
  }
  const hoy = fechaLocal(ahora)
  if (s.alcanza === false && s.queda != null && s.queda > 0 && reg.ritmo !== hoy && !nuevo) {
    reg.ritmo = hoy
    avisos.push(`Gasto de IA: a este ritmo (${miles(s.ritmoDia)} créditos por día) el saldo se acaba el ${s.seAcaba!.slice(8, 10)}/${s.seAcaba!.slice(5, 7)}, antes de fin de mes. Lo frenás desde Gasto, en la app.`)
  }
  let pausado = false
  const ap = autopausa(db)
  if (ap && s.pct >= ap && !(reg as any).autopausa) {
    ;(reg as any).autopausa = s.mes
    const m = modos(db, ahora)
    const aPausar = CATEGORIAS.map((c) => c.id).filter((c) => c !== 'chat' && m[c].modo !== 'pausa')
    for (const c of aPausar) fijarModo(db, c, 'pausa', { por: 'auto', ahora })
    pausado = aPausar.length > 0
    if (pausado) avisos.push(`Llegó al ${ap} % del saldo: pausé ${aPausar.map((c) => nombreDe(c).toLowerCase()).join(', ')}. El chat sigue. Se reanuda solo el mes que viene, o desde Gasto, en la app.`)
  }
  if ((reg as any).autopausa && (reg as any).autopausa !== s.mes) delete (reg as any).autopausa
  fijarAjuste(db, 'gasto_avisados', JSON.stringify(reg))
  return { avisos, pausado }
}

// ─── lo que llama a los modelos por fuera de nan.ts ─────────────────────

/** La base del servidor, para lo que llama a un modelo sin recibirla (las imágenes y la voz del Taller). */
let base: Db | null = null
export function usarBaseDeGasto(db: Db) { base = db }
export const baseDeGasto = () => base

/** Anota una llamada que no pasó por nan.ts (Gemini, el Taller): queda en el mismo registro. */
export function anotarLlamada(db: Db | null, x: { motor: string; modelo: string; agenteId: string; clase?: string; entrada?: number | null; cache?: number | null; salida?: number | null; ms: number; status: number; creditos?: number | null; ahora?: number }) {
  if (!db) return
  try {
    db.prepare(`INSERT INTO llamadas (motor, modelo, clase, agente_id, tokens_in, tokens_out, latencia_ms, status, en, fondo, tokens_cache, creditos) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`)
      .run(x.motor, x.modelo, x.clase ?? 'mastropiero', x.agenteId, x.entrada ?? null, x.salida ?? null, x.ms, x.status, x.ahora ?? Date.now(), x.cache ?? null, x.creditos ?? null)
  } catch { /* anotar no frena nada */ }
}

// ─── el registro ─────────────────────────────────────────────────────────

/** Cómo se llama un uso para mostrarlo (el agente o la tarea que pidió). */
const usoDe = (r: { agente_id: string | null; clase: string | null; modelo: string | null }) => (r.modelo === 'whisper' ? 'transcribir' : r.agente_id || r.clase || '—')

/**
 * Todo para el panel de gasto: el saldo del mes, hoy, las últimas 24 horas por hora, los días del mes, cada categoría
 * con su modo y su gasto, los usos y modelos que más gastan, los otros proveedores y las últimas llamadas.
 */
export function panelDeGasto(db: Db, o: { ahora?: number; categoria?: string | null; n?: number } = {}) {
  const ahora = o.ahora ?? Date.now()
  const hoy0 = inicioDelDia(ahora)
  const mes0 = inicioDelMes(ahora)
  const m = modos(db, ahora)
  // Por grupo (modelo, clase, agente, fondo): de ahí sale la categoría de cada uno.
  const grupos = db.prepare(`SELECT modelo, clase, agente_id, COALESCE(fondo, 0) AS fondo, COUNT(*) AS n, SUM(CASE WHEN en >= ? THEN 1 ELSE 0 END) AS nHoy,
      COALESCE(SUM(creditos), 0) AS c, COALESCE(SUM(CASE WHEN en >= ? THEN creditos END), 0) AS cHoy,
      COALESCE(SUM(tokens_in), 0) AS ent, COALESCE(SUM(tokens_out), 0) AS sal,
      COALESCE(SUM(CASE WHEN tokens_cache IS NOT NULL THEN tokens_in END), 0) AS medida, COALESCE(SUM(MIN(COALESCE(tokens_cache, 0), COALESCE(tokens_in, 0))), 0) AS cache
    FROM llamadas WHERE en >= ? AND COALESCE(motor, 'nan') = 'nan' GROUP BY modelo, clase, agente_id, COALESCE(fondo, 0)`).all(hoy0, hoy0, mes0) as any[]
  const porCat = new Map<Categoria, { c: number; cHoy: number; n: number; nHoy: number }>()
  const porUso = new Map<string, { uso: string; categoria: Categoria; c: number; n: number }>()
  for (const g of grupos) {
    const cat = categoriaDe({ modelo: g.modelo, clase: g.clase, agenteId: g.agente_id, fondo: g.fondo })
    const x = porCat.get(cat) ?? { c: 0, cHoy: 0, n: 0, nHoy: 0 }
    porCat.set(cat, { c: x.c + g.c, cHoy: x.cHoy + g.cHoy, n: x.n + g.n, nHoy: x.nHoy + g.nHoy })
    const u = usoDe(g)
    const y = porUso.get(u) ?? { uso: u, categoria: cat, c: 0, n: 0 }
    porUso.set(u, { ...y, c: y.c + g.c, n: y.n + g.n })
  }
  const q = (desde: number) => db.prepare(`SELECT COUNT(*) AS n, COALESCE(SUM(creditos), 0) AS c, COALESCE(SUM(tokens_in), 0) AS ent, COALESCE(SUM(tokens_out), 0) AS sal,
      COALESCE(SUM(CASE WHEN tokens_cache IS NOT NULL THEN tokens_in END), 0) AS medida, COALESCE(SUM(MIN(COALESCE(tokens_cache, 0), COALESCE(tokens_in, 0))), 0) AS cache FROM llamadas WHERE en >= ?`).get(desde) as any
  const h = q(hoy0)
  // Las últimas 24 horas, de a una (para ver si se está drenando ahora).
  const horas: { hora: string; creditos: number; llamadas: number }[] = []
  const desde24 = Math.floor((ahora - 23 * 3_600_000) / 3_600_000) * 3_600_000
  const filasH = db.prepare(`SELECT CAST((en - ?) / 3600000 AS INTEGER) AS i, COALESCE(SUM(creditos), 0) AS c, COUNT(*) AS n FROM llamadas WHERE en >= ? GROUP BY i`).all(desde24, desde24) as { i: number; c: number; n: number }[]
  for (let i = 0; i < 24; i++) { const f = filasH.find((x) => x.i === i); horas.push({ hora: new Date(desde24 + i * 3_600_000).toTimeString().slice(0, 2), creditos: r2(f?.c ?? 0), llamadas: f?.n ?? 0 }) }
  const dias = (db.prepare(`SELECT en FROM llamadas WHERE en >= ? LIMIT 1`).get(mes0) ? (() => {
    const out: { fecha: string; creditos: number }[] = []
    const filas = db.prepare(`SELECT CAST((en - ?) / 86400000 AS INTEGER) AS i, COALESCE(SUM(creditos), 0) AS c FROM llamadas WHERE en >= ? GROUP BY i`).all(mes0, mes0) as { i: number; c: number }[]
    for (let t = mes0, i = 0; t <= ahora; t += 86_400_000, i++) out.push({ fecha: fechaLocal(t), creditos: r2(filas.find((x) => x.i === i)?.c ?? 0) })
    return out
  })() : [])
  const modelos = (db.prepare(`SELECT modelo, COALESCE(motor, 'nan') AS motor, COUNT(*) AS n, COALESCE(SUM(creditos), 0) AS c, COALESCE(SUM(tokens_in), 0) + COALESCE(SUM(tokens_out), 0) AS t FROM llamadas WHERE en >= ? GROUP BY modelo, motor ORDER BY c DESC, t DESC LIMIT 12`).all(mes0) as any[])
    .map((x) => ({ modelo: x.modelo, motor: x.motor, llamadas: x.n, creditos: r2(x.c), tokens: x.t }))
  // Los otros proveedores: Gemini y lo que se cuenta por cupo (búsquedas, Firecrawl…), este mes.
  let cuotas: { proveedor: string; usadas: number }[] = []
  try { cuotas = db.prepare(`SELECT proveedor, usadas FROM cuotas WHERE mes = ? ORDER BY usadas DESC`).all(mesDe(ahora)) as any[] } catch { /* sin la tabla */ }
  const gemini = db.prepare(`SELECT COUNT(*) AS n, COALESCE(SUM(tokens_in), 0) + COALESCE(SUM(tokens_out), 0) AS t FROM llamadas WHERE motor = 'gemini' AND en >= ?`).get(mes0) as { n: number; t: number }
  const otros = [...(gemini.n ? [{ proveedor: 'gemini', usos: gemini.n, tokens: gemini.t }] : []), ...cuotas.map((x) => ({ proveedor: x.proveedor, usos: x.usadas, tokens: null as number | null }))]
  // Las últimas llamadas (todas, o de una categoría).
  const filtro = esCategoria(o.categoria) ? o.categoria : null
  const crudas = db.prepare(`SELECT en, modelo, COALESCE(motor, 'nan') AS motor, clase, agente_id, COALESCE(fondo, 0) AS fondo, tokens_in, tokens_cache, tokens_out, creditos, latencia_ms, status FROM llamadas ORDER BY id DESC LIMIT ?`).all(filtro ? 400 : Math.min(200, o.n ?? 40)) as any[]
  const ultimas = crudas.map((r) => ({ en: r.en, uso: usoDe(r), categoria: categoriaDe({ modelo: r.modelo, clase: r.clase, agenteId: r.agente_id, fondo: r.fondo }), modelo: r.modelo, motor: r.motor,
    entrada: r.tokens_in, cache: r.tokens_cache, salida: r.tokens_out, creditos: r.creditos == null ? null : r2(r.creditos), ms: r.latencia_ms, ok: r.status >= 200 && r.status < 300 }))
    .filter((r) => !filtro || r.categoria === filtro).slice(0, Math.min(200, o.n ?? 40))
  const pc = (x: { medida: number; cache: number }) => (x.medida ? Math.round((x.cache / x.medida) * 100) : null)
  return {
    en: ahora,
    saldo: saldoDelMes(db, ahora),
    autopausa: autopausa(db),
    hoy: { creditos: r2(h.c), llamadas: h.n, tokens: h.ent + h.sal, cachePct: pc(h) },
    categorias: CATEGORIAS.map((c) => ({ id: c.id, nombre: c.nombre, modo: m[c.id].modo, hasta: m[c.id].hasta ?? null, auto: m[c.id].por === 'auto',
      creditosHoy: r2(porCat.get(c.id)?.cHoy ?? 0), creditosMes: r2(porCat.get(c.id)?.c ?? 0), llamadasHoy: porCat.get(c.id)?.nHoy ?? 0 })),
    horas, dias, modelos,
    usos: [...porUso.values()].sort((a, b) => b.c - a.c).slice(0, 12).map((u) => ({ uso: u.uso, categoria: u.categoria, creditos: r2(u.c), llamadas: u.n })),
    otros, ultimas,
  }
}
