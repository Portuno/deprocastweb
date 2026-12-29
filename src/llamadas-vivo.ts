/**
 * Las llamadas en vivo con un agente (Fragua #457) y las marcas de la grabadora (Fragua #460).
 * Una llamada sale del teléfono. Usa la misma sesión de audio que la escucha, así la voz del agente y la transcripción no
 * se pelean el micrófono. Acá queda su rastro:
 * - empieza y termina, con su duración; cortar y retomar en menos de RETOMAR_MS sigue la misma llamada (suma un corte);
 * - al terminar, lo que se dijo (sus turnos por voz y lo que contestó el agente, del chat de Hoy entre el inicio y el fin)
 *   queda como pieza suya en el corpus. La pipeline de siempre le saca las entidades; y un informe en PDF con la hora de
 *   cada mensaje y quién lo dijo (llamada-informe.ts), en el Archivo, en el Diario y en el aviso al chat;
 * - el Diario del día la muestra (inicio, fin, duración).
 * Una marca es «esto importa»: un toque mientras graba. Queda la hora (y una nota, si la dice) y aparece en el Diario.
 *
 * La llamada en tiempo real (APK 1.11). Antes era por turnos (grabar, subir, transcribir, esperar, leer): nunca iba a
 * ser inmediata. Ahora el teléfono habla directo con Gemini Live (gemini-live-1, voz nativa, ~0,5 s hasta la primera
 * palabra), con barge-in del propio modelo. La clave nunca sale de la nube: Deprocast da un token efímero (vivo, 60 min,
 * hasta 5 conexiones para reconectar) y las instrucciones de Mastropiero, las mismas del chat más los últimos mensajes de
 * Hoy y las reglas de una llamada. Al cortar, el teléfono manda lo transcripto (los dos lados) y lo gastado: queda la
 * pieza, el gasto en el registro y un aviso al chat de Hoy, para que Mastropiero haga lo que se acordó.
 */
import { REGLA_GRABACION_LLAMADA, sinLoPausado } from './grabacion.ts'
import type { Db } from './db.ts'

export const RETOMAR_MS = 10 * 60_000
/** Una llamada que nunca se cerró (el teléfono se apagó, el cierre no llegó) deja de estar en curso pasado esto. */
export const ABIERTA_MS = 2 * 3_600_000
export const MODELO_VIVO = 'gemini-live-1'
/** Las 30 voces de siempre de Gemini (hablan rioplatense con languageCode es-AR). */
export const VOCES_VIVO = ['Zephyr', 'Puck', 'Charon', 'Kore', 'Fenrir', 'Leda', 'Orus', 'Aoede', 'Callirrhoe', 'Autonoe', 'Enceladus', 'Iapetus', 'Umbriel', 'Algieba', 'Despina', 'Erinome', 'Algenib', 'Rasalgethi', 'Laomedeia', 'Achernar', 'Alnilam', 'Schedar', 'Gacrux', 'Pulcherrima', 'Achird', 'Zubenelgenubi', 'Vindemiatrix', 'Sadachbia', 'Sadaltager', 'Sulafat']
export const vozVivoValida = (v: unknown) => VOCES_VIVO.find((x) => x.toLowerCase() === String(v ?? '').toLowerCase()) ?? null
export type Turno = { quien: 'el' | 'agente'; texto: string; en: number }
export type Uso = { entrada?: number; salida?: number; ms?: number; modelo?: string }
/** Lo que le pasó al canal durante la llamada (Fragua #493): silencios de Gemini, empujones y reconexiones, con su hora. */
export type EventoCanal = { en: number; que: 'silencio' | 'vacia' | 'reconexion' | 'volvio' | 'error'; detalle: string }
export type Llamada = { id: number; agente: string; inicio: number; fin: number | null; cortes: number; piezaId: number | null }
export type Marca = { id: number; en: number; nota: string | null }

const listas = new WeakSet<Db>()
function esquema(db: Db) {
  if (listas.has(db)) return
  db.exec(`CREATE TABLE IF NOT EXISTS llamadas_vivo (
    id INTEGER PRIMARY KEY AUTOINCREMENT, dispositivo_id INTEGER, agente TEXT NOT NULL, inicio INTEGER NOT NULL, fin INTEGER,
    cortes INTEGER NOT NULL DEFAULT 0, pieza_id INTEGER, turnos TEXT);
  CREATE INDEX IF NOT EXISTS llamadas_vivo_inicio ON llamadas_vivo(inicio);
  CREATE TABLE IF NOT EXISTS voz_marcas (id INTEGER PRIMARY KEY AUTOINCREMENT, dispositivo_id INTEGER, en INTEGER NOT NULL, nota TEXT);
  CREATE INDEX IF NOT EXISTS voz_marcas_en ON voz_marcas(en);`)
  const cols = new Set((db.prepare('PRAGMA table_info(llamadas_vivo)').all() as { name: string }[]).map((c) => c.name))
  if (!cols.has('turnos')) db.exec('ALTER TABLE llamadas_vivo ADD COLUMN turnos TEXT')
  if (!cols.has('eventos')) db.exec('ALTER TABLE llamadas_vivo ADD COLUMN eventos TEXT')
  listas.add(db)
}
const deFila = (r: any): Llamada => ({ id: r.id, agente: r.agente, inicio: r.inicio, fin: r.fin ?? null, cortes: r.cortes, piezaId: r.pieza_id ?? null })
const hm = (ms: number) => new Date(ms).toTimeString().slice(0, 5)
const nombreAgente = (a: string) => (a === 'mastropiero' ? 'Mastropiero' : a)

/** Empieza una llamada. Si la última de este dispositivo terminó hace menos de RETOMAR_MS (o quedó abierta), sigue esa. */
export function empezarLlamada(db: Db, dispositivoId: number | null, agente = 'mastropiero', ahora = Date.now()): Llamada & { retomada: boolean } {
  esquema(db)
  const ultima = db.prepare('SELECT * FROM llamadas_vivo WHERE dispositivo_id IS ? AND agente = ? ORDER BY id DESC LIMIT 1').get(dispositivoId, agente) as any
  // Fragua #493: la que quedó abierta de otro día no es esta: se cierra donde se sabe que llegó y empieza una nueva.
  const olvidada = ultima && ultima.fin == null && ahora - ultima.inicio > ABIERTA_MS
  if (olvidada) db.prepare('UPDATE llamadas_vivo SET fin = inicio WHERE id = ?').run(ultima.id)
  if (ultima && !olvidada && (ultima.fin == null || ahora - ultima.fin < RETOMAR_MS)) {
    if (ultima.fin != null) db.prepare('UPDATE llamadas_vivo SET fin = NULL, cortes = cortes + 1 WHERE id = ?').run(ultima.id)
    return { ...deFila(db.prepare('SELECT * FROM llamadas_vivo WHERE id = ?').get(ultima.id)), retomada: true }
  }
  const id = Number(db.prepare('INSERT INTO llamadas_vivo (dispositivo_id, agente, inicio) VALUES (?, ?, ?)').run(dispositivoId, agente, ahora).lastInsertRowid)
  return { ...deFila(db.prepare('SELECT * FROM llamadas_vivo WHERE id = ?').get(id)), retomada: false }
}

/** Lo que se dijo en la llamada: los mensajes de Hoy entre el inicio y el fin (sus turnos y las respuestas), en orden. */
export function transcripcionDe(db: Db, l: { inicio: number; fin: number; agente: string }): { texto: string; turnos: number } {
  const ms = db.prepare(`SELECT rol, texto, en FROM mensajes WHERE en BETWEEN ? AND ? AND rol IN ('operador', 'asistente') AND COALESCE(texto, '') <> '' ORDER BY id`).all(l.inicio, l.fin + 60_000) as { rol: string; texto: string; en: number }[]
  const turnos = ms.filter((m) => m.rol === 'operador').length
  return { texto: ms.map((m) => `**${hm(m.en)} · ${m.rol === 'operador' ? 'Él' : nombreAgente(l.agente)}**: ${m.texto.trim()}`).join('\n\n'), turnos }
}

/** La transcripción de una llamada en tiempo real: los turnos que mandó el teléfono (los dos lados), en orden. */
export function transcripcionDeTurnos(ts: Turno[], agente: string): { texto: string; turnos: number } {
  const xs = ts.filter((t) => t.texto?.trim()).sort((a, b) => a.en - b.en)
  return { texto: xs.map((t) => `**${hm(t.en)} · ${t.quien === 'el' ? 'Él' : nombreAgente(agente)}**: ${t.texto.trim()}`).join('\n\n'), turnos: xs.filter((t) => t.quien === 'el').length }
}

const limpiarTurnos = (x: unknown): Turno[] => (Array.isArray(x) ? x : []).slice(0, 2000)
  .map((t: any) => ({ quien: t?.quien === 'el' ? 'el' as const : 'agente' as const, texto: String(t?.texto ?? '').slice(0, 4000), en: Number(t?.en) || 0 }))
  .filter((t) => t.texto.trim() && t.en > 0)

const QUE_EVENTO = new Set(['silencio', 'vacia', 'reconexion', 'volvio', 'error'])
const limpiarEventos = (x: unknown): EventoCanal[] => (Array.isArray(x) ? x : []).slice(0, 200)
  .map((e: any) => ({ en: Number(e?.en) || 0, que: String(e?.que ?? '') as EventoCanal['que'], detalle: String(e?.detalle ?? '').slice(0, 200) }))
  .filter((e) => e.en > 0 && QUE_EVENTO.has(e.que))

/**
 * Termina la llamada: queda el fin y, si habló, la pieza con lo que se dijo (si la retomó, se actualiza la misma). Con
 * turnos (la llamada en tiempo real), la transcripción sale de ahí (se suman a los de antes, si la retomó); sin turnos,
 * de los mensajes de Hoy (la llamada por turnos).
 */
export async function terminarLlamada(db: Db, id: number, ahora = Date.now(), o: { turnos?: unknown; uso?: Uso; eventos?: unknown } = {}): Promise<Llamada & { minutos: number; turnos: number; informe: { url: string; nombre: string; paginas: number } | null }> {
  esquema(db)
  const r = db.prepare('SELECT * FROM llamadas_vivo WHERE id = ?').get(id) as any
  if (!r) throw new Error(`No hay llamada ${id}`)
  const fin = r.fin ?? ahora
  const dichos = limpiarTurnos(o.turnos)
  const nuevos = sinLoPausado(db, dichos) // Fragua #495
  // Lo que pidió no grabar tampoco queda en el audio en bruto.
  if (nuevos.length < dichos.length) await (await import('./rollos.ts')).callarLoPedido(db, `llamada:${id}`, dichos.filter((t) => t.quien === 'el'))
  let todos: Turno[] = []
  try { todos = JSON.parse(r.turnos ?? '[]') } catch { todos = [] }
  if (nuevos.length) todos = [...todos, ...nuevos]
  db.prepare('UPDATE llamadas_vivo SET fin = ?, turnos = ? WHERE id = ?').run(fin, todos.length ? JSON.stringify(todos) : null, id)
  // Fragua #493: cómo anduvo el canal queda con la llamada, y si se trabó, también entre los errores (con la causa).
  const nuevosEv = limpiarEventos(o.eventos)
  let eventos: EventoCanal[] = []
  try { eventos = JSON.parse(r.eventos ?? '[]') } catch { eventos = [] }
  eventos = [...eventos, ...nuevosEv]
  if (nuevosEv.length) {
    db.prepare('UPDATE llamadas_vivo SET eventos = ? WHERE id = ?').run(JSON.stringify(eventos), id)
    const malos = nuevosEv.filter((e) => e.que !== 'volvio')
    if (malos.length) (await import('./fallos.ts')).registrarFallo(db, {
      origen: 'llamada', donde: malos[0].que, mensaje: `La llamada ${id} se trabó ${malos.length === 1 ? 'una vez' : `${malos.length} veces`}: ${malos.slice(0, 5).map((e) => `${hm(e.en)} ${e.detalle}`).join(' · ')}`,
      codigo: malos.some((e) => e.que === 'reconexion' || e.que === 'error') ? 'sin_red' : 'tiempo_agotado', recuperado: !malos.some((e) => e.que === 'error'),
    }, ahora)
  }
  const minutos = Math.max(1, Math.round((fin - r.inicio) / 60_000))
  const { texto, turnos } = todos.length ? transcripcionDeTurnos(todos, r.agente) : transcripcionDe(db, { inicio: r.inicio, fin, agente: r.agente })
  if (o.uso && (o.uso.entrada || o.uso.salida)) {
    const { anotarLlamada } = await import('./gasto.ts')
    anotarLlamada(db, { motor: 'gemini', modelo: o.uso.modelo || MODELO_VIVO, agenteId: 'llamada', entrada: o.uso.entrada ?? null, salida: o.uso.salida ?? null, ms: o.uso.ms ?? fin - r.inicio, status: 200, ahora })
  }
  let piezaId: number | null = r.pieza_id ?? null
  if (turnos) {
    const titulo = `Llamada con ${nombreAgente(r.agente)} · ${new Date(r.inicio).toLocaleString('es-AR', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })} · ${minutos} min`
    if (piezaId && db.prepare('SELECT 1 FROM corpus WHERE id = ?').get(piezaId)) db.prepare('UPDATE corpus SET contenido = ?, titulo = ? WHERE id = ?').run(texto, titulo, piezaId)
    else {
      const { ingerir } = await import('./mastropiero.ts')
      piezaId = ingerir(db, { fuente: 'operador', titulo, contenido: texto, dominio: 'llamada', origenId: `llamada:${id}`, meta: { llamada: { id, agente: r.agente, inicio: r.inicio, fin, cortes: r.cortes } } }, ahora).corpusId
      db.prepare('UPDATE llamadas_vivo SET pieza_id = ? WHERE id = ?').run(piezaId, id)
    }
  }
  // El informe en PDF (22/12/2026): la hora de cada mensaje y quién lo dijo, al Archivo y atado a la pieza.
  let informe: { url: string; nombre: string; paginas: number; marca: string } | null = null
  if (todos.length && turnos) {
    try {
      const timbre = (await import('./timbres.ts')).timbreDe((await import('./voces-agentes.ts')).vozDe(db, r.agente).timbre).nombre
      informe = await (await import('./llamada-informe.ts')).armarInformeLlamada(db, { id, agente: r.agente, inicio: r.inicio, fin, cortes: r.cortes, timbre, eventos }, todos, piezaId)
    } catch (e) { console.error('  llamada → informe:', e instanceof Error ? e.message : e) }
  }
  // La llamada en tiempo real no pasó por el chat: Mastropiero se entera ahora y hace lo que quedó acordado.
  if (nuevos.length && turnos && piezaId) void avisarAlChat(db, { minutos, piezaId, texto, agente: r.agente, marca: informe?.marca ?? null })
  return { ...deFila(db.prepare('SELECT * FROM llamadas_vivo WHERE id = ?').get(id)), piezaId, minutos, turnos, informe: informe ? { url: informe.url, nombre: informe.nombre, paginas: informe.paginas } : null }
}

let alChat = async (db: Db, texto: string, extra: string) => {
  const { conversacionHoy, enviar } = await import('./chat/index.ts')
  await enviar(db, conversacionHoy(db).id, texto, { via: 'voz', extra })
}
export function _probarLlamadas(o: { alChat?: typeof alChat; pedirToken?: typeof pedirToken }) { if (o.alChat) alChat = o.alChat; if (o.pedirToken) pedirToken = o.pedirToken }
async function avisarAlChat(db: Db, x: { minutos: number; piezaId: number; texto: string; agente: string; marca?: string | null }) {
  const extra = `(Esto es la transcripción de una llamada en vivo con él que acaba de terminar, en tu voz; no pasó por este chat. Hacé ahora lo que quedó acordado (anotar tareas, recordatorios, gastos, ideas, mandar algo) con tus herramientas, y contestá en dos o tres líneas qué hiciste. Si no quedó nada para hacer, decilo en una línea.)\n\n${x.texto.slice(0, 30_000)}`
  try { await alChat(db, `☎ Llamada de ${x.minutos} min [#${x.piezaId}]${x.marca ? ` ${x.marca}` : ''}`, extra) } catch (e) { console.error('  llamada → chat:', e instanceof Error ? e.message : e) }
}

// ─── la llamada en tiempo real (Gemini Live) ───

export const hayVivo = () => !!process.env.GEMINI_API_KEY?.trim()
let pedirToken = async (clave: string, cuerpo: unknown): Promise<{ name?: string; error?: { message?: string } }> => {
  const r = await fetch('https://generativelanguage.googleapis.com/v1beta/auth_tokens', { method: 'POST', headers: { 'x-goog-api-key': clave, 'content-type': 'application/json' }, body: JSON.stringify(cuerpo) })
  return r.json()
}

/** Un token efímero para que el teléfono hable directo con Gemini Live (la clave queda acá). */
export async function tokenVivo(ahora = Date.now()): Promise<string> {
  const clave = process.env.GEMINI_API_KEY?.trim()
  if (!clave) throw new Error('Falta GEMINI_API_KEY en la nube: la llamada en tiempo real no está disponible')
  const r = await pedirToken(clave, { uses: 5, expireTime: new Date(ahora + 60 * 60_000).toISOString(), newSessionExpireTime: new Date(ahora + 5 * 60_000).toISOString() })
  if (!r.name) throw new Error(`Gemini no dio el token: ${r.error?.message ?? 'sin respuesta'}`)
  return r.name
}

const REGLAS_LLAMADA = `ESTO ES UNA LLAMADA DE VOZ EN VIVO. Te escucha, no te lee.
- Hablá en castellano rioplatense, natural, como por teléfono: frases cortas, una idea por vez. Nada de listas, tablas, links, markdown ni citas [#id] en voz alta.
- Si te interrumpe, dejá lo que estabas diciendo y escuchalo. Si dice «silencio», callate y esperá a que siga.
- Sus pausas cortas son para respirar: no lo apures ni completes sus frases.
- En la llamada no tenés herramientas. Lo que haya que hacer (anotar, agendar, mandar), decí que queda anotado: al cortar, la transcripción vuelve al chat y ahí lo hacés.
- Sé concreto y cálido; si no sabés algo, decilo.
${REGLA_GRABACION_LLAMADA}`

/** Las instrucciones de la llamada: las del chat de Mastropiero, lo último de Hoy, las reglas de una llamada y la actitud de su timbre. */
export async function instruccionesVivo(db: Db): Promise<string> {
  const chat = await import('./chat/index.ts')
  const cid = chat.conversacionHoy(db).id
  let base = ''
  try { const p = chat.partesMastropiero(db, '', null, cid); base = `${p.fijo}\n\n${p.momento}` } catch { base = chat.promptBreve(db) }
  const ultimos = chat.ultimosMensajes(db, cid, 16).mensajes.filter((m) => (m.rol === 'operador' || m.rol === 'asistente') && m.texto)
    .map((m) => `${m.rol === 'operador' ? 'Él' : 'Vos'}: ${String(m.texto).replace(/\s+/g, ' ').slice(0, 600)}`).join('\n')
  const { vozDe } = await import('./voces-agentes.ts')
  const { timbreDe } = await import('./timbres.ts')
  const actitud = timbreDe(vozDe(db, 'mastropiero').timbre).actitud
  return `${REGLAS_LLAMADA}${actitud ? `\n- Tu voz suena a máquina (lo eligió él): ${actitud}` : ''}\n\n${base.slice(0, 60_000)}${ultimos ? `\n\nLO ÚLTIMO DEL CHAT DE HOY (para seguir el hilo):\n${ultimos}` : ''}`
}

export type ConfigVivo = { url: string; token: string; modelo: string; voz: string; idioma: string; silencioMs: number; instrucciones: string; timbre: string; intensidad: number }
/** Todo lo que el teléfono necesita para abrir la llamada en tiempo real (o null, si la nube no tiene Gemini). */
export async function configVivo(db: Db, agente = 'mastropiero', ahora = Date.now(), o: { instrucciones?: boolean } = {}): Promise<ConfigVivo | null> {
  if (!hayVivo()) return null
  const { ajuste } = await import('./db.ts')
  const { vozDe } = await import('./voces-agentes.ts')
  const v = vozDe(db, agente === 'mastropiero' ? 'mastropiero' : agente)
  const silencio = Number(ajuste(db, 'llamada_silencio_ms'))
  return {
    url: 'wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContentConstrained',
    token: await tokenVivo(ahora),
    modelo: ajuste(db, 'llamada_modelo') || MODELO_VIVO,
    voz: vozVivoValida(v.vivo) ?? 'Charon',
    idioma: v.idioma || 'es-AR',
    silencioMs: Number.isFinite(silencio) && silencio >= 300 && silencio <= 3000 ? silencio : 1000,
    instrucciones: o.instrucciones === false ? '' : await instruccionesVivo(db),
    // Fragua #477: el teléfono le aplica el timbre a la voz de Gemini a medida que llega (src/timbres.ts, copiado allá).
    timbre: (await import('./timbres.ts')).timbreDe(v.timbre).id,
    intensidad: v.intensidad,
  }
}

/**
 * Probar una voz de Gemini Live (Fragua #458): una sesión corta que dice la frase; vuelve un WAV (PCM 16 bits, 24 kHz).
 */
export async function probarVozVivo(voz: string, texto: string, idioma = 'es-AR', timbre = 'natural', intensidad = 1): Promise<Buffer> {
  const v = vozVivoValida(voz)
  if (!v) throw new Error(`No hay una voz «${voz}» para las llamadas`)
  const clave = process.env.GEMINI_API_KEY?.trim()
  if (!clave) throw new Error('Falta GEMINI_API_KEY en la nube')
  const frase = texto.trim().slice(0, 240) || 'Hola. Así sueno en una llamada.'
  const partes: Buffer[] = []
  await new Promise<void>((listo, falla) => {
    const ws = new WebSocket(`wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent?key=${encodeURIComponent(clave)}`)
    const corte = setTimeout(() => { try { ws.close() } catch { /* ya cerrado */ } falla(new Error('Gemini no contestó a tiempo')) }, 20_000)
    ws.onopen = () => ws.send(JSON.stringify({ setup: { model: `models/${MODELO_VIVO}`, generationConfig: { responseModalities: ['AUDIO'], speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: v } }, languageCode: idioma } }, systemInstruction: { parts: [{ text: 'Repetí en voz alta, exactamente y sin agregar nada, el texto que te pasen.' }] } } }))
    ws.onmessage = async (ev) => {
      const m = JSON.parse(typeof ev.data === 'string' ? ev.data : Buffer.from(await (ev.data as Blob).arrayBuffer()).toString('utf8'))
      if (m.setupComplete) ws.send(JSON.stringify({ clientContent: { turns: [{ role: 'user', parts: [{ text: frase }] }], turnComplete: true } }))
      for (const p of m.serverContent?.modelTurn?.parts ?? []) if (p.inlineData?.data) partes.push(Buffer.from(p.inlineData.data, 'base64'))
      if (m.serverContent?.turnComplete) { clearTimeout(corte); ws.close(); listo() }
    }
    ws.onclose = (e) => { clearTimeout(corte); if (!partes.length) falla(new Error(`Gemini cortó (${e.code}${e.reason ? `: ${e.reason}` : ''})`)); else listo() }
    ws.onerror = () => { /* lo dice onclose */ }
  })
  return wavDePcm((await import('./timbre-audio.ts')).timbrarPcm(Buffer.concat(partes), 24000, timbre, intensidad), 24000)
}

/** PCM 16 bits mono → WAV. */
export function wavDePcm(pcm: Buffer, sr: number): Buffer {
  const h = Buffer.alloc(44)
  h.write('RIFF', 0); h.writeUInt32LE(36 + pcm.length, 4); h.write('WAVE', 8); h.write('fmt ', 12)
  h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22); h.writeUInt32LE(sr, 24); h.writeUInt32LE(sr * 2, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34)
  h.write('data', 36); h.writeUInt32LE(pcm.length, 40)
  return Buffer.concat([h, pcm])
}

export function hayLlamada(db: Db, id: number): boolean {
  esquema(db)
  return !!db.prepare('SELECT 1 FROM llamadas_vivo WHERE id = ?').get(id)
}

export function llamadasEntre(db: Db, desde: number, hasta: number): Llamada[] {
  esquema(db)
  return (db.prepare('SELECT * FROM llamadas_vivo WHERE inicio BETWEEN ? AND ? ORDER BY inicio').all(desde, hasta) as any[]).map(deFila)
}

/** Una marca de la grabadora: «esto importa», a esta hora. */
export function marcar(db: Db, dispositivoId: number | null, o: { en?: number; nota?: string | null } = {}, ahora = Date.now()): Marca {
  esquema(db)
  const en = Number.isFinite(o.en) && o.en! > 0 && o.en! <= ahora + 60_000 ? o.en! : ahora
  const nota = o.nota?.trim().slice(0, 300) || null
  const id = Number(db.prepare('INSERT INTO voz_marcas (dispositivo_id, en, nota) VALUES (?, ?, ?)').run(dispositivoId, en, nota).lastInsertRowid)
  return { id, en, nota }
}

export function marcasEntre(db: Db, desde: number, hasta: number): Marca[] {
  esquema(db)
  return db.prepare('SELECT id, en, nota FROM voz_marcas WHERE en BETWEEN ? AND ? ORDER BY en').all(desde, hasta) as Marca[]
}

export function borrarMarca(db: Db, id: number) {
  esquema(db)
  db.prepare('DELETE FROM voz_marcas WHERE id = ?').run(id)
}
