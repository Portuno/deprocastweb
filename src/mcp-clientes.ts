/**
 * Los servidores MCP de afuera (Fragua #357): Mastropiero se conecta a los de su stack (sus otras apps) y usa sus
 * herramientas, aunque gaste más tokens. Es la otra punta de la puerta MCP (mcp.ts, donde Deprocast es el servidor).
 * - Un registro en la pantalla (la página de Mastropiero): nombre, dirección, transporte, alcance, tope por turno y si
 *   está arriba o abajo, con Conectar (guarda y prueba) y Probar. El token lo escribe él ahí; no vuelve nunca a la pantalla.
 * - Transporte: HTTP «streamable» (JSON-RPC por POST; la respuesta en JSON o en un evento SSE), sin dependencias. El
 *   de consola (stdio) no corre en la nube.
 * - En el chat, el grupo «mcp»: ver_servidores_mcp (cuáles hay, cuáles están arriba y sus herramientas) y usar_mcp.
 *   Cada servidor tiene su tope de llamadas por turno. El ruteo prueba primero los que están arriba y, si el pedido
 *   no nombra servidor o el nombrado no responde, pasa al siguiente que tenga esa herramienta.
 * - Alcance «lectura»: solo las herramientas que el servidor marca de solo lectura (o que por el nombre lo son).
 * - Cada uso queda en mcp_usos con los tokens que trajo al turno (a ojo: cuatro caracteres por token): el autoanálisis
 *   y la página dicen cuánto gasta cada uno, para saber cuál vale la pena.
 * - Lo que no pide él (la liga, una rutina) respeta el tope diario de tokens y la pausa de la liga.
 */
import type { Db } from './db.ts'
import { pedirSeguro } from './explorar/red.ts'

export const TRANSPORTES_MCP = ['http'] as const
export const ALCANCES_MCP = ['lectura', 'todo'] as const
export type AlcanceMcp = (typeof ALCANCES_MCP)[number]
export type EstadoMcp = 'sin_probar' | 'arriba' | 'abajo'

const VERSION = '2025-06-18'
const DIA = 86_400_000
/** Lo que vuelve de una herramienta al turno (después el bucle lo recorta igual a 16.000). */
const LARGO_RESULTADO = 12_000
/** Uno que dio abajo se reintenta recién pasado este rato (si no hay otro que sirva). */
const REINTENTO_ABAJO = 10 * 60_000
export const TOPE_POR_DEFECTO = 4

type HerramientaMcp = { nombre: string; descripcion: string; esquema: Record<string, unknown>; soloLectura: boolean }
type Fila = {
  id: number; nombre: string; url: string; transporte: string; alcance: AlcanceMcp; token: string | null; tope_turno: number; activo: number
  estado: EstadoMcp; herramientas: string | null; error: string | null; probado_en: number | null; creado_en: number
}

const tokensAprox = (s: string) => Math.ceil(s.length / 4)
const leerHerramientas = (f: Fila): HerramientaMcp[] => { try { return JSON.parse(f.herramientas || '[]') } catch { return [] } }
const fila = (db: Db, id: number) => db.prepare('SELECT * FROM mcp_servidores WHERE id = ?').get(id) as Fila | undefined
const filas = (db: Db) => db.prepare('SELECT * FROM mcp_servidores ORDER BY nombre COLLATE NOCASE').all() as Fila[]

/** De solo lectura: lo que el servidor anota así, o lo que por el nombre solo mira. */
const LEE = /^(get|list|search|read|find|query|fetch|describe|show|ver|buscar|leer|listar|consultar|traer)[_\-A-Z]/i
export const esSoloLectura = (nombre: string, anotaciones?: { readOnlyHint?: boolean; destructiveHint?: boolean }) =>
  anotaciones?.readOnlyHint === true || (anotaciones?.readOnlyHint !== false && LEE.test(nombre))

// ─── el registro ────────────────────────────────────────────────────────

/** Para la pantalla y el chat: sin el token (solo si tiene). */
export function listarServidores(db: Db, ahora = Date.now()) {
  const gasto = new Map((db.prepare(`SELECT servidor_id AS id, COUNT(*) AS usos, SUM(tokens) AS tokens, SUM(1 - ok) AS fallos FROM mcp_usos WHERE en >= ? GROUP BY servidor_id`).all(ahora - 30 * DIA) as { id: number; usos: number; tokens: number; fallos: number }[]).map((x) => [x.id, x]))
  return filas(db).map((f) => {
    const hs = leerHerramientas(f)
    const g = gasto.get(f.id)
    return {
      id: f.id, nombre: f.nombre, url: f.url, transporte: f.transporte, alcance: f.alcance, conToken: !!f.token, tope: f.tope_turno, activo: !!f.activo,
      estado: f.estado, error: f.error, probadoEn: f.probado_en,
      herramientas: hs.length, usables: hs.filter((h) => f.alcance === 'todo' || h.soloLectura).length,
      usos30: g?.usos ?? 0, tokens30: g?.tokens ?? 0, fallos30: g?.fallos ?? 0,
    }
  })
}

/** Alta o cambio (con id). Valida la dirección; el token vacío no borra el que había (null sí). */
export function guardarServidor(db: Db, b: { id?: unknown; nombre?: unknown; url?: unknown; token?: unknown; alcance?: unknown; tope?: unknown; activo?: unknown }, ahora = Date.now()): number {
  const previo = b.id != null ? fila(db, Number(b.id)) : undefined
  if (b.id != null && !previo) throw new Error(`No existe el servidor ${b.id}`)
  const nombre = String(b.nombre ?? previo?.nombre ?? '').trim().slice(0, 60)
  if (!nombre) throw new Error('Falta el nombre')
  const url = String(b.url ?? previo?.url ?? '').trim()
  let u: URL
  try { u = new URL(url) } catch { throw new Error('La dirección no es una URL') }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') throw new Error('La dirección tiene que ser http o https (el transporte de consola no corre en la nube)')
  const alcance: AlcanceMcp = ALCANCES_MCP.includes(b.alcance as AlcanceMcp) ? (b.alcance as AlcanceMcp) : previo?.alcance ?? 'lectura'
  const tope = Math.max(1, Math.min(20, Math.round(Number(b.tope ?? previo?.tope_turno ?? TOPE_POR_DEFECTO)) || TOPE_POR_DEFECTO))
  const activo = b.activo == null ? (previo ? previo.activo : 1) : b.activo === false || b.activo === 0 || b.activo === '0' ? 0 : 1
  const token = b.token === null ? null : typeof b.token === 'string' && b.token.trim() ? b.token.trim() : previo?.token ?? null
  const otro = db.prepare('SELECT id FROM mcp_servidores WHERE nombre = ? COLLATE NOCASE AND id != ?').get(nombre, previo?.id ?? -1)
  if (otro) throw new Error(`Ya hay un servidor que se llama «${nombre}»`)
  if (previo) {
    const cambio = previo.url !== u.toString() || previo.token !== token
    db.prepare(`UPDATE mcp_servidores SET nombre = ?, url = ?, alcance = ?, token = ?, tope_turno = ?, activo = ?${cambio ? `, estado = 'sin_probar', herramientas = NULL, error = NULL` : ''} WHERE id = ?`)
      .run(nombre, u.toString(), alcance, token, tope, activo, previo.id)
    if (cambio) sesiones.delete(previo.id)
    return previo.id
  }
  return Number(db.prepare(`INSERT INTO mcp_servidores (nombre, url, transporte, alcance, token, tope_turno, activo, estado, creado_en) VALUES (?, ?, 'http', ?, ?, ?, ?, 'sin_probar', ?)`)
    .run(nombre, u.toString(), alcance, token, tope, activo, ahora).lastInsertRowid)
}

export function quitarServidor(db: Db, id: number) {
  sesiones.delete(id)
  db.prepare('DELETE FROM mcp_usos WHERE servidor_id = ?').run(id)
  return { quitado: db.prepare('DELETE FROM mcp_servidores WHERE id = ?').run(id).changes > 0 }
}

// ─── el cliente (JSON-RPC sobre HTTP) ───────────────────────────────────

type Sesion = { id: string | null; version: string }
const sesiones = new Map<number, Sesion>()
let siguienteId = 1

export class FalloMcp extends Error {
  /** true: no respondió (queda abajo); false: respondió con un error de la herramienta. */
  readonly caido: boolean
  constructor(mensaje: string, caido = true) { super(mensaje); this.caido = caido }
}

/** La respuesta de un pedido: JSON directo o el evento SSE con su id. */
async function leerRespuesta(r: Response, id: number): Promise<any> {
  const tipo = r.headers.get('content-type') ?? ''
  const texto = await r.text()
  if (tipo.includes('text/event-stream')) {
    for (const evento of texto.split(/\r?\n\r?\n/)) {
      const datos = evento.split(/\r?\n/).filter((l) => l.startsWith('data:')).map((l) => l.slice(5).trimStart()).join('\n')
      if (!datos) continue
      try { const m = JSON.parse(datos); if (m && m.id === id) return m } catch { /* un evento que no es JSON */ }
    }
    throw new FalloMcp('El servidor no mandó la respuesta en el flujo')
  }
  try { return JSON.parse(texto) } catch { throw new FalloMcp(`Respuesta que no es JSON (${r.status})`) }
}

async function enviar(f: Fila, metodo: string, params: unknown, s: Sesion | null, notificacion = false): Promise<{ resultado: any; sesion: string | null }> {
  const id = siguienteId++
  const headers: Record<string, string> = { 'content-type': 'application/json', accept: 'application/json, text/event-stream' }
  if (f.token) headers.authorization = `Bearer ${f.token}`
  if (s?.id) headers['mcp-session-id'] = s.id
  if (s) headers['mcp-protocol-version'] = s.version
  const cuerpo = notificacion ? { jsonrpc: '2.0', method: metodo, ...(params ? { params } : {}) } : { jsonrpc: '2.0', id, method: metodo, ...(params ? { params } : {}) }
  let r: Response
  try {
    r = await pedirSeguro(f.url, { method: 'POST', headers, body: JSON.stringify(cuerpo) }, { timeoutMs: metodo === 'tools/call' ? 60_000 : 20_000 })
  } catch (e) {
    throw new FalloMcp(`No responde: ${e instanceof Error ? e.message : e}`)
  }
  const sesion = r.headers.get('mcp-session-id')
  if (r.status === 404 && s?.id) throw new FalloMcp('sesion_vencida')
  if (r.status === 401 || r.status === 403) throw new FalloMcp(`No lo deja entrar (${r.status}): revisá el token`)
  if (notificacion) return { resultado: null, sesion }
  if (r.status >= 400) throw new FalloMcp(`Contestó ${r.status}`)
  const m = await leerRespuesta(r, id)
  if (m?.error) throw new FalloMcp(`${m.error.message ?? 'Error'} (${m.error.code ?? '?'})`, false)
  return { resultado: m?.result, sesion }
}

async function conectar(f: Fila): Promise<Sesion> {
  const r = await enviar(f, 'initialize', { protocolVersion: VERSION, capabilities: {}, clientInfo: { name: 'deprocast', title: 'Deprocast', version: '1.0.0' } }, null)
  const s: Sesion = { id: r.sesion, version: String(r.resultado?.protocolVersion ?? VERSION) }
  await enviar(f, 'notifications/initialized', null, s, true).catch(() => {})
  sesiones.set(f.id, s)
  return s
}

/** Un pedido con su sesión (la abre si no hay; si venció, la reabre una vez). */
async function pedir(f: Fila, metodo: string, params: unknown): Promise<any> {
  let s = sesiones.get(f.id) ?? (await conectar(f))
  try {
    return (await enviar(f, metodo, params, s)).resultado
  } catch (e) {
    if (!(e instanceof FalloMcp) || e.message !== 'sesion_vencida') throw e
    sesiones.delete(f.id)
    s = await conectar(f)
    return (await enviar(f, metodo, params, s)).resultado
  }
}

/** Probar: abre la sesión, trae sus herramientas (todas las páginas) y deja el estado. */
export async function probarServidor(db: Db, id: number, ahora = Date.now()) {
  const f = fila(db, id)
  if (!f) throw new Error(`No existe el servidor ${id}`)
  sesiones.delete(id)
  try {
    const hs: HerramientaMcp[] = []
    let cursor: string | undefined
    for (let pagina = 0; pagina < 10; pagina++) {
      const r = await pedir(f, 'tools/list', cursor ? { cursor } : undefined)
      for (const t of r?.tools ?? []) {
        if (typeof t?.name !== 'string') continue
        hs.push({ nombre: t.name, descripcion: String(t.description ?? '').slice(0, 400), esquema: t.inputSchema ?? { type: 'object' }, soloLectura: esSoloLectura(t.name, t.annotations) })
      }
      cursor = typeof r?.nextCursor === 'string' ? r.nextCursor : undefined
      if (!cursor) break
    }
    db.prepare(`UPDATE mcp_servidores SET estado = 'arriba', herramientas = ?, error = NULL, probado_en = ? WHERE id = ?`).run(JSON.stringify(hs), ahora, id)
    return { estado: 'arriba' as const, herramientas: hs.length }
  } catch (e) {
    const error = e instanceof Error ? e.message : String(e)
    db.prepare(`UPDATE mcp_servidores SET estado = 'abajo', error = ?, probado_en = ? WHERE id = ?`).run(error.slice(0, 300), ahora, id)
    return { estado: 'abajo' as const, error }
  }
}

// ─── en el chat ─────────────────────────────────────────────────────────

/** Lo que se usó en cada turno, por servidor (el contexto de herramientas es uno por turno). */
const usosDelTurno = new WeakMap<object, Map<number, number>>()

function anotarUso(db: Db, f: Fila, herramienta: string, o: { ok: boolean; ms: number; tokens: number; error?: string | null; conversacionId?: number | null }, ahora = Date.now()) {
  db.prepare('INSERT INTO mcp_usos (servidor_id, herramienta, conversacion_id, ok, ms, tokens, error, en) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
    .run(f.id, herramienta, o.conversacionId ?? null, o.ok ? 1 : 0, o.ms, o.tokens, o.error?.slice(0, 300) ?? null, ahora)
}

/** Por qué no se puede usar MCP ahora (lo que no pide él: tope diario y pausa de la liga), o null. */
export async function frenoMcp(db: Db, deOperador: boolean): Promise<string | null> {
  if (deOperador) return null
  const { topeAlcanzado } = await import('./nan.ts')
  const tope = topeAlcanzado(db)
  if (tope) return `Tope de tokens del día: ${tope}.`
  const { modoDe } = await import('./gasto.ts')
  if (modoDe(db, 'liga') === 'pausa') return 'La liga está en pausa (desde Gasto).'
  return null
}

/** Para ver_servidores_mcp: los activos, arriba primero; con un nombre, sus herramientas con el esquema. */
export function verServidores(db: Db, nombre?: string | null, ctx?: { conversacionId?: number | null }) {
  const todos = filas(db).filter((f) => f.activo)
  if (!todos.length) return { servidores: [], aviso: 'No hay servidores MCP conectados: se suman en la página de Mastropiero.' }
  const elegido = nombre ? todos.find((f) => f.nombre.toLowerCase() === nombre.toLowerCase()) ?? todos.find((f) => f.nombre.toLowerCase().includes(nombre.toLowerCase())) : null
  if (nombre && !elegido) return { error: `No hay un servidor «${nombre}». Hay: ${todos.map((f) => f.nombre).join(', ')}` }
  const orden = { arriba: 0, sin_probar: 1, abajo: 2 }
  const lista = (elegido ? [elegido] : todos).sort((a, b) => orden[a.estado] - orden[b.estado])
  const salida = lista.map((f) => {
    const hs = leerHerramientas(f).filter((h) => f.alcance === 'todo' || h.soloLectura)
    return {
      servidor: f.nombre, estado: f.estado, alcance: f.alcance, tope_por_turno: f.tope_turno, ...(f.error && f.estado === 'abajo' ? { error: f.error } : {}),
      herramientas: elegido ? hs.map((h) => ({ nombre: h.nombre, descripcion: h.descripcion, parametros: h.esquema })) : hs.map((h) => `${h.nombre}: ${h.descripcion.split(/(?<=\.)\s/)[0].slice(0, 120)}`),
    }
  })
  // Lo que viaja al turno también es gasto de ese servidor.
  for (const f of lista) anotarUso(db, f, 'tools/list', { ok: true, ms: 0, tokens: tokensAprox(JSON.stringify(salida.find((s) => s.servidor === f.nombre))), conversacionId: ctx?.conversacionId })
  return { servidores: salida }
}

/** El texto de un resultado de tools/call. */
function textoDe(r: any): string {
  const partes = Array.isArray(r?.content) ? r.content.map((c: any) => (c?.type === 'text' ? String(c.text ?? '') : c?.type === 'resource' ? String(c.resource?.text ?? c.resource?.uri ?? '') : `[${c?.type ?? 'algo'}]`)) : []
  const texto = partes.join('\n').trim() || (r?.structuredContent ? JSON.stringify(r.structuredContent) : '')
  return texto.length > LARGO_RESULTADO ? `${texto.slice(0, LARGO_RESULTADO)}… [recortado]` : texto
}

/**
 * usar_mcp: llama una herramienta. Con servidor, ese primero; sin servidor (o si el nombrado no responde), el próximo
 * activo que la tenga, arriba primero. Respeta el alcance y el tope por turno de cada uno.
 */
export async function usarMcp(db: Db, a: { servidor?: string | null; herramienta: string; argumentos?: Record<string, unknown> | null }, ctx: object & { conversacionId?: number | null }, ahora = Date.now()) {
  const freno = await frenoMcp(db, ctx.conversacionId != null)
  if (freno) return { error: freno }
  const herramienta = String(a.herramienta ?? '').trim()
  if (!herramienta) return { error: 'Falta la herramienta (mirá ver_servidores_mcp)' }
  // Los recién sumados (sin probar) se prueban primero: así se sabe qué herramientas tienen.
  const sinProbar = filas(db).filter((f) => f.activo && f.estado === 'sin_probar')
  if (sinProbar.length) await Promise.all(sinProbar.map((f) => probarServidor(db, f.id, ahora)))
  const activos = filas(db).filter((f) => f.activo)
  if (!activos.length) return { error: 'No hay servidores MCP conectados: se suman en la página de Mastropiero.' }
  const nombre = a.servidor ? String(a.servidor).toLowerCase() : null
  const nombrado = nombre ? activos.find((f) => f.nombre.toLowerCase() === nombre) ?? activos.find((f) => f.nombre.toLowerCase().includes(nombre)) : null
  if (nombre && !nombrado) return { error: `No hay un servidor «${a.servidor}». Hay: ${activos.map((f) => f.nombre).join(', ')}` }
  const tiene = (f: Fila) => leerHerramientas(f).some((h) => h.nombre === herramienta)
  const orden = { arriba: 0, sin_probar: 1, abajo: 2 }
  const resto = activos.filter((f) => f !== nombrado && tiene(f)).sort((x, y) => orden[x.estado] - orden[y.estado])
  // El que dio abajo hace poco no se intenta (salvo que sea el nombrado): se pasa al que sirve.
  const candidatos = [...(nombrado ? [nombrado] : []), ...resto.filter((f) => f.estado !== 'abajo' || ahora - (f.probado_en ?? 0) > REINTENTO_ABAJO)]
  if (!candidatos.length) return { error: `Ningún servidor activo tiene «${herramienta}» (o están abajo). Mirá ver_servidores_mcp.` }
  const usos = usosDelTurno.get(ctx) ?? new Map<number, number>()
  usosDelTurno.set(ctx, usos)
  const intentos: string[] = []
  for (const f of candidatos) {
    const h = leerHerramientas(f).find((x) => x.nombre === herramienta)
    if (h && f.alcance === 'lectura' && !h.soloLectura) { intentos.push(`${f.nombre}: «${herramienta}» escribe y este servidor está en solo lectura`); continue }
    if (!h) { intentos.push(`${f.nombre}: no tiene «${herramienta}»`); continue }
    if ((usos.get(f.id) ?? 0) >= f.tope_turno) { intentos.push(`${f.nombre}: llegó a su tope de ${f.tope_turno} llamadas en este turno`); continue }
    usos.set(f.id, (usos.get(f.id) ?? 0) + 1)
    const t0 = Date.now()
    try {
      const r = await pedir(f, 'tools/call', { name: herramienta, arguments: a.argumentos ?? {} })
      const texto = textoDe(r)
      anotarUso(db, f, herramienta, { ok: !r?.isError, ms: Date.now() - t0, tokens: tokensAprox(texto), error: r?.isError ? texto.slice(0, 300) : null, conversacionId: ctx.conversacionId }, ahora)
      if (f.estado !== 'arriba') db.prepare(`UPDATE mcp_servidores SET estado = 'arriba', error = NULL, probado_en = ? WHERE id = ?`).run(ahora, f.id)
      return { servidor: f.nombre, herramienta, ...(r?.isError ? { error: texto || 'La herramienta dio error' } : { resultado: texto }), ...(intentos.length ? { antes: intentos } : {}) }
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      anotarUso(db, f, herramienta, { ok: false, ms: Date.now() - t0, tokens: 0, error: msg, conversacionId: ctx.conversacionId }, ahora)
      if (!(e instanceof FalloMcp) || e.caido) {
        db.prepare(`UPDATE mcp_servidores SET estado = 'abajo', error = ?, probado_en = ? WHERE id = ?`).run(msg.slice(0, 300), ahora, f.id)
        sesiones.delete(f.id)
      }
      intentos.push(`${f.nombre}: ${msg}`)
    }
  }
  return { error: `No salió en ningún servidor: ${intentos.join(' · ')}` }
}

/** Si el mensaje nombra un servidor MCP activo (para traer el grupo sin pedirlo). */
export function mcpNombrado(db: Db, texto: string): boolean {
  const t = texto.toLowerCase()
  try {
    return filas(db).some((f) => f.activo && f.nombre.length >= 3 && t.includes(f.nombre.toLowerCase()))
  } catch { return false }
}

/** Para el autoanálisis y la página: llamadas y tokens por servidor en un rango. */
export function gastoMcp(db: Db, desde: number, hasta: number) {
  return db.prepare(`SELECT s.nombre, COUNT(u.id) AS usos, COALESCE(SUM(u.tokens), 0) AS tokens, COALESCE(SUM(1 - u.ok), 0) AS fallos FROM mcp_usos u JOIN mcp_servidores s ON s.id = u.servidor_id
    WHERE u.en >= ? AND u.en < ? GROUP BY s.id ORDER BY tokens DESC`).all(desde, hasta) as { nombre: string; usos: number; tokens: number; fallos: number }[]
}

export function _reiniciarSesionesMcp() { sesiones.clear() }
