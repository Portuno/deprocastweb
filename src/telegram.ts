/**
 * El canal de Telegram: Mastropiero en el bolsillo. Texto, audios (Whisper) y fotos (visión) entran a la conversación
 * de Hoy y lo que contesta vuelve por acá, con formato; lo que dice solo (saludo, alertas, reportes) también, y cada
 * banda de la run llega sola con botones para marcarla. Además: comandos para lo rápido (/gasto, /nota, /bitacora,
 * /buscar), la criba y las preguntas con botones, links que entran al corpus, archivos que se cargan (un chat de
 * WhatsApp exportado, el CSV del banco) y, si querés, las respuestas también en audio.
 * Sin URL pública: el servidor le pregunta a Telegram si hay mensajes (long polling). Solo atiende a su chat
 * (TELEGRAM_CHAT_ID): a cualquier otro le dice su id y nada más.
 */
import { AsyncLocalStorage } from 'node:async_hooks'
import crypto from 'node:crypto'
import { anotarUso } from './uso.ts'
import { asegurarFuente, corregirPieza, insertar } from './corpus.ts'
import { escribaDeMemoria } from './memoria.ts'
import fs from 'node:fs'
import { ajuste, fechaLocal, fijarAjuste, type Db } from './db.ts'
import { conversacionHoy, enviar, esperarFinDeTurno, estaPensando, mensajeDeMastropiero, mensajes, ultimoMensajeId } from './chat/index.ts'
import { HERRAMIENTAS as herramientasLista } from './chat/herramientas.ts'
import { nanTranscribir, nanTranscribirDetallado } from './nan.ts'
import { vozPropia } from './voz-propia.ts'
import type { Palabra } from './voces.ts'
import type { Oida } from './voces-nota.ts'
import { arrancarRun, arranqueDeRun, conAvance, descartarRun, enCurso, listarMisiones, listarRuns, marcarSecundaria, misionesDeRun, runActual, semanaDe } from './misiones.ts'
import { aHora, progreso } from './jornada.ts'
import { ingerir } from './mastropiero.ts'
import { registrarMovimiento, resumenMes, importarCSV } from './finanzas.ts'
import { escribir } from './bitacora.ts'
import { buscarHibrido } from './semantica.ts'
import { clasificar, deshacerCaptura, PARECE_REGISTRO, registrarCaptura, type Captura } from './captura.ts'
import { comoLectura, guardarFoto, leerFotoDonde } from './chat/adjuntos.ts'
import { guardarLectura, lecturaComoTexto, leerImagen, type LecturaImagen } from './lectura-imagen.ts'
import { registrarSalud, resumenDia } from './salud.ts'
import { registrarError } from './autocritica.ts'
import { cribar, marcador, siguiente } from './criba.ts'
import { jugar, robar, type Jugada } from './mano.ts'
import { responderPregunta, siguientePregunta } from './preguntas.ts'
import { cargarYa, descartar, ejecutar } from './cargas/index.ts'
import { linksDe } from './compartido-movil.ts'
import { olvidarPaginaQueNoExiste } from './chat/herramientas.ts'
import { sintetizar } from './taller.ts'
import { brujulaDelDia, textoDeBrujula } from './brujula.ts'
import { recomendar } from './mentor.ts'
import { cuadernoComoMd, descartarLink, piezaComoMd, procesarLink } from './lector/index.ts'
import { abrirPractica, audioDeFrase, capaComoTexto, cerrarPractica, leerIdioma, listarIdiomas, marcarEnviada, marcarMensajePractica, practicaAbierta, practicasQueTocan, responderPractica, type Capa } from './idiomas.ts'
import { CALIDADES, leerTarjeta, paraRepasar, responderTarjeta, type Calidad } from './tarjetas.ts'
import { dirAdjuntos } from './chat/adjuntos.ts'
import { bucleMasViejos, cerrarBucle } from './bucles.ts'
import { responderOferta, tipoDeIndice, umbralCaptura } from './sombra.ts'
import { TIPOS } from './decisiones.ts'
import { PARECE_SUENO, destilarSueno, registrarSueno } from './suenos.ts'
import { enLaNube } from './reproceso.ts'
import path from 'node:path'

const api = (metodo: string) => `https://api.telegram.org/bot${process.env.TELEGRAM_BOT_TOKEN}/${metodo}`

/**
 * Cuánto esperar a Telegram (Fragua #466): el long polling, lo que pidió más 15 s; un envío, 20 s. Antes todo esperaba
 * 65 s, y un envío colgado con sus reintentos frenaba el turno casi cinco minutos.
 */
export const plazoTelegram = (metodo: string, cuerpo: Record<string, unknown>) => (metodo === 'getUpdates' ? (Number(cuerpo.timeout) || 0) * 1000 + 15_000 : 20_000)
let pedir = async (metodo: string, cuerpo: Record<string, unknown>): Promise<any> => {
  const r = await fetch(api(metodo), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(cuerpo), signal: AbortSignal.timeout(plazoTelegram(metodo, cuerpo)) })
  const t = await r.text()
  try { return JSON.parse(t) } catch { return { ok: false, error_code: r.status, description: `HTTP ${r.status}` } }
}
/** Para mandar un archivo (el audio de la respuesta): multipart. */
let mandarArchivo = async (metodo: string, campos: Record<string, string>, campo: string, datos: Buffer, nombre: string): Promise<any> => {
  const form = new FormData()
  for (const [k, v] of Object.entries(campos)) form.append(k, v)
  form.append(campo, new Blob([new Uint8Array(datos)]), nombre)
  const r = await fetch(api(metodo), { method: 'POST', body: form, signal: AbortSignal.timeout(120_000) })
  const t = await r.text()
  try { return JSON.parse(t) } catch { return { ok: false, error_code: r.status, description: `HTTP ${r.status}` } }
}
let bajar = async (fileId: string): Promise<{ datos: Buffer; nombre: string }> => {
  const f = await pedir('getFile', { file_id: fileId })
  if (!f.ok) throw new Error(`Telegram getFile: ${f.description}`)
  const r = await fetch(`https://api.telegram.org/file/bot${process.env.TELEGRAM_BOT_TOKEN}/${f.result.file_path}`)
  return { datos: Buffer.from(await r.arrayBuffer()), nombre: String(f.result.file_path).split('/').pop() ?? 'archivo' }
}
// Si él enseñó su voz, con el tiempo de cada palabra: hace falta para saber quién dijo cada frase (Fragua #395).
let transcribir = (db: Db, audio: Buffer, nombre: string): Promise<string | { texto: string; palabras: Palabra[] }> => (vozPropia(db) ? nanTranscribirDetallado(db, audio, nombre) : nanTranscribir(db, audio, nombre))
/** Quién habla en una nota (Fragua #205): inyectable para las pruebas. */
let separarNota = async (db: Db, texto: string, o: { palabras?: Palabra[]; oida?: Oida | null } = {}) => (await import('./tandas.ts')).vocesDeNota(db, texto, o)

/** El texto de un audio y el tiempo de cada palabra en el audio entero (los tramos de diez minutos, corridos a su lugar). */
async function transcribirConTiempos(db: Db, datos: Buffer, nombre: string, segundos: number | null): Promise<{ texto: string; palabras: Palabra[] }> {
  const palabras: Palabra[] = []
  const texto = await (await import('./audios-entrantes.ts')).transcribirPorTramos(datos, nombre, segundos, async (d, n) => {
    const r = await transcribir(db, d, n)
    if (typeof r === 'string') return r
    const desde = 600 * Number(/^t(\d{3})\./.exec(n)?.[1] ?? 0)
    for (const p of r.palabras) palabras.push({ start: p.start + desde, end: p.end + desde, word: p.word })
    return r.texto
  })
  return { texto, palabras }
}
// Una foto que no es un registro se lee entera: texto, estructura y lo ilegible (Fragua #270). Inyectable para las pruebas.
let ver = async (db: Db, imagen: Buffer, mime = 'image/jpeg'): Promise<LecturaImagen | string> => leerImagen(db, { datos: imagen, mime })
let hablar = (texto: string, voz = 'em_alex') => sintetizar(texto, voz)
/**
 * Un envío (mensaje, edición, audio, archivo) que se corta por timeout, sin red o un 5xx de Telegram se reintenta tres
 * veces, con espera creciente (1,5, 4 y 10 s), antes de darlo por perdido. Un 4xx no: el problema es el mensaje, no la red.
 */
let esperar = (ms: number) => new Promise<void>((ok) => setTimeout(ok, ms))
export const ESPERAS_REINTENTO = [1500, 4000, 10_000]
async function conReintento<T extends { ok?: boolean; error_code?: number; parameters?: { retry_after?: number } } | undefined>(metodo: string, f: () => Promise<T>): Promise<T> {
  const esperas = ESPERAS_REINTENTO
  for (let i = 0; ; i++) {
    try {
      const r = await f()
      // 429: Telegram dice cuánto esperar (retry_after); se espera eso (hasta un minuto) en vez de reintentar a ciegas.
      if (r && r.ok === false && r.error_code === 429 && i < esperas.length) {
        await esperar(Math.min(60, Math.max(1, Number(r.parameters?.retry_after) || 5)) * 1000)
        continue
      }
      if (!(r && r.ok === false && (r.error_code ?? 0) >= 500) || i === esperas.length) return r
    } catch (e) {
      if (i === esperas.length) { console.error(`  telegram: ${metodo} no salió tras ${i + 1} intentos: ${e instanceof Error ? e.message : e}`); throw e }
    }
    await esperar(esperas[i])
  }
}
const enviar_ = (metodo: string, cuerpo: Record<string, unknown>) => conReintento(metodo, () => pedir(metodo, cuerpo))
const enviarArchivo = (metodo: string, campos: Record<string, string>, campo: string, datos: Buffer, nombre: string) => conReintento(metodo, () => mandarArchivo(metodo, campos, campo, datos, nombre))

export function _probarTelegram(o: { pedir?: typeof pedir; bajar?: typeof bajar; transcribir?: typeof transcribir; ver?: typeof ver; mandarArchivo?: typeof mandarArchivo; hablar?: typeof hablar; esperar?: typeof esperar; separarNota?: typeof separarNota }) {
  if (o.separarNota) separarNota = o.separarNota
  if (o.esperar) esperar = o.esperar
  if (o.pedir) pedir = o.pedir
  if (o.bajar) bajar = o.bajar
  if (o.transcribir) transcribir = o.transcribir
  if (o.ver) ver = o.ver
  if (o.mandarArchivo) mandarArchivo = o.mandarArchivo
  if (o.hablar) hablar = o.hablar
}

export const telegramConfigurado = () => !!process.env.TELEGRAM_BOT_TOKEN
/**
 * Un bot, un dueño: si dos instancias (la compu y la nube) escuchan el mismo bot, las dos contestan lo mismo.
 * En la nube (MASTRO_NUBE=1) Telegram está apagado salvo MASTRO_TELEGRAM=1; en la compu, MASTRO_TELEGRAM=0 lo apaga.
 */
export const telegramActivo = () => telegramConfigurado() && (process.env.MASTRO_TELEGRAM != null ? process.env.MASTRO_TELEGRAM !== '0' : process.env.MASTRO_NUBE !== '1')
const suChat = () => process.env.TELEGRAM_CHAT_ID?.trim() || null

const estado = { escuchando: false, ultimoMensaje: null as number | null, ultimoError: null as string | null }
export const estadoTelegram = () => ({ configurado: telegramConfigurado(), chat: !!suChat(), ...estado })

// ─── formato ────────────────────────────────────────────────────────────

/** Markdown de Mastropiero → el HTML que entiende Telegram (negritas, cursivas, código, links, títulos, viñetas). */
export function aHtml(md: string): string {
  let s = md.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  s = s.replace(/```[a-z]*\n?([\s\S]*?)```/g, (_, c) => `<pre>${c}</pre>`)
  s = s.replace(/`([^`\n]+)`/g, '<code>$1</code>')
  s = s.replace(/\*\*([^*\n]+)\*\*/g, '<b>$1</b>')
  s = s.replace(/(^|[\s(])\*([^*\n]+)\*(?=[\s).,;:!?]|$)/gm, '$1<i>$2</i>')
  s = s.replace(/(^|[\s(])_([^_\n]+)_(?=[\s).,;:!?]|$)/gm, '$1<i>$2</i>')
  s = s.replace(/\[([^\]\n]+)\]\((https?:\/\/[^)\s]+)\)/g, '<a href="$2">$1</a>')
  s = s.replace(/^#{1,6}\s+(.+)$/gm, '<b>$1</b>')
  s = s.replace(/^(\s*)[-*] /gm, '$1• ')
  return s
}
const sinMarcas = (md: string) => md.replace(/\[#\d+\]/g, '').replace(/[*_`#]+/g, '').replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')

/** Corta en pedazos de hasta ~3.500 caracteres por párrafos (el límite de Telegram es 4.096, y el HTML suma). */
function pedazos(texto: string, max = 3500): string[] {
  const out: string[] = []
  let actual = ''
  for (const p of texto.split(/\n{2,}/)) {
    if ((actual + '\n\n' + p).length > max && actual) { out.push(actual); actual = '' }
    actual = actual ? `${actual}\n\n${p}` : p
    while (actual.length > max) { out.push(actual.slice(0, max)); actual = actual.slice(max) }
  }
  if (actual.trim()) out.push(actual)
  return out
}

export type Botones = { texto: string; dato: string }[][]

/**
 * El canal (plan v35): lo que entra por WhatsApp se atiende con este mismo cerebro (sueños, registros, notas de voz,
 * links, prácticas, botones). Mientras se atiende un mensaje de otro canal, decir, bajar un archivo, «escribiendo» y el
 * audio van por ese canal; fuera de eso, todo sigue yendo por Telegram.
 */
export type Canal = {
  nombre: string
  decir: (texto: string, botones?: Botones) => Promise<number | null>
  bajar: (id: string) => Promise<{ datos: Buffer; nombre: string }>
  escribiendo?: () => Promise<unknown>
  audio?: (datos: Buffer, titulo: string, texto?: string) => Promise<boolean>
  archivo?: (datos: Buffer, nombre: string) => Promise<unknown>
  /** Avisa que el mensaje ya quedó en la charla (la cola del canal puede seguir con el próximo sin esperar la respuesta). */
  entregado?: () => void
  /** Cómo escribir en este canal (va al prompt sin cambiar el tipo de turno). */
  estilo?: string
}
const canalActual = new AsyncLocalStorage<Canal>()
export const conCanal = <T>(c: Canal, f: () => Promise<T>): Promise<T> => canalActual.run(c, f)
const otroCanal = () => canalActual.getStore() ?? null
/** Marca que el turno vino por Telegram (para mandarle archivos por el mismo canal). */
const turnoTelegram = new AsyncLocalStorage<true>()
/** Por dónde llegó el turno (Fragua #415): WhatsApp o Telegram, o null si vino de la pantalla (web o el teléfono). */
export const superficieDelTurno = (): string | null => otroCanal()?.nombre ?? (turnoTelegram.getStore() ? 'Telegram' : null)
/**
 * Un archivo (un PDF que armó, por ejemplo) por el canal del turno: WhatsApp o Telegram. Devuelve por dónde salió, o
 * null si el turno vino de la pantalla (ahí lo ve como archivo en el chat).
 */
export async function mandarArchivoAlCanal(datos: Buffer, nombre: string): Promise<string | null> {
  const c = otroCanal()
  if (c?.archivo) { await c.archivo(datos, nombre); return c.nombre }
  if (turnoTelegram.getStore() && telegramActivo() && suChat()) { await enviarArchivo('sendDocument', { chat_id: suChat()! }, 'document', datos, nombre); return 'Telegram' }
  return null
}
const nombreCanal = () => otroCanal()?.nombre ?? 'Telegram'
const bajarDe = (id: string) => otroCanal()?.bajar(id) ?? bajar(id)
const escribiendo = () => (otroCanal() ? otroCanal()!.escribiendo?.() ?? Promise.resolve() : pedir('sendChatAction', { chat_id: suChat(), action: 'typing' }))
const teclado = (b?: Botones) => (b ? { reply_markup: { inline_keyboard: b.map((f) => f.map((x) => ({ text: x.texto, callback_data: x.dato }))) } } : {})

/** Lo último que se mandó (texto → cuándo): el mismo mensaje largo dos veces en 2 minutos no sale dos veces. */
const recientes = new Map<string, number>()
function repetido(texto: string, ahora = Date.now()): boolean {
  if (texto.length < 40) return false // «Anotado. ✓» puede repetirse
  for (const [k, t] of recientes) if (ahora - t > 120_000) recientes.delete(k)
  if (recientes.has(texto)) return true
  recientes.set(texto, ahora)
  return false
}

/** Manda un texto a su chat, con formato y botones opcionales. Devuelve el id del último mensaje. */
export async function decir(texto: string, botones?: Botones): Promise<number | null> {
  const c = otroCanal()
  if (c) return texto.trim() ? c.decir(texto.replace(/\[#\d+\]/g, '').trim(), botones) : null
  const chat = suChat()
  if (!telegramActivo() || !chat || !texto.trim()) return null
  if (!botones && repetido(texto.trim())) return null
  const partes = pedazos(texto.replace(/\[#\d+\]/g, '').trim())
  let id: number | null = null
  for (const [i, p] of partes.entries()) {
    const extra = i === partes.length - 1 ? teclado(botones) : {}
    try {
      let r = await enviar_('sendMessage', { chat_id: chat, text: aHtml(p), parse_mode: 'HTML', disable_web_page_preview: true, ...extra })
      if (r && r.ok === false) r = await enviar_('sendMessage', { chat_id: chat, text: sinMarcas(p), ...extra }) // HTML que no le gustó: va plano
      id = r?.result?.message_id ?? id
    } catch {
      // Telegram no contestó ni con los reintentos (Fragua #466): el turno sigue, y lo que no salió queda guardado para
      // mandarlo cuando Telegram vuelva, con un aviso. (El detalle ya quedó en el registro de errores.)
      guardarSinEntregar(partes.slice(i))
      return id
    }
  }
  if (sinEntregar.length) void entregarPendientes()
  return id
}

/** Lo que no salió por un corte de Telegram (hasta 20 pedazos, de las últimas 12 horas): sale cuando vuelve. */
const sinEntregar: { texto: string; en: number }[] = []
let entregando = false
function guardarSinEntregar(partes: string[], ahora = Date.now()) {
  sinEntregar.push(...partes.map((texto) => ({ texto, en: ahora })))
  sinEntregar.splice(0, Math.max(0, sinEntregar.length - 20))
}
export const pendientesTelegram = () => sinEntregar.length
/** Manda lo que quedó sin entregar, con un aviso al principio. Si vuelve a fallar, queda para la próxima. */
export async function entregarPendientes(ahora = Date.now()): Promise<number> {
  if (entregando || otroCanal()) return 0
  const vigentes = sinEntregar.filter((x) => ahora - x.en < 12 * 3_600_000)
  sinEntregar.length = 0
  if (!vigentes.length) return 0
  entregando = true
  try {
    const chat = suChat()
    if (!chat) return 0
    const aviso = `⚠ ${vigentes.length === 1 ? 'Esto no te llegó' : `Estos ${vigentes.length} mensajes no te llegaron`} por un corte de Telegram:`
    for (const [i, x] of [{ texto: aviso, en: ahora }, ...vigentes].entries()) {
      try {
        let r = await enviar_('sendMessage', { chat_id: chat, text: aHtml(x.texto), parse_mode: 'HTML', disable_web_page_preview: true })
        if (r && r.ok === false) r = await enviar_('sendMessage', { chat_id: chat, text: sinMarcas(x.texto) })
      } catch {
        guardarSinEntregar(vigentes.slice(Math.max(0, i - 1)).map((v) => v.texto), ahora)
        return 0
      }
    }
    return vigentes.length
  } finally {
    entregando = false
  }
}

/** Manda un audio (mp3) a su chat, con un texto corto debajo. */
export async function mandarAudio(datos: Buffer, titulo: string, texto?: string): Promise<boolean> {
  const c = otroCanal()
  if (c) return c.audio ? c.audio(datos, titulo, texto) : false
  const chat = suChat()
  if (!telegramActivo() || !chat) return false
  const r = await enviarArchivo('sendAudio', { chat_id: chat, title: titulo, ...(texto ? { caption: texto.slice(0, 1000) } : {}) }, 'audio', datos, 'mastropiero.mp3')
  return !!r?.ok
}

async function editar(mensajeId: number, texto: string, botones?: Botones) {
  if (otroCanal()) return void (await decir(texto, botones)) // otro canal: no se edita, se manda de nuevo
  const r = await enviar_('editMessageText', { chat_id: suChat(), message_id: mensajeId, text: aHtml(texto), parse_mode: 'HTML', disable_web_page_preview: true, ...teclado(botones) })
  if (r && r.ok === false) await decir(texto, botones)
}

// ─── captura: fotos y textos que se registran solos ──────────────────────

/** mensaje de Telegram → lo que se registró, para que responder «a ese mensaje» lo corrija. */
const capturasEnviadas = new Map<number, { tabla: string; id: number | string; texto: string; foto: string | null }>()
const LETRA: Record<string, string> = { salud: 's', movimientos: 'm', practicas: 'p' }
const TABLA: Record<string, string> = { s: 'salud', m: 'movimientos', p: 'practicas' }

/** Si lo clasificado es un registro, lo anota y contesta con una línea (y ↩ para deshacer). false = no era un registro. */
async function registrarYContar(db: Db, c: Captura | null, o: { foto?: string | null; texto: string; umbral?: number }): Promise<boolean> {
  // El umbral sigue a cuánto acierta la captura (modo sombra): si viene errando, pide más confianza.
  if (!c || c.tipo === 'otro' || c.confianza < (o.umbral ?? umbralCaptura(db))) return false
  const r = registrarCaptura(db, c, { foto: o.foto, fuente: 'telegram' })
  if (!r) return false
  const id = await decir(`${r.resumen}\n_Respondé a este mensaje para corregir._`, [[{ texto: '↩ Deshacer', dato: `x:${LETRA[r.tabla]}:${r.id}` }]])
  if (id) capturasEnviadas.set(id, { tabla: r.tabla, id: r.id, texto: o.texto, foto: o.foto ?? null })
  return true
}

/** Su corrección a un registro: se borra el anterior y se vuelve a clasificar con lo que dijo (y la foto, si había). */
async function corregirCaptura(db: Db, previa: { tabla: string; id: number | string; texto: string; foto: string | null }, correccion: string) {
  deshacerCaptura(db, previa.tabla, previa.id, 'editada')
  const imagen = previa.foto ? (await leerFotoDonde(db, previa.foto)) ?? undefined : undefined
  const texto = `${previa.texto}\nCorrección del jugador (manda sobre lo anterior): ${correccion}`.trim()
  const c = await clasificar(db, { imagen, texto }).catch(() => null)
  if (!(await registrarYContar(db, c, { foto: previa.foto, texto, umbral: 0.4 }))) await decir('Lo borré, pero no entendí la corrección. Mandámelo de nuevo como querés que quede.')
}

/** A la mañana: ¿cuánto dormiste?, con botones (si ya lo anotó, nada). */
export async function preguntarSueno(db: Db, ahora = Date.now()) {
  if (!telegramActivo() || !suChat() || resumenDia(db, fechaLocal(ahora)).sueno?.horas != null) return
  await decir('😴 ¿Cuánto dormiste anoche?', [
    [{ texto: '≤5 h', dato: 'z:h:5' }, { texto: '6 h', dato: 'z:h:6' }, { texto: '7 h', dato: 'z:h:7' }, { texto: '8 h', dato: 'z:h:8' }, { texto: '9+ h', dato: 'z:h:9' }],
    [{ texto: '😩 Mal', dato: 'z:c:1' }, { texto: '🙂 Bien', dato: 'z:c:2' }, { texto: '💪 Muy bien', dato: 'z:c:3' }],
  ])
}

// ─── links: leer, guardar y bajar en .md ─────────────────────────────────

type LinkGuardado = { piezaId: number; titulo: string; linea: string }

/** Lee y guarda un link, sin preguntarle nada (Fragua #515). La línea dice qué quedó; quien llama la manda. null = no se pudo. */
async function guardarLinkTelegram(db: Db, url: string, nota: string): Promise<LinkGuardado | null> {
  try {
    await olvidarPaginaQueNoExiste(url) // la manda él: se vuelve a probar (Fragua #509)
    const canal = canalActual.getStore()
    const r = await procesarLink(db, url, {
      nota,
      alTerminar: (x) => { const avisar = () => decir(`🕸 Rastreé ${x.paginas} página${x.paginas === 1 ? '' : 's'} de «${x.titulo}»: están juntas en un cuaderno.`, [[{ texto: '📄 MD del cuaderno', dato: `md:c:${x.cuadernoId}` }]]); void (canal ? conCanal(canal, avisar) : avisar()).catch(() => {}) },
    })
    const titulo = String((db.prepare('SELECT titulo FROM corpus WHERE id = ?').get(r.piezaId) as { titulo?: string } | undefined)?.titulo ?? url)
    const l = r.lectura
    if (!l) return { piezaId: r.piezaId, titulo, linea: `📄 «${titulo}» ya estaba en tu corpus.` }
    return {
      piezaId: r.piezaId, titulo,
      linea: `📄 En tu corpus: «${titulo}»${l.palabras ? ` (${l.palabras.toLocaleString('es-AR')} palabras)` : ''}.${l.aviso ? ` _${l.aviso}_` : ''}${r.rastreando ? ' 🕸 Es un sitio con índice: rastreo hasta 20 páginas y te aviso.' : ''}`,
    }
  } catch {
    return null
  }
}

/** Lo que entró solo al corpus queda dicho en la charla (si después pregunta por eso, el modelo lo ve), sin armar un turno. */
function anotarEnCharla(db: Db, texto: string) {
  const cid = conversacionHoy(db).id
  if (mensajeDeMastropiero(db, cid, texto, { canales: false, urgente: true })) yaDichos.add(ultimoMensajeId(db, cid))
}

/** Los links que mandó solos (sin nada escrito): todos al corpus, una sola respuesta con una línea por link. */
async function guardarLinksSolos(db: Db, links: string[]) {
  const hechos: { link: string; g: LinkGuardado | null }[] = []
  for (const link of links) hechos.push({ link, g: await guardarLinkTelegram(db, link, '') })
  const lineas = hechos.map(({ link, g }) => g?.linea ?? `✗ No pude guardar ${link}`)
  const buenos = hechos.filter((x) => x.g)
  if (buenos.length) anotarEnCharla(db, `Lo que mandaste por ${nombreCanal()} ya está en tu corpus: ${buenos.map(({ g }) => `«${g!.titulo}» [#${g!.piezaId}]`).join(', ')}.`)
  return decir(lineas.join('\n'), hechos.length === 1 && buenos.length ? [[{ texto: '📄 MD', dato: `md:p:${buenos[0].g!.piezaId}` }]] : undefined)
}

// ─── la run ─────────────────────────────────────────────────────────────

const botonesBanda = (id: number): Botones => [[{ texto: '✓ Hecha', dato: `m:${id}:hecha` }, { texto: '◐ A medias', dato: `m:${id}:parcial` }, { texto: '✗ No', dato: `m:${id}:no` }]]

/** La banda que toca ahora, con botones para marcarla. */
async function bandaActual(db: Db) {
  const v = enCurso(db)
  if (!v) {
    const prop = listarRuns(db, { fecha: fechaLocal(), estados: ['propuesta'] })[0]
    if (prop) return decir(`No hay una run en curso. Tenés una propuesta para hoy: **${prop.inicio}–${prop.fin}**, ${misionesDeRun(db, prop.id).length} bandas.`, [[{ texto: '▶ Arrancarla', dato: `r:${prop.id}:arrancar` }]])
    return decir('No hay una run en curso. Pedime una («armame una run de dos horas para…»).')
  }
  // Nunca por adelantado (Fragua #290): entre bandas, solo a qué hora sale la próxima, no qué es.
  if (!v.actual) return decir(`Run ${v.run.inicio}–${v.run.fin}: estás entre bandas.${v.siguientes[0] ? ` La próxima sale a las ${aHora(aMinutos(v.siguientes[0].inicio!) - 1)}.` : ''}`)
  return decir(`**${v.actual.inicio}–${v.actual.fin} · ${v.actual.titulo}**${v.actual.detalle ? `\n${v.actual.detalle}` : ''}\nTe quedan ${v.restan} min.`, botonesBanda(v.actual.id))
}

/** El arranque de la run (Fragua #290): lo dice una vez por Telegram, WhatsApp y Hoy, con botones si hay que decidir. */
async function arranqueDeLaRun(db: Db, ahora: number) {
  const a = arranqueDeRun(db, ahora)
  if (!a) return
  const botones: Botones | undefined = a.tipo === 'tarde'
    ? [[{ texto: '▶ Correrla a ahora', dato: `r:${a.run.id}:arrancar` }, { texto: '⏭ Desde la de ahora', dato: `r:${a.run.id}:desde` }], [{ texto: '✕ Descartarla', dato: `r:${a.run.id}:descartar` }]]
    : a.tipo === 'sin_arrancar' ? [[{ texto: '▶ Arrancarla', dato: `r:${a.run.id}:desde` }]] : undefined
  try { if (telegramActivo() && suChat()) await decir(a.texto, botones) } catch { /* sin Telegram */ }
  try { await (await import('./whatsapp.ts')).decirPorWhatsapp(db, a.texto, ahora, botones) } catch { /* sin WhatsApp */ }
  mensajeDeMastropiero(db, conversacionHoy(db).id, a.tipo === 'arranco' ? a.texto : `${a.texto} (Decime «correla», «desde ahora» o «descartala».)`)
}

/** Cada minuto: si arrancó una banda nueva, se la manda sola (con botones). */
export async function latidoTelegram(db: Db) {
  if (!telegramConfigurado() || !suChat()) return
  // La práctica de idioma ya no se abre sola (Fragua #199): con /idioma, cuando él quiere.
  if ((await import('./aprender.ts')).aprenderEnChat(db)) await practicasProgramadas(db)
  await avisoBucles(db).catch((e) => console.error('[telegram] bucles:', e instanceof Error ? e.message : e))
  // Las bandas de la run ya no salen de acá: las manda avisarBandas, un minuto antes y por todos sus canales (Fragua #182).
}

const aMinutos = (hhmm: string) => { const [h, m] = hhmm.split(':').map(Number); return h * 60 + (m || 0) }
/**
 * Cada banda de la run en curso, sola y un minuto antes de su hora (Fragua #182): por Telegram y por WhatsApp (si su
 * ventana está abierta), con sus botones (hecha / a medias / no) y numerada dentro de la run (#1, #2…). Queda marcada
 * como enviada (no se repite, ni tras un reinicio); si falla, se reintenta cada minuto y al tercer fallo se avisa.
 */
export async function avisarBandas(db: Db, ahora = Date.now()): Promise<number> {
  if (ajuste(db, 'telegram_bandas') === '0') return 0
  // Fragua #290: la run propuesta de hoy arranca sola un minuto antes de su primera banda; si ya pasó, pregunta una vez.
  await arranqueDeLaRun(db, ahora)
  const run = runActual(db, ahora)
  if (!run || run.estado !== 'en_curso' || run.fecha !== fechaLocal(ahora)) return 0
  const d = new Date(ahora)
  const min = d.getHours() * 60 + d.getMinutes()
  const ms = misionesDeRun(db, run.id).filter((m) => m.inicio && m.fin).sort((a, b) => aMinutos(a.inicio!) - aMinutos(b.inicio!))
  // De a una (Fragua #290): si dos quedaron a tiro (una que falló y la siguiente), sale solo la más nueva; la vieja no
  // se manda tarde ni en bloque.
  const aTiro = ms.filter((m) => (m.estado === 'activa' || m.estado === 'sugerida') && min >= aMinutos(m.inicio!) - 1 && min < aMinutos(m.fin!))
    .filter((m) => !(db.prepare('SELECT avisada_en FROM misiones WHERE id = ?').get(m.id) as { avisada_en: number | null }).avisada_en)
  for (const viejo of aTiro.slice(0, -1)) db.prepare('UPDATE misiones SET avisada_en = ? WHERE id = ?').run(ahora, viejo.id)
  let mandadas = 0
  for (const m of aTiro.slice(-1)) {
    const i = ms.indexOf(m)
    const fila = db.prepare('SELECT avisada_en, avisos_fallidos FROM misiones WHERE id = ?').get(m.id) as { avisada_en: number | null; avisos_fallidos: number }
    // Nunca por adelantado: ni siquiera el título de la que sigue.
    const texto = `**#${i + 1} · ${m.inicio}–${m.fin} · ${m.titulo}**${m.detalle ? `\n${m.detalle}` : ''}`
    const fallas: string[] = []
    let llego = false
    if (telegramActivo() && suChat()) {
      try { if ((await decir(texto, botonesBanda(m.id))) != null) llego = true } catch (e) { fallas.push(`Telegram: ${e instanceof Error ? e.message : e}`) }
    }
    try { if (await (await import('./whatsapp.ts')).decirPorWhatsapp(db, texto, ahora, botonesBanda(m.id))) llego = true } catch (e) { fallas.push(`WhatsApp: ${e instanceof Error ? e.message : e}`) }
    if (llego) {
      db.prepare('UPDATE misiones SET avisada_en = ? WHERE id = ?').run(ahora, m.id)
      mandadas++
    } else if (fallas.length) {
      const n = fila.avisos_fallidos + 1
      db.prepare('UPDATE misiones SET avisos_fallidos = ? WHERE id = ?').run(n, m.id)
      // Al tercer intento se da por perdida y se avisa (por donde se pueda), en vez de callarse.
      if (n >= 3) {
        db.prepare('UPDATE misiones SET avisada_en = ? WHERE id = ?').run(ahora, m.id)
        const aviso = `No pude mandarte la banda #${i + 1} (${m.inicio} ${m.titulo}): ${fallas.join(' · ')}`
        try { await decir(aviso) } catch { /* sin Telegram */ }
        try { await (await import('./whatsapp.ts')).decirPorWhatsapp(db, aviso, ahora) } catch { /* sin WhatsApp */ }
        mensajeDeMastropiero(db, conversacionHoy(db).id, aviso)
      }
    }
  }
  return mandadas
}

// ─── idiomas y tarjetas ─────────────────────────────────────────────────

const botonTerminar = (id: number): Botones => [[{ texto: '✋ Terminar', dato: `id:${id}:fin` }]]

/** El audio de unas frases en su idioma (si kokoro tiene voz), para escucharlas y repetirlas en voz alta. */
async function mandarFrasesEnAudio(codigo: string, titulo: string, texto: string) {
  try {
    const url = await audioDeFrase(texto, codigo, dirAdjuntos())
    if (url) await mandarAudio(fs.readFileSync(path.join(dirAdjuntos(), path.basename(url))), titulo)
  } catch { /* sin voz: queda el texto */ }
}

/** Abre una práctica: el tema, las palabras de hoy y la pregunta, todo con cómo se lee, cómo suena y qué quiere decir; y en audio. */
async function abrirPracticaTelegram(db: Db, id: number) {
  const i = leerIdioma(db, id)
  if (!i) return decir('No encontré ese idioma.')
  const { sesion } = await abrirPractica(db, id)
  const p = sesion.paquete
  const mensajeId = await decir([
    `🗣 **${i.nombre}** · práctica · ${p.tema}`,
    p.palabras.length ? `**Palabras de hoy**\n${p.palabras.map((c) => `• ${capaComoTexto(c).replace(/\n/g, ' — ')}`).join('\n')}` : '',
    capaComoTexto(p.pregunta, { negrita: true }),
    p.sugeridas.length ? `_Podés contestar, por ejemplo:_\n${p.sugeridas.map((c) => `• ${capaComoTexto(c).replace(/\n/g, ' — ')}`).join('\n')}` : '',
    '_Contestá por audio (mejor: hablar desde el día uno) o escribiendo._',
  ].filter(Boolean).join('\n\n'), botonTerminar(id))
  marcarMensajePractica(db, id, mensajeId)
  await mandarFrasesEnAudio(i.codigo, `${i.nombre} · escuchá`, p.pregunta.texto)
}

/** Lo que contestó en la práctica: la devolución (correcciones, lo que le faltó, la charla sigue), con sus capas. */
async function responderPracticaTelegram(db: Db, id: number, r: { texto?: string; audio?: Buffer; nombreAudio?: string; segundos?: number | null }) {
  const i = leerIdioma(db, id)!
  let d
  try { d = await responderPractica(db, id, r) } catch (e) { return decir(e instanceof Error ? e.message : String(e)) }
  const linea = (c: Capa) => capaComoTexto(c).replace(/\n/g, ' — ')
  const texto = [
    d.transcripcion ? `🎙 _${d.transcripcion}_` : '',
    d.correcciones.length ? d.correcciones.map((c: any) => `✗ ${c.dijo}\n✓ **${linea(c.natural)}**${c.por_que ? `\n   _${c.por_que}_` : ''}`).join('\n') : '',
    d.nuevas.length ? `🃏 **Te faltó**${d.tarjetasNuevas ? ` (${d.tarjetasNuevas} a tus tarjetas)` : ''}\n${d.nuevas.map((c) => `• ${linea(c)}`).join('\n')}` : '',
    d.animo ? `💪 ${d.animo}` : '',
    d.respuesta ? capaComoTexto(d.respuesta) : '',
    d.pregunta ? capaComoTexto(d.pregunta, { negrita: true }) : '',
  ].filter(Boolean).join('\n\n')
  const mensajeId = await decir(texto, botonTerminar(id))
  marcarMensajePractica(db, id, mensajeId)
  const oir = [d.respuesta?.texto, d.pregunta?.texto, ...d.nuevas.map((c) => c.texto)].filter(Boolean).join('. ')
  if (oir) await mandarFrasesEnAudio(i.codigo, `${i.nombre} · repetí en voz alta`, oir)
}

const sinTildes = (t: string) => t.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim()

/** /idioma [nombre]: abre la práctica ya (si tiene uno solo, ese; si no, botones). /idioma fin la cierra. */
async function comandoIdioma(db: Db, resto: string) {
  if (/^(fin|terminar|listo|basta)$/i.test(resto)) {
    const p = practicaAbierta(db)
    if (p) cerrarPractica(db, p.aprendizajeId)
    return decir(p ? `✋ Cerramos la práctica de ${p.nombre.toLowerCase()}.` : 'No hay ninguna práctica abierta.')
  }
  const xs = listarIdiomas(db)
  if (!xs.length) return decir('Todavía no estás aprendiendo ningún idioma. Arrancá uno en Aprender → Idiomas (con tu por qué: es lo que te va a sostener).')
  const b = sinTildes(resto)
  const elegido = b ? xs.find((i) => i.codigo === b || sinTildes(i.nombre).startsWith(b)) : xs.length === 1 ? xs[0] : null
  if (elegido) return abrirPracticaTelegram(db, elegido.aprendizajeId)
  return decir('¿Cuál practicamos?', [xs.map((i) => ({ texto: i.nombre, dato: `id:${i.aprendizajeId}:abrir` }))])
}

const nombreDeMazo = (db: Db, mazo: string) => mazo.startsWith('idioma:') ? leerIdioma(db, Number(mazo.slice(7)))?.nombre ?? 'Idioma' : mazo === 'consumido' ? 'Lo que miraste' : mazo
const NOMBRE_CALIDAD: Record<Calidad, string> = { otra: '↺ Otra vez', dificil: '😓 Difícil', bien: '🙂 Bien', facil: '😎 Fácil' }

/** La próxima tarjeta que toca: primero solo el frente (recordar, no reconocer). */
async function mandarTarjeta(db: Db, mensajeId?: number) {
  const ts = paraRepasar(db, { limite: 200 })
  if (!ts.length) {
    const t = '🃏 No te queda ninguna tarjeta para hoy. ✓'
    return mensajeId ? editar(mensajeId, t) : decir(t)
  }
  const t = ts[0]
  const texto = `🃏 **${nombreDeMazo(db, t.mazo)}** · ${ts.length === 200 ? '200+' : ts.length} para hoy\n\n${t.frente}\n\n_Pensalo (o decilo en voz alta) y después mirá._`
  const botones: Botones = [[{ texto: '👀 Ver', dato: `tj:${t.id}:ver` }]]
  return mensajeId ? editar(mensajeId, texto, botones) : decir(texto, botones)
}

/** Si a algún idioma ya le toca su práctica de hoy, se la abre sola (una vez por día). */
let abriendoPracticas = false
async function practicasProgramadas(db: Db) {
  if (abriendoPracticas) return
  abriendoPracticas = true
  try {
    for (const i of practicasQueTocan(db)) {
      marcarEnviada(db, i.aprendizajeId) // antes: si el modelo falla, no se reintenta cada minuto
      await abrirPracticaTelegram(db, i.aprendizajeId).catch((e) => console.error(`[telegram] práctica de ${i.nombre}:`, e instanceof Error ? e.message : e))
    }
  } finally { abriendoPracticas = false }
}

// ─── sueños ─────────────────────────────────────────────────────────────

let esperandoSueno = 0
async function guardarSuenoTelegram(db: Db, x: { texto?: string; audio?: Buffer; nombreAudio?: string }) {
  esperandoSueno = 0
  try {
    const s = await registrarSueno(db, { ...x, origen: 'telegram' })
    await decir(`🌙 Guardé tu sueño del ${s.fecha.slice(8, 10)}/${s.fecha.slice(5, 7)}.${enLaNube() ? ' Lo leo y te cuento qué veo.' : ''}`)
    if (!enLaNube()) return
    const d = (await destilarSueno(db, s.id)).destilado
    if (d) await decir([`🌙 **${d.titulo}**`, d.simbolos.length ? `Símbolos: ${d.simbolos.join(', ')}` : '', d.emociones.length ? `Se sentía: ${d.emociones.join(', ')}` : '', d.fuente ? `Parece ${d.fuente}${d.por_que_fuente ? `: ${d.por_que_fuente}` : ''}` : '', d.cruce ? `_Con tu día anterior:_ ${d.cruce}` : ''].filter(Boolean).join('\n'))
  } catch (e) { await decir(e instanceof Error ? e.message : String(e)) }
}

// ─── lo que sigue volviendo ─────────────────────────────────────────────

/** Los domingos (desde las 11): los tres bucles abiertos más viejos, cada uno con sus tres finales. Una vez por semana. */
async function avisoBucles(db: Db, ahora = Date.now()) {
  const d = new Date(ahora)
  if (d.getDay() !== 0 || d.getHours() < 11 || ajuste(db, 'telegram_bucles') === '0' || (await import('./silencio.ts')).hablaPoco(db)) return
  const semana = semanaDe(ahora)
  if (ajuste(db, 'bucles_aviso') === semana) return
  fijarAjuste(db, 'bucles_aviso', semana)
  const bs = bucleMasViejos(db, 3, ahora)
  if (!bs.length) return
  await decir(`🔁 **Lo que sigue volviendo**\nTres cosas abiertas hace rato. Cada una se termina de una de tres formas: hacerla ya, agendarla o soltarla.\n\n${bs.map((b, i) => `${i + 1}. ${b.texto}\n   _volvió ${b.veces} ${b.veces === 1 ? 'vez' : 'veces'}${b.primera ? `, desde el ${b.primera.slice(8, 10)}/${b.primera.slice(5, 7)}` : ''}_`).join('\n')}`,
    bs.map((b, i) => [{ texto: `${i + 1} ✓ Hoy`, dato: `b:${b.id}:ya` }, { texto: '📅 Mañana', dato: `b:${b.id}:manana` }, { texto: '🗑 Soltar', dato: `b:${b.id}:soltar` }]))
}

// ─── conversar ──────────────────────────────────────────────────────────

/** Lo que dice él → la conversación de Hoy → la respuesta de Mastropiero vuelve por Telegram (y en audio, si quiere). */
/** Lo que dice un audio sin mayúsculas, tildes, puntuación ni espacios de más: el mismo audio reenviado da lo mismo. */
export const textoDeVozNormal = (t: string) => t.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim()

/** Una nota que ya estaba (por su huella; o, en las viejas sin huella, por el mismo comienzo y un largo parecido). */
function notaQueYaEstaba(db: Db, normal: string, huella: string): { id: number; fecha: string | null } | null {
  const exacta = db.prepare(`SELECT id, fecha FROM corpus WHERE fuente = 'voz' AND json_extract(meta, '$.huella') = ?`).get(huella) as { id: number; fecha: string | null } | undefined
  if (exacta) return exacta
  const inicio = normal.slice(0, 400)
  const viejas = db.prepare(`SELECT id, fecha, contenido FROM corpus WHERE fuente = 'voz' AND json_extract(meta, '$.huella') IS NULL AND length(contenido) BETWEEN ? AND ?`)
    .all(Math.floor(normal.length * 0.8), Math.ceil(normal.length * 1.3)) as { id: number; fecha: string | null; contenido: string }[]
  for (const v of viejas) {
    const n = textoDeVozNormal(v.contenido)
    if (n.slice(0, 400) === inicio && Math.abs(n.length - normal.length) <= normal.length * 0.1) return { id: v.id, fecha: v.fecha }
  }
  return null
}

/**
 * Una nota guardada cortada que esta nueva completa (Fragua #333): empieza igual, es más corta, y todo lo suyo (menos
 * la última palabra, que pudo quedar a la mitad: «a la má») está al comienzo de la nueva. Mira las del último año.
 */
function notaCortadaQueCompleta(db: Db, normal: string, ahora = Date.now()): { id: number; fecha: string | null } | null {
  if (normal.length < 200) return null
  const viejas = db.prepare(`SELECT id, fecha, contenido FROM corpus WHERE fuente = 'voz' AND creado_en >= ? AND length(contenido) < ? AND estado != 'retirada' ORDER BY id DESC LIMIT 300`)
    .all(ahora - 365 * 86_400_000, Math.ceil(normal.length * 1.2)) as { id: number; fecha: string | null; contenido: string }[]
  for (const v of viejas) {
    // Una que termina con su punto está entera: la nueva que la repite y sigue es otra nota, no la misma completa.
    if (/[.!?…»")\]]\s*$/.test(v.contenido)) continue
    const n = textoDeVozNormal(v.contenido.replace(/^\[[^\]]+\]\s*/gm, ''))
    const sinUltima = n.replace(/\s*\S+$/, '')
    if (sinUltima.length >= 150 && n.length < normal.length * 0.97 && normal.startsWith(sinUltima)) return { id: v.id, fecha: v.fecha }
  }
  return null
}

/**
 * Una nota de voz larga queda como pieza suya (con fecha) y el escriba saca recuerdos y side quests de ella. Si es una
 * que ya estaba (la reenvió), no entra de nuevo: se cuenta el reenvío en la original. Si la que estaba había quedado
 * cortada y esta la completa, se corrige la que estaba con el texto entero (Fragua #333): el texto se guarda siempre
 * completo, sin recortes.
 */
export function guardarNotaDeVoz(db: Db, texto: string, segundos: number | null, id: string | null, paraEscriba?: string): { pieza: number | null; repetida: { id: number; fecha: string | null } | null; completada?: { id: number; fecha: string | null } } {
  asegurarFuente(db, { id: 'voz', nombre: 'Notas de voz', nivel: 'propia', descripcion: 'Lo que grabás caminando o pensando en voz alta.' })
  const normal = textoDeVozNormal(texto)
  const huella = crypto.createHash('sha1').update(normal).digest('hex')
  const cortada = notaCortadaQueCompleta(db, normal)
  if (cortada) {
    corregirPieza(db, cortada.id, texto, 'La nota llegó de nuevo, completa: la que estaba había quedado cortada', 'mastropiero')
    db.prepare(`UPDATE corpus SET meta = json_set(COALESCE(meta, '{}'), '$.huella', ?), datos = json_set(COALESCE(datos, '{}'), '$.segundos', ?) WHERE id = ?`).run(huella, segundos, cortada.id)
    const suyo = paraEscriba ?? texto
    if (suyo.trim()) void escribaDeMemoria(db, suyo, null, { pieza: cortada.id }).catch(() => [])
    return { pieza: null, repetida: null, completada: cortada }
  }
  const ya = notaQueYaEstaba(db, normal, huella)
  if (ya) {
    db.prepare(`UPDATE corpus SET meta = json_set(COALESCE(meta, '{}'), '$.reenvios', COALESCE(json_extract(meta, '$.reenvios'), 0) + 1) WHERE id = ?`).run(ya.id)
    return { pieza: null, repetida: ya }
  }
  const pieza = insertar(db, {
    fuente: 'voz', nivel: 'propia', estado: 'disponible', fecha: fechaLocal(), contenido: texto, etiquetas: ['audio', 'telegram'],
    titulo: `Nota de voz · ${fechaLocal()} ${new Date().toTimeString().slice(0, 5)} · ${texto.replace(/\s+/g, ' ').slice(0, 50)}`,
    origenId: id ? `telegram-voz:${id}` : null, datos: { segundos }, meta: { huella },
  })
  // El escriba aprende solo de lo que dijo él (si había otras voces o un video de fondo, solo lo suyo).
  const suyo = paraEscriba ?? texto
  if (pieza && suyo.trim()) void escribaDeMemoria(db, suyo, null, { pieza }).catch(() => [])
  return { pieza, repetida: null }
}

/**
 * ¿Lo reenvió de otro chat? (Fragua #431) Un audio reenviado es de otra persona: no se toma como su voz. Telegram dice de
 * quién (si la cuenta no lo oculta); WhatsApp solo que es reenviado.
 */
export function reenvioDe(msg: any): { reenviado: boolean; nombre: string | null } {
  const o = msg?.forward_origin
  if (o) {
    const u = o.sender_user ?? null
    const nombre = u ? [u.first_name, u.last_name].filter(Boolean).join(' ') : o.sender_user_name ?? o.sender_chat?.title ?? o.chat?.title ?? null
    return { reenviado: true, nombre: nombre?.trim() || null }
  }
  if (msg?.forward_from || msg?.forward_sender_name || msg?.forward_date || msg?.forward_from_chat) {
    const u = msg.forward_from
    const nombre = u ? [u.first_name, u.last_name].filter(Boolean).join(' ') : msg.forward_sender_name ?? msg.forward_from_chat?.title ?? null
    return { reenviado: true, nombre: nombre?.trim() || null }
  }
  return { reenviado: false, nombre: null }
}

/**
 * Un audio de otra persona (reenviado): queda en el corpus como material de un tercero (nivel «Fuente primaria», no
 * «Mía»), con quién habla si se sabe, y el escriba de memoria no aprende de él (Fragua #431).
 */
export async function guardarAudioAjeno(db: Db, texto: string, o: { segundos: number | null; id: string | null; nombre: string | null }): Promise<{ pieza: number | null; repetida: { id: number; fecha: string | null } | null; hablante: string | null; personaId: number | null }> {
  asegurarFuente(db, { id: 'voz-reenviada', nombre: 'Audios reenviados', nivel: 'primaria', descripcion: 'Audios de otras personas que te reenviaron o reenviaste: no son tu voz.' })
  const P = await import('./personajes.ts')
  const personaId = o.nombre ? P.personaPorNombre(db, o.nombre, { sinJugador: true }) : null
  const hablante = personaId ? (db.prepare('SELECT nombre FROM entidades WHERE id = ?').get(personaId) as { nombre: string } | undefined)?.nombre ?? o.nombre : o.nombre
  const huella = crypto.createHash('sha1').update(textoDeVozNormal(texto)).digest('hex')
  const ya = db.prepare(`SELECT id, fecha FROM corpus WHERE fuente = 'voz-reenviada' AND json_extract(meta, '$.huella') = ?`).get(huella) as { id: number; fecha: string | null } | undefined
  if (ya) return { pieza: null, repetida: ya, hablante, personaId }
  const pieza = insertar(db, {
    fuente: 'voz-reenviada', nivel: 'primaria', estado: 'disponible', fecha: fechaLocal(), contenido: texto, etiquetas: ['audio', 'reenviado'],
    titulo: `Audio de ${hablante ?? 'otra persona'} · ${fechaLocal()} · ${texto.replace(/\s+/g, ' ').slice(0, 50)}`,
    origenId: o.id ? `telegram-voz:${o.id}` : null, datos: { segundos: o.segundos }, meta: { huella, hablante: hablante ?? null, persona_id: personaId, reenviado: true },
  })
  return { pieza, repetida: null, hablante, personaId }
}

/** ¿Es una herramienta que cambia algo (no solo lee)? */
let familias: Map<string, string> | null = null
export const esAccion = (nombre: string | null | undefined) => {
  if (!nombre) return false
  familias ??= new Map(HERRAMIENTAS_ACCION())
  return familias.get(nombre) === 'accion'
}
const HERRAMIENTAS_ACCION = () => herramientasLista.map((h) => [h.nombre, h.familia] as [string, string])

/** Los mensajes de Mastropiero que ya salieron por un canal (para no mandar dos veces el mismo texto). */
const yaDichos = new Set<number>()
/** Qué canal empezó el turno en curso de cada conversación (el que va a mandar la respuesta de todo junto). */
const duenoDelTurno = new Map<number, string>()
/** Un mensaje que entró a un turno ajeno: cuando ese turno termina, lo que contestó sale por este canal. */
async function entregarAlTerminar(db: Db, cid: number, desde: number) {
  await esperarFinDeTurno(cid)
  const ms = mensajes(db, cid, desde)
  const respuesta = ms.filter((m) => m.rol === 'asistente' && m.texto && m.via !== ('rapida' as any)).map((m) => m.texto).join('\n\n')
  const error = ms.find((m) => m.rol === 'error')
  await decir(respuesta || (error ? `No pude: ${error.texto}` : 'Listo.'))
}
async function conversar(db: Db, texto: string, o: { porVoz?: boolean; pedido?: boolean; links?: string[] } = {}) {
  // Registro pegado de su sesión de Claude Code (Fragua #207): a la bitácora, sin armar un turno.
  const b = await import('./bitacora-dev.ts')
  // (Un pedido armado acá, como el de un link con orden, no es registro aunque la página hable de código.)
  if (!o.porVoz && !o.pedido && !texto.includes(b.NOTA_MEZCLA) && b.esRegistro(texto)) {
    await b.anotarRegistro(db, b.separar([texto]).registro, otroCanal() ? 'WhatsApp' : 'Telegram')
    return void (await decir(b.AVISO_ANOTADO))
  }
  const c = conversacionHoy(db)
  const canal = canalActual.getStore()
  // Lo que llegó por voz queda marcado como dictado (Fragua #218): el chat lo lee como fragmentos, no como texto pulido.
  // El largo según el canal (Fragua #350): sin canal propio es Telegram; WhatsApp, por su nombre.
  const largo = (await import('./largo-canal.ts')).reglaDeLargo(db, !canal ? 'telegram' : /whatsapp/i.test(canal.nombre) ? 'whatsapp' : 'movil', texto)
  const opc = { canal: [canal?.estilo, largo].filter(Boolean).join('\n') || null, via: o.porVoz ? ('voz' as const) : null, ...(o.links ? { links: o.links } : {}) }
  // Si ya está contestando, esto se suma a ese turno: la respuesta de todo junto la manda el mensaje que lo empezó. Lo
  // que resuelve el carril rápido («ya la hice») se contesta en el acto, sin esperar ese turno.
  const enviarAca = () => (otroCanal() ? enviar(db, c.id, texto, opc) : turnoTelegram.run(true, () => enviar(db, c.id, texto, opc)))
  if (estaPensando(c.id)) {
    await escribiendo()?.catch(() => {})
    const antes = ultimoMensajeId(db, c.id)
    const p = enviarAca()
    canal?.entregado?.()
    const r = await p
    if (r?.rapida) return void (await decir(r.rapida))
    // Si el turno en curso lo empezó este mismo canal, su respuesta de todo junto sale por acá. Si lo empezó otra
    // superficie (la app, un encargo, el otro canal), nadie la mandaría por acá y el pedido quedaba sin respuesta
    // (Fragua #467): se espera a que ese turno termine, de fondo, y se manda lo que contestó.
    if (duenoDelTurno.get(c.id) !== nombreCanal()) void entregarAlTerminar(db, c.id, antes).catch((e) => console.error(`  ${nombreCanal().toLowerCase()}: no pude entregar la respuesta: ${e instanceof Error ? e.message : e}`))
    return
  }
  const desde = ultimoMensajeId(db, c.id)
  await escribiendo()?.catch(() => {})
  duenoDelTurno.set(c.id, nombreCanal())
  const p = enviarAca()
  canal?.entregado?.()
  const r = await p.finally(() => { if (duenoDelTurno.get(c.id) === nombreCanal()) duenoDelTurno.delete(c.id) })
  if (r?.rapida) return void (await decir(r.rapida))
  // Solo lo que todavía no se dijo: si otro mensaje suyo armó un turno aparte que ya contestó, eso no se repite.
  const nuevos = mensajes(db, c.id, desde).filter((m) => m.rol === 'asistente' && m.texto && m.via !== ('rapida' as any) && !yaDichos.has(m.id))
  for (const m of nuevos) yaDichos.add(m.id)
  if (yaDichos.size > 500) for (const id of [...yaDichos].slice(0, 250)) yaDichos.delete(id)
  const respuestaSola = nuevos.map((m) => m.texto).join('\n\n')
  // Lo que hizo en el sistema (plan v38): un renglón al pie, para que se vea y se pueda deshacer.
  const hechas = mensajes(db, c.id, desde).filter((m) => m.rol === 'herramienta' && m.resumen && esAccion(m.herramienta)).map((m) => m.resumen!)
  const respuesta = respuestaSola && hechas.length ? `${respuestaSola}\n\n_✓ ${[...new Set(hechas)].slice(0, 5).join(' · ')}. Si algo no era, decime «deshacé»._` : respuestaSola
  const error = mensajes(db, c.id, desde).find((m) => m.rol === 'error')
  await decir(respuesta || (error ? `No pude: ${error.texto}` : 'Listo.'))
  // También en audio (Fragua #311): según la preferencia de este canal, y solo el marco (los datos van escritos).
  const v = await import('./voz-respuesta.ts')
  const marco = respuestaSola && v.tocaVoz(v.vozDelCanal(db, v.canalVoz(nombreCanal())), !!o.porVoz) ? v.marcoParaVoz(respuestaSola) : null
  if (marco) {
    try {
      // La voz que le asignó a Mastropiero en el gestor de voces (Fragua #458); si no eligió, la de siempre.
      // Con su timbre (Fragua #477): la voz robótica, si eligió una.
      const vm = (await import('./voces-agentes.ts')).vozDe(db, 'mastropiero')
      const mp3 = await (await import('./timbre-audio.ts')).timbrarMp3(await hablar(marco, vm.nube ?? 'em_alex'), vm.timbre, vm.intensidad)
      if (otroCanal()) await otroCanal()!.audio?.(mp3, 'Mastropiero')
      else {
        await pedir('sendChatAction', { chat_id: suChat(), action: 'upload_voice' }).catch(() => {})
        await enviarArchivo('sendAudio', { chat_id: suChat()!, title: 'Mastropiero' }, 'audio', mp3, 'mastropiero.mp3')
      }
    } catch { /* el texto ya llegó */ }
  }
}

// ─── criba y preguntas ──────────────────────────────────────────────────

const salteadas: number[] = []
function cartaCriba(db: Db): { texto: string; botones?: Botones } {
  const p = siguiente(db, { saltear: salteadas.slice(-50) })
  const m = marcador(db)
  if (!p) return { texto: `No queda nada para cribar. 🎉 (${m.cribadas} pesadas)` }
  const c = (peso: number | 's', t?: string) => ({ texto: t ?? String(peso), dato: `c:${p.id}:${peso}` })
  return {
    texto: `**${p.titulo}**${p.url ? `\n${p.url}` : ''}\n${p.contenido.slice(0, 700)}${p.contenido.length > 700 ? '…' : ''}\n\n_Hoy ${m.hoy} · ${m.diasMes} día${m.diasMes === 1 ? '' : 's'} este mes · faltan ${m.faltan}_`,
    botones: [[c(0, '✕'), c(1), c(2), c(3), c(4), c(5), c(6)], [c(7), c(8), c(9), c(10), c(11), c(12), c('s', '⏭')]],
  }
}

const salteadasMano: number[] = []
/** Cómo cayó una carta jugada, en una línea o dos (lo que conecta, lo que refuerza o con qué choca). */
function caidaMano(j: Jugada): string {
  const cab = j.gesto === 'peso' ? `✓ Pesada ${j.carta.peso}` : j.gesto === 'choca' ? '⚡ Marcada: choca con lo que ya sabías' : '✕ Descartada'
  const v = (x: Jugada['vecinos'][number]) => `«${x.texto.slice(0, 90)}${x.texto.length > 90 ? '…' : ''}» (${Math.round(x.sim * 100)} %)`
  const lineas = [cab]
  if (j.refuerza.length) lineas.push(`Refuerza lo que ya creías: ${v(j.refuerza[0])}`)
  if (j.chocaCon.length) lineas.push(`¿Choca con ${v(j.chocaCon[0])}?`)
  for (const x of j.sorpresas) {
    if (x.tipo === 'puente') lineas.push(`⟡ Puente: se parece a «${x.cartas[1]?.texto.slice(0, 90) ?? ''}» (${x.cartas[1]?.fuente ?? 'otro mundo'}) y nunca aparecieron juntos. Respondelo en La Mano.`)
    if (x.tipo === 'combo') lineas.push(`✦ Combo: ${x.cartas.length} cartas que cruzan ${x.mundos.join(' × ')}. La hipótesis llega a La Mano.`)
  }
  if (j.gesto !== 'descartar') lineas.push(j.vecinos.length ? `Cae cerca de ${v(j.vecinos[0])}` : 'No se parece a nada que hayas pesado: territorio nuevo.')
  return lineas.join('\n')
}

/** Una carta de La Mano, con sus pesos en botones (y lo que pasó con la anterior arriba, si hubo). */
function cartaMano(db: Db, previo = ''): { texto: string; botones?: Botones } {
  const c = robar(db, { n: 1, saltear: salteadasMano })[0]
  const arriba = previo ? `${previo}\n\n— — —\n` : ''
  if (!c) return { texto: `${arriba}No quedan afirmaciones sin pesar. 🎉` }
  const b = (g: number | string, t?: string) => ({ texto: t ?? String(g), dato: `mn:${c.id}:${g}` })
  const nov = c.novedad === 'nueva' ? '✦ nueva' : c.novedad === 'variacion' ? '≈ variación' : c.novedad === 'repetida' ? '= casi repetida' : ''
  const toca = c.toca.primaria ? `→ ${c.toca.primaria.titulo}` : '→ suelta'
  return {
    texto: `${arriba}♤ ${nov ? `_${nov}_ · ` : ''}${c.fuente ? `de «${c.fuente.titulo.slice(0, 60)}»` : ''}\n\n**${c.texto}**\n\n_${toca}_`,
    botones: [[b(1), b(2), b(3), b(4), b(5), b(6)], [b(7), b(8), b(9), b(10), b(11), b(12)], [b('x', '✕'), b('c', '⚡ choca'), b('s', '⏭')]],
  }
}

/** mensaje de Telegram → id de la pregunta, para que responder «a ese mensaje» la conteste. */
const preguntasEnviadas = new Map<number, number>()

// ─── el feed, para puntuar desde el teléfono (Fragua #253) ─────────────

/** Los ítems del feed que se mandaron: el mensaje → el ítem (para responder citándolo), y el último (para un número suelto). */
const feedEnviados = new Map<number, number>()
let ultimoFeed: { item: number; en: number } | null = null
async function mandarFeed(db: Db) {
  const { siguientePendiente } = await import('./feed.ts')
  const it = siguientePendiente(db)
  if (!it) return decir('📰 No queda nada pendiente en tu feed. Mañana hay más.')
  const botones: Botones = [[1, 2, 3].map((n) => ({ texto: String(n), dato: `f:${it.id}:${n}` })), [4, 5, 6].map((n) => ({ texto: String(n), dato: `f:${it.id}:${n}` }))]
  const id = await decir(`📰 ${it.titulo}${it.autor ? ` — ${it.autor}` : ''}${it.texto && it.texto !== it.titulo ? `\n${it.texto.slice(0, 500)}` : ''}\n${it.url}\n\n_Puntualo del 1 al 6 (o respondé «5 #ia por qué»)._`, botones)
  if (id) feedEnviados.set(id, it.id)
  ultimoFeed = { item: it.id, en: Date.now() }
}
async function puntuarDesdeCanal(db: Db, item: number, texto: string): Promise<boolean> {
  const { leerPuntaje, puntuarItem } = await import('./feed.ts')
  const p = leerPuntaje(texto)
  if (!p) return false
  const it = await puntuarItem(db, item, p.puntaje, { categoria: p.categoria, razon: p.razon })
  ultimoFeed = null
  await decir(`✓ ${p.puntaje}/6 a «${it.titulo.slice(0, 60)}»${p.categoria ? ` · #${p.categoria}` : ''}${p.razon ? ' · con tu razón' : ''}.`)
  await mandarFeed(db)
  return true
}
async function mandarPregunta(db: Db) {
  const q = siguientePregunta(db)
  if (!q) return decir('No tengo preguntas pendientes por ahora.')
  const botones: Botones = [...(q.opciones.length ? [q.opciones.slice(0, 6).map((op, i) => ({ texto: op.slice(0, 40), dato: `p:${q.id}:${i}` }))] : []), [{ texto: 'Saltear', dato: `p:${q.id}:s` }]]
  const id = await decir(`❓ ${q.texto}${q.porQue ? `\n_${q.porQue}_` : ''}\n\n_Respondé a este mensaje para contestar con tus palabras._`, botones)
  if (id) preguntasEnviadas.set(id, q.id)
}

// ─── comandos ───────────────────────────────────────────────────────────

export const COMANDOS = [
  ['hoy', 'Cómo viene el día'], ['run', 'La banda que toca ahora (o arrancar la propuesta)'], ['gasto', 'Anotar un gasto: /gasto 12,5 súper'],
  ['ingreso', 'Anotar un ingreso: /ingreso 800 freelance'], ['nota', 'Guardar algo sin charlar'], ['bitacora', 'Escribir en tu bitácora (privada)'],
  ['brujula', 'El tridente del día'], ['mentor', 'Qué leer o ver ahora'], ['buscar', 'Buscar en tu corpus'], ['criba', 'Pesar piezas con botones'], ['mano', 'Jugar tus afirmaciones sin pesar, de a una'], ['pregunta', 'Que Mastropiero te pregunte algo'], ['idioma', 'Practicar un idioma ahora: /idioma inglés (/idioma fin la cierra)'], ['tarjetas', 'Repasar las tarjetas que tocan hoy'], ['sueno', 'Anotar un sueño: /sueno y lo contás (o mandá un audio que empiece con «soñé…»)'], ['voz', 'Respuestas también en audio: sí / no'], ['feed', 'Puntuar tu feed del 1 al 6, de a uno'], ['ayuda', 'Qué sé hacer'],
] as const

function resumenHoy(db: Db): string {
  const fecha = fechaLocal()
  const p = progreso(db, fecha)
  const v = enCurso(db)
  const prims = conAvance(db, listarMisiones(db, { personaje: 'jugador', nivel: 'primaria', semana: semanaDe(), estados: ['activa', 'hecha', 'parcial'] }))
  const sq = listarMisiones(db, { personaje: 'jugador', nivel: 'terciaria', abiertas: true }).length
  const plata = resumenMes(db)
  const pq = siguientePregunta(db)
  return [
    `**Hoy, ${new Date().toLocaleDateString('es-AR', { weekday: 'long', day: 'numeric', month: 'long' })}**`,
    v ? `Run en curso ${v.run.inicio}–${v.run.fin}${v.actual ? `: ahora «${v.actual.titulo}» (${v.restan} min)` : ''}.` : listarRuns(db, { fecha, estados: ['propuesta'] }).length ? 'Tenés una run propuesta sin arrancar (/run).' : 'Sin run por ahora.',
    p.total ? `Bandas: ${p.hechos} hechas, ${p.parciales} a medias, ${p.saltados} no, de ${p.total}.` : '',
    prims.length ? `Primarias de la semana:\n${prims.map((m) => `• ${m.titulo} (${m.avance.progreso}%)${m.estado === 'hecha' ? ' ✓' : ''}`).join('\n')}` : '',
    sq ? `${sq} side quest${sq > 1 ? 's' : ''} abierta${sq > 1 ? 's' : ''}.` : '',
    plata.movimientos ? `Plata del mes: entró ${plata.ingresos} €, salió ${plata.gastos} €${plata.meta ? ` (meta ${plata.avanceMeta}%)` : ''}.` : '',
    pq ? 'Tengo una pregunta para vos (/pregunta).' : '',
  ].filter(Boolean).join('\n')
}

async function comando(db: Db, cmd: string, resto: string) {
  try { anotarUso(db, 'telegram', cmd.replace(/^\//, '')) } catch { /* no frena */ }
  switch (cmd) {
    case '/start': case '/ayuda': case '/help':
      return decir(`Acá estoy. Escribime, mandame audios, fotos, links o archivos (un chat de WhatsApp exportado, el CSV del banco).\n\n${COMANDOS.map(([c, d]) => `/${c} — ${d}`).join('\n')}`)
    case '/hoy': return decir(resumenHoy(db))
    case '/feed': return mandarFeed(db)
    case '/run': case '/banda': case '/ahora': return bandaActual(db)
    case '/gasto': case '/ingreso': {
      const m = /^(-?[\d.,]+)\s*(?:€|eur|euros)?\s*(.*)$/i.exec(resto)
      const n = m ? Number(m[1].replace(/\.(?=\d{3}\b)/g, '').replace(',', '.')) : NaN
      if (!m || !Number.isFinite(n) || !n) return decir(`Así: ${cmd} 12,5 súper`)
      const mov = registrarMovimiento(db, { monto: cmd === '/gasto' ? -Math.abs(n) : Math.abs(n), descripcion: m[2] || (cmd === '/gasto' ? 'Gasto' : 'Ingreso'), origen: 'telegram' })
      const r = resumenMes(db)
      return decir(mov ? `Anotado: ${mov.monto} € · ${mov.descripcion} (${mov.categoria}). En el mes: entró ${r.ingresos} €, salió ${r.gastos} €.` : 'Ese ya estaba anotado.')
    }
    case '/nota': {
      if (!resto) return decir('Así: /nota lo que quieras guardar')
      ingerir(db, { fuente: 'operador', titulo: `Nota · ${resto.slice(0, 60)}`, contenido: resto, nivel: 'propia', dominio: 'telegram' })
      return decir('Guardada en tu corpus. ✓')
    }
    case '/bitacora': {
      if (!resto) return decir('Así: /bitacora lo que quieras escribir. Queda en tu bitácora, privada: no la lee ningún modelo.')
      escribir(db, { texto: resto })
      return decir('Escrito en tu bitácora. 🔒 Nadie más lo lee.')
    }
    case '/buscar': {
      if (!resto) return decir('Así: /buscar lo que quieras encontrar')
      const ps = await buscarHibrido(db, resto, 6)
      if (!ps.length) return decir('No encontré nada.')
      return decir(ps.map((p) => `**#${p.id} ${p.titulo}**\n${p.contenido.replace(/\s+/g, ' ').slice(0, 160)}…`).join('\n\n'))
    }
    case '/criba': { const c = cartaCriba(db); return decir(c.texto, c.botones) }
    case '/mano': { const c = cartaMano(db); return decir(c.texto, c.botones) }
    case '/brujula': return decir(textoDeBrujula(await brujulaDelDia(db, { forzar: /^(de nuevo|otra|rehacer)/i.test(resto) })))
    case '/mentor': {
      const rs = await recomendar(db)
      return decir(rs.length ? `🧭 **El Mentor**\n${rs.map((r) => `• **${r.accion}**\n  ${r.porQue}`).join('\n')}` : 'No encontré nada en tu Librería que empuje lo de esta semana.')
    }
    case '/pregunta': case '/preguntas': return mandarPregunta(db)
    case '/idioma': case '/idiomas': case '/practica': return comandoIdioma(db, resto)
    case '/tarjetas': case '/repasar': return mandarTarjeta(db)
    case '/sueno': case '/sueño': case '/soñé': case '/sone': {
      if (!resto) { esperandoSueno = Date.now(); return decir('🌙 Contámelo: escribilo o mandá un audio (en los próximos 10 minutos lo guardo como sueño).') }
      return guardarSuenoTelegram(db, { texto: resto })
    }
    case '/voz': {
      // La preferencia de este canal (Fragua #311: WhatsApp y Telegram, cada uno la suya).
      const vr = await import('./voz-respuesta.ts')
      const cv = vr.canalVoz(nombreCanal())
      const v = /^(no|off|0|apag)/i.test(resto) ? '0' : /^siempre/i.test(resto) ? 'siempre' : vr.vozDelCanal(db, cv) === '0' || /^(s[ií]|on|1)/i.test(resto) ? '1' : '0'
      vr.fijarVozDelCanal(db, cv, v)
      const aca = cv === 'whatsapp' ? 'por WhatsApp' : 'por Telegram'
      return decir(v === '0' ? `Listo: ${aca} te contesto solo por escrito.` : v === 'siempre' ? `Listo: ${aca} te contesto siempre también en audio (lo que no sea de dos líneas; los números y las listas, escritos).` : `Listo: ${aca}, cuando me mandes un audio, te contesto también en audio. (/voz siempre para todo, /voz no para apagarlo)`)
    }
    default: return conversar(db, `${cmd.slice(1)} ${resto}`.trim())
  }
}

// ─── botones ────────────────────────────────────────────────────────────

async function boton(db: Db, q: any) {
  if (!otroCanal()) await pedir('answerCallbackQuery', { callback_query_id: q.id }).catch(() => {})
  const [k, a, b] = String(q.data ?? '').split(':')
  const mensajeId = q.message?.message_id
  if (k === 'md') {
    if (a === 'x') {
      descartarLink(db, Number(b))
      return mensajeId ? editar(mensajeId, '🗑 No lo guardé.') : decir('🗑 No lo guardé.')
    }
    const md = a === 'c' ? cuadernoComoMd(db, Number(b)) : piezaComoMd(db, Number(b))
    if (otroCanal()) return otroCanal()!.archivo ? otroCanal()!.archivo!(Buffer.from(md.texto, 'utf8'), md.nombre) : decir(md.texto.slice(0, 3500))
    return enviarArchivo('sendDocument', { chat_id: suChat()! }, 'document', Buffer.from(md.texto, 'utf8'), md.nombre)
  }
  // Una forja lista, desde el chat (Fragua #351): ✓ Aplicar o ✕ Descartar, sin pasar por La Fragua.
  if (k === 'fr' && (a === 'a' || a === 'x')) {
    const { decidirForja } = await import('./fragua-chat.ts')
    const r = await decidirForja(db, a === 'a' ? 'aplicar' : 'descartar', Number(b)).catch((e) => `No pude: ${e instanceof Error ? e.message : e}`)
    return mensajeId ? editar(mensajeId, r) : decir(r)
  }
  if (k === 'x') {
    deshacerCaptura(db, TABLA[a] ?? 'salud', b)
    if (mensajeId) capturasEnviadas.delete(mensajeId)
    return mensajeId ? editar(mensajeId, '↩ Deshecho: no quedó anotado.') : decir('↩ Deshecho.')
  }
  if (k === 'f') {
    if (mensajeId) feedEnviados.delete(mensajeId)
    await puntuarDesdeCanal(db, Number(a), b)
    return
  }
  if (k === 'z') {
    const r = registrarSalud(db, { tipo: 'sueno', datos: a === 'h' ? { horas: Number(b) } : { calidad: Number(b) }, fuente: 'telegram' })
    return decir(`😴 ${r.titulo}${r.datos.calidad ? ` (${['', 'mal', 'bien', 'muy bien'][r.datos.calidad]})` : ''}. Anotado.`)
  }
  if (k === 'm') {
    const m = marcarSecundaria(db, Number(a), b as any)
    return decir(`Marcada «${m.titulo}» como ${b === 'parcial' ? 'a medias' : b}.`)
  }
  if (k === 'r' && (b === 'arrancar' || b === 'desde')) {
    // arrancar: toda la run se corre a ahora; desde: queda con sus horas y sigue por la banda que toca (Fragua #290).
    const r = arrancarRun(db, Number(a), Date.now(), { correr: b === 'arrancar' })
    await decir(b === 'arrancar' ? `▶ Arrancó la run, corrida a ahora: ${r.inicio}–${r.fin}.` : `▶ Arrancó la run ${r.inicio}–${r.fin}: sigo desde la banda que toca ahora; las que pasaron quedan sin entregar.`)
    return avisarBandas(db)
  }
  if (k === 'r' && b === 'descartar') {
    descartarRun(db, Number(a))
    return decir('Descartada la run.')
  }
  if (k === 'c') {
    if (b === 's') salteadas.push(Number(a))
    else cribar(db, Number(a), Number(b))
    const c = cartaCriba(db)
    return mensajeId ? editar(mensajeId, c.texto, c.botones) : decir(c.texto, c.botones)
  }
  if (k === 'mn') {
    let previo = ''
    if (b === 's') salteadasMano.push(Number(a))
    else {
      try { previo = caidaMano(await jugar(db, Number(a), b === 'x' ? { gesto: 'descartar' } : b === 'c' ? { gesto: 'choca' } : { gesto: 'peso', peso: Number(b) })) } catch (e) { previo = e instanceof Error ? e.message : String(e) }
    }
    const c = cartaMano(db, previo)
    return mensajeId ? editar(mensajeId, c.texto, c.botones) : decir(c.texto, c.botones)
  }
  if (k === 'p') {
    const pq = db.prepare('SELECT opciones FROM preguntas WHERE id = ?').get(Number(a)) as any
    const ops: string[] = pq?.opciones ? JSON.parse(pq.opciones) : []
    await responderPregunta(db, Number(a), b === 's' ? null : ops[Number(b)] ?? null)
    if (mensajeId) preguntasEnviadas.delete(mensajeId)
    await decir(b === 's' ? 'Salteada.' : `Anotado: ${ops[Number(b)]}.`)
    return siguientePregunta(db) ? mandarPregunta(db) : undefined
  }
  if (k === 'id') {
    const id = Number(a)
    if (b === 'fin') {
      cerrarPractica(db, id)
      return decir('✋ Listo por hoy. Lo que practicaste ya cuenta en Aprender.')
    }
    return abrirPracticaTelegram(db, id)
  }
  if (k === 'sm') {
    const tipo = tipoDeIndice(Number(a))
    if (!tipo) return
    const r = responderOferta(db, tipo, b === 'auto')
    const t = r.modo === 'auto' ? `🤖 Listo: «${TIPOS[tipo].nombre}» lo hago solo. Todo queda deshacible en Hoy → 📥.` : `👌 Sigo proponiendo «${TIPOS[tipo].nombre}» y espero tu ok.`
    return mensajeId ? editar(mensajeId, t) : decir(t)
  }
  if (k === 'b') {
    const manana = fechaLocal(Date.now() + 86_400_000)
    try {
      const r = await cerrarBucle(db, Number(a), b === 'manana' ? 'agendar' : b === 'soltar' ? 'soltar' : 'ya', { fecha: manana })
      return decir(b === 'soltar' ? `🗑 Soltado: «${r.bucle.texto}». No vuelve a molestar.` : b === 'manana' ? `📅 «${r.bucle.texto}» quedó para mañana${r.google ? ' en tu calendario' : ' (side quest)'}.` : `✓ «${r.bucle.texto}» quedó como side quest para hoy.`)
    } catch (e) { return decir(e instanceof Error ? e.message : String(e)) }
  }
  if (k === 'tj') {
    const t = leerTarjeta(db, Number(a))
    if (!t) return mandarTarjeta(db)
    if (b === 'ver') {
      const texto = `🃏 **${nombreDeMazo(db, t.mazo)}**\n\n${t.frente}\n\n———\n${t.dorso}\n\n_¿Cómo te fue?_`
      const botones: Botones = [CALIDADES.map((c) => ({ texto: NOMBRE_CALIDAD[c], dato: `tj:${t.id}:${c}` }))]
      return mensajeId ? editar(mensajeId, texto, botones) : decir(texto, botones)
    }
    if (!CALIDADES.includes(b as Calidad)) return
    const r = responderTarjeta(db, t.id, b as Calidad)
    if (mensajeId) await editar(mensajeId, `🃏 ${t.frente}\n**${t.dorso.split('\n')[0]}**\n${NOMBRE_CALIDAD[b as Calidad]} · ${r.intervalo ? `vuelve en ${r.intervalo} día${r.intervalo === 1 ? '' : 's'}` : 'vuelve hoy'}`)
    return mandarTarjeta(db)
  }
  if (k === 'k') {
    const id = Number(a)
    if (b === 'ok') {
      const c = ejecutar(db, id, {})
      return decir(`Cargado: ${c.resumen?.piezas ?? 0} piezas nuevas${c.resumen?.repetidas ? ` (${c.resumen.repetidas} ya estaban)` : ''}${c.resumen?.entidades ? `, ${c.resumen.entidades} entidades` : ''}.`)
    }
    if (b === 'banco') {
      const ruta = (db.prepare('SELECT ruta FROM cargas WHERE id = ?').get(id) as any)?.ruta
      const crudo = fs.readFileSync(ruta)
      const utf = crudo.toString('utf8')
      const r = importarCSV(db, utf.includes('�') ? crudo.toString('latin1') : utf)
      descartar(db, id)
      return decir(`Extracto leído: ${r.nuevos} movimientos nuevos, ${r.repetidos} ya estaban.`)
    }
    descartar(db, id)
    return decir('Descartado.')
  }
}

// ─── archivos ───────────────────────────────────────────────────────────

// ─── fotos: una o varias juntas ─────────────────────────────────────────

/** Los archivos de un mensaje con fotos, en el orden en que las mandó. */
const fotosDe = (msg: any): string[] => (msg.album?.length ? msg.album : [msg.photo.at(-1).file_id])
/** De a tres a la vez, devolviendo en orden. */
async function deATres<T, R>(xs: T[], f: (x: T, i: number) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(xs.length)
  let i = 0
  await Promise.all(Array.from({ length: Math.min(3, xs.length) }, async () => { while (i < xs.length) { const n = i++; out[n] = await f(xs[n], n) } }))
  return out
}

/**
 * Las fotos que mandó (una comida, un ticket, la balanza, capturas): lo que es un registro se registra, una página a mano
 * va al cuaderno, y lo demás se lee entero, queda en el corpus y se charla. Varias juntas (Fragua #488) se leen en orden y
 * se contestan una sola vez.
 */
async function recibirFotos(db: Db, ids: string[], texto: string | undefined, grupo: string | null) {
  const varias = ids.length > 1
  const { alDrive, guardaMedios } = await import('./google/drive.ts')
  type Foto = { n: number; datos: Buffer; nombre: string; url: string | null; img: { datos: Buffer; mime: string }; c: Awaited<ReturnType<typeof clasificar>> | null }
  const vistas = await deATres(ids, async (id, i): Promise<Foto | string> => {
    try {
      const { datos, nombre } = await bajarDe(id)
      let foto: ReturnType<typeof guardarFoto> | null = null
      try { foto = guardarFoto(nombre, datos) } catch { /* sin ffmpeg ni nada raro: se sigue con la original */ }
      const img = foto ? { datos: foto.datos, mime: foto.mime } : { datos, mime: 'image/jpeg' }
      // Lo que escribió va con la primera (si no, un gasto dicho una vez se anotaba con cada foto).
      const c = await clasificar(db, { imagen: img, texto: i ? undefined : texto }).catch(() => null)
      return { n: i + 1, datos, nombre, url: foto?.url ?? null, img, c }
    } catch (e) {
      if (!varias) throw e
      return (e as Error).message
    }
  })
  const partes: { n: number; texto: string }[] = []
  const leer: Foto[] = []
  for (const [i, f] of vistas.entries()) {
    if (typeof f === 'string') { partes.push({ n: i + 1, texto: `Foto ${i + 1}: no la pude bajar (${f}).` }); continue }
    // Una página escrita a mano (sin decir nada): es una hoja de cuaderno, va a Tandas aunque no diga «hoja».
    if (f.c?.tipo === 'manuscrito' && f.c.confianza >= 0.6) { await hojaDeCuaderno(db, f.datos, f.nombre, grupo); continue }
    if (await registrarYContar(db, f.c, { foto: f.url, texto: i ? '' : texto ?? '' })) {
      try { alDrive(db, { datos: f.datos, nombre: f.nombre, tipo: 'imagen', origen: nombreCanal(), descripcion: [texto, f.c?.descripcion].filter(Boolean).join('\n\n'), adjunto: f.url ? path.basename(f.url) : null }) } catch { /* la cola de Drive avisa sola */ }
      continue
    }
    leer.push(f)
  }
  // Se leen enteras (no una descripción de cinco oraciones) y cada lectura queda como pieza suya (Fragua #270 y #272).
  const lecturas = await deATres(leer, async (f): Promise<LecturaImagen | string> => { try { return comoLectura(await ver(db, f.img.datos, f.img.mime)) } catch (e) { return (e as Error).message } })
  const falladas: string[] = []
  for (const [i, f] of leer.entries()) {
    const l = lecturas[i]
    const lectura = typeof l === 'string' ? null : l
    if (typeof l === 'string') falladas.push(varias ? `la ${f.n} (${l})` : l)
    let pieza: number | null = null
    if (lectura) {
      try { pieza = guardarLectura(db, lectura, { datos: f.img.datos, url: f.url, canal: nombreCanal(), nota: texto ?? null }) } catch (e) { await decir(`⚠ Leí la foto${varias ? ` ${f.n}` : ''} pero no pude guardarla en tu corpus: ${(e as Error).message}`) }
    }
    const leida = lectura ? lecturaComoTexto(lectura) : f.c?.descripcion ?? ''
    try { alDrive(db, { datos: f.datos, nombre: f.nombre, tipo: 'imagen', origen: nombreCanal(), descripcion: [texto, lectura?.titulo, lectura?.descripcion].filter(Boolean).join('\n\n'), adjunto: f.url ? path.basename(f.url) : null }) } catch { /* la cola de Drive avisa sola */ }
    const tope = varias ? Math.max(1500, Math.floor(24_000 / leer.length)) : 12_000
    const corte = leida.length > tope && varias ? ` […sigue en la pieza${pieza ? ` #${pieza}` : ''}]` : ''
    partes.push({ n: f.n, texto: varias
      ? `Foto ${f.n}${pieza ? ` [#${pieza}]` : ''}. Lo que dice:\n${leida.slice(0, tope) || '(no se pudo leer)'}${corte}`
      : `(Te mandé una foto por ${nombreCanal()}${pieza ? `, ya leída entera y guardada en su corpus [#${pieza}]` : ''}. Lo que dice:\n${leida.slice(0, tope) || '(no se pudo leer)'})` })
  }
  if (falladas.length) await decir(varias ? `⚠ No pude leer entera ${falladas.join(' ni ')}. Te respondo con lo que se ve; mandala de nuevo en un rato y queda en tu corpus.` : `⚠ No pude leer la foto entera (${falladas[0]}). Te respondo con lo que se ve, pero no quedó leída en tu corpus: mandala de nuevo en un rato.`)
  if (!partes.length) return
  // Si Drive no está conectado, la imagen queda solo en el servidor: se dice una vez por día, no con cada foto.
  if (leer.length && !guardaMedios(db) && ajuste(db, 'aviso_drive_medios') !== fechaLocal(Date.now())) {
    fijarAjuste(db, 'aviso_drive_medios', fechaLocal(Date.now()))
    await decir('ℹ️ Drive no está conectado (o no tiene permiso para guardar): la lectura queda en tu corpus, pero la imagen original no va a tu Drive. Se conecta en Perfil → Google.')
  }
  partes.sort((a, b) => a.n - b.n)
  const dicho = varias ? `(Te mandé ${ids.length} fotos juntas por ${nombreCanal()}, en este orden, ya leídas y guardadas en su corpus. Son una sola cosa: una sola respuesta sobre todas.\n\n${partes.map((p) => p.texto).join('\n\n')})` : partes[0].texto
  return conversar(db, `${dicho}${texto ? `\n${texto}` : ''}`)
}

// ─── hojas de cuaderno ──────────────────────────────────────────────────

/** «hoja», «cuaderno», «huion», «apuntes» en el texto de una foto: va al cuaderno (Tandas), no al clasificador. */
export const MARCA_CUADERNO = /(?<!\p{L})(hojas?|cuadernos?|huion|apuntes)(?!\p{L})/iu
/** La tanda de hojas en curso: hasta cuándo las fotos sin texto siguen yendo al cuaderno, su álbum, y lo que llegó. */
const hojas = { hasta: 0, grupo: null as string | null, ids: [] as number[], timer: null as ReturnType<typeof setTimeout> | null }
const nombreCuaderno = (db: Db) => ajuste(db, 'cuaderno_canal') || 'Cuaderno'
let esperarHojas = (ms: number) => new Promise<void>((ok) => setTimeout(ok, ms))
export function _probarHojas(o: { esperar?: typeof esperarHojas }) { if (o.esperar) esperarHojas = o.esperar; hojas.hasta = 0; hojas.grupo = null; hojas.ids = [] }

/**
 * Una hoja de cuaderno (exportada del Huion, o la foto de una página a mano): a Tandas, que la lee con visión y la deja
 * en el corpus como página de cuaderno. Las que llegan juntas (un álbum, o seguidas) son una tanda: un aviso al
 * principio y otro cuando están leídas, no uno por hoja.
 */
async function hojaDeCuaderno(db: Db, datos: Buffer, nombre: string, grupo: string | null) {
  const t = await import('./tandas.ts')
  const primera = !hojas.ids.length && !hojas.timer
  const r = t.encolar(db, { tipo: 'pagina', nombre, datos, cuaderno: nombreCuaderno(db), fecha: fechaLocal() })
  void t.procesarTandas(db).catch((e) => console.error('  tandas:', e instanceof Error ? e.message : e))
  hojas.hasta = Date.now() + 3 * 60_000
  if (grupo) hojas.grupo = grupo
  if (!r.repetida) hojas.ids.push(r.tanda.id)
  const canal = canalActual.getStore()
  if (hojas.timer) clearTimeout(hojas.timer)
  hojas.timer = setTimeout(() => {
    hojas.timer = null
    const ids = hojas.ids.splice(0)
    const avisar = (texto: string) => (canal ? conCanal(canal, () => decir(texto)) : decir(texto))
    void avisarHojas(db, ids, avisar).catch((e) => console.error('  hojas:', e instanceof Error ? e.message : e))
  }, 20_000)
  hojas.timer.unref?.()
  if (r.repetida) return decir(`📓 Esa hoja ya la tenía (hoja ${r.tanda.hoja} de «${r.tanda.cuaderno}»).`)
  if (primera) return decir(`📓 Hoja ${r.tanda.hoja} al cuaderno «${r.tanda.cuaderno}». Si mandás más en estos minutos van juntas; te aviso cuando estén leídas.`)
}

/** Cuando la tanda terminó de leerse (o a los 15 minutos), un solo aviso con lo que entró al corpus. */
export async function avisarHojas(db: Db, ids: number[], avisar: (texto: string) => Promise<unknown>) {
  if (!ids.length) return
  const t = await import('./tandas.ts')
  const leer = () => ids.map((id) => t.leerTanda(db, id)).filter((x) => !!x)
  for (let i = 0; i < 90 && leer().some((x) => x!.estado === 'pendiente' || x!.estado === 'procesando'); i++) await esperarHojas(10_000)
  const xs = leer()
  const hechas = xs.filter((x) => x!.estado === 'hecha'), fallas = xs.filter((x) => x!.estado === 'fallo'), faltan = xs.length - hechas.length - fallas.length
  const titulo = (id: number | null) => (id ? (db.prepare('SELECT titulo FROM corpus WHERE id = ?').get(id) as { titulo: string } | undefined)?.titulo : null)
  const lineas = [
    ...hechas.map((x) => `• ${titulo(x!.piezaId) ?? `hoja ${x!.hoja}`} [#${x!.piezaId}]`),
    ...fallas.map((x) => `✗ hoja ${x!.hoja}: ${x!.error ?? 'no se pudo leer'}`),
    faltan ? `⏳ ${faltan} siguen en la cola: entran solas.` : '',
  ].filter(Boolean)
  return avisar(`📓 ${hechas.length ? `Leí ${hechas.length} hoja${hechas.length === 1 ? '' : 's'}; ya están en tu corpus` : 'No pude leer las hojas'}:\n${lineas.join('\n')}`)
}

/** Un documento: entra en el acto (Fragua #515). Si escribió algo con él, eso va a la charla con lo que quedó guardado. */
async function archivo(db: Db, doc: any, epigrafe: string, ajeno: boolean) {
  if ((doc.file_size ?? 0) > 20 * 1024 * 1024) return decir(`Es más grande que lo que ${nombreCanal()} me deja bajar (20 MB). Subilo desde Corpus → Ingerir.`)
  const { datos } = await bajarDe(doc.file_id)
  const nombre = String(doc.file_name ?? 'archivo')
  let r: Awaited<ReturnType<typeof cargarYa>>
  try { r = await cargarYa(db, nombre, datos, { ajeno }) } catch (e) { return decir(`No sé leer «${nombre}»: ${e instanceof Error ? e.message : e}`) }
  await decir(r.texto)
  const citas = r.piezas.slice(0, 5).map((id) => `[#${id}]`).join(' ')
  // El epígrafe de uno reenviado es de otro, y a veces es el nombre del archivo: ninguno de los dos es algo que él diga.
  const suyo = sinContexto(epigrafe)
  const dicho = ajeno || suyo === nombre ? '' : CITA.test(epigrafe) ? epigrafe : suyo
  if (dicho) return conversar(db, `(Te mandé «${nombre}» por ${nombreCanal()}; ya quedó guardado${citas ? ` en mi corpus ${citas}` : ''}. No me preguntes si lo cargás.)\n${dicho}`)
  anotarEnCharla(db, `Lo que mandaste por ${nombreCanal()}: ${r.texto}${citas ? ` ${citas}` : ''}${ajeno && suyo && suyo !== nombre ? ` Venía con este texto, de otra persona: «${suyo.slice(0, 500)}»` : ''}`)
}

// ─── entrada ────────────────────────────────────────────────────────────

/** Una actualización de Telegram (mensaje o botón). */
export async function procesarActualizacion(db: Db, u: any): Promise<unknown> {
  const msg = u.message ?? u.edited_message
  const chatId = String(msg?.chat?.id ?? u.callback_query?.message?.chat?.id ?? '')
  if (!chatId) return
  if (otroCanal()) { /* lo verificó el canal (WhatsApp: su número vinculado) */ } else if (!suChat()) {
    // Sin chat configurado: no atiende a nadie; le dice a quien escribe su id para que lo pongan en .env.
    await enviar_('sendMessage', { chat_id: chatId, text: `Hola. Para que te atienda, poné en .env: TELEGRAM_CHAT_ID=${chatId} y reiniciá Mastropiero.` })
    return
  }
  else if (chatId !== suChat()) return // otro: silencio
  estado.ultimoMensaje = Date.now()
  if (u.callback_query) return boton(db, u.callback_query)
  // Una ubicación (Mobile 1.0.1): entra al recorrido. La en vivo de Telegram llega como ediciones del mensaje: cada una es
  // un punto, en silencio; al empezar se avisa una vez. La fija (y la de WhatsApp) además sigue a la charla.
  if (msg.location && Number.isFinite(Number(msg.location.latitude))) {
    const fuente = otroCanal() ? otroCanal()!.nombre.toLowerCase() : 'telegram'
    const en = (Number(msg.edit_date ?? msg.date) || 0) * 1000 || Date.now()
    const p = { en, lat: Number(msg.location.latitude), lon: Number(msg.location.longitude), precision: msg.location.horizontal_accuracy ?? null }
    try { (await import('./recorrido.ts')).guardarPuntos(db, fuente, [p]) } catch (e) { console.error('  recorrido:', e instanceof Error ? e.message : e) }
    void import('./ubicacion.ts').then((x) => x.recibirUbicacion(db, { ...p, fuente })).catch(() => {})
    if (u.edited_message) return
    if (msg.location.live_period) return decir(`📍 Recibo tu ubicación en vivo${msg.location.live_period < 0x7fffffff ? ` por ${Math.round(msg.location.live_period / 60)} min` : ''}: la sumo a tu recorrido. Preguntame «¿por dónde anduve hoy?» y te lo analizo.`)
    if (!(msg.text ?? msg.caption)) msg.text = `(Te mando dónde estoy: ${p.lat}, ${p.lon}. Ya quedó en mi recorrido de hoy.)`
  }
  const texto: string | undefined = msg.text ?? msg.caption
  // Responder a un registro que anotó (una comida, un gasto): lo corrige.
  const aCaptura = msg.reply_to_message ? capturasEnviadas.get(msg.reply_to_message.message_id) : undefined
  if (aCaptura && texto) {
    capturasEnviadas.delete(msg.reply_to_message.message_id)
    return corregirCaptura(db, aCaptura, texto)
  }
  // Responder a un ítem del feed (citándolo, o con un número suelto al rato de recibirlo): lo puntúa.
  const aFeed = msg.reply_to_message ? feedEnviados.get(msg.reply_to_message.message_id) : ultimoFeed && Date.now() - ultimoFeed.en < 10 * 60_000 && texto && texto.length <= 300 && /^\s*[1-6](\s*$|\s+#|\s*[-–:.,]\s)/.test(texto) ? ultimoFeed.item : undefined
  if (aFeed && texto && (await puntuarDesdeCanal(db, aFeed, texto))) {
    if (msg.reply_to_message) feedEnviados.delete(msg.reply_to_message.message_id)
    return
  }
  // Responder a una pregunta que mandó: la contesta.
  const aPregunta = msg.reply_to_message ? preguntasEnviadas.get(msg.reply_to_message.message_id) : undefined
  if (aPregunta && texto) {
    await responderPregunta(db, aPregunta, texto)
    preguntasEnviadas.delete(msg.reply_to_message.message_id)
    await decir('Anotado. ✓')
    return siguientePregunta(db) ? mandarPregunta(db) : undefined
  }
  // Con una práctica de idioma abierta, lo que diga (audio o texto, sin links ni comandos) es su respuesta.
  const practica = practicaAbierta(db)
  const vozPractica = msg.voice ?? msg.audio
  if (practica && !msg.document && !msg.photo?.length && (vozPractica || (texto && !texto.startsWith('/') && !/https?:\/\//.test(texto)))) {
    if (vozPractica) {
      const { datos, nombre } = await bajarDe(vozPractica.file_id)
      return responderPracticaTelegram(db, practica.aprendizajeId, { audio: datos, nombreAudio: nombre.endsWith('.oga') ? nombre.replace(/\.oga$/, '.ogg') : nombre, segundos: vozPractica.duration ?? null })
    }
    return responderPracticaTelegram(db, practica.aprendizajeId, { texto })
  }
  // Después de /sueno, lo siguiente que diga (texto o audio) es el sueño.
  const vozSueno = msg.voice ?? msg.audio
  if (esperandoSueno && Date.now() - esperandoSueno < 10 * 60_000 && (vozSueno || (texto && !texto.startsWith('/')))) {
    if (vozSueno) { const { datos, nombre } = await bajarDe(vozSueno.file_id); return guardarSuenoTelegram(db, { audio: datos, nombreAudio: nombre.endsWith('.oga') ? nombre.replace(/\.oga$/, '.ogg') : nombre }) }
    return guardarSuenoTelegram(db, { texto })
  }
  if (texto && !texto.startsWith('/') && PARECE_SUENO.test(texto)) return guardarSuenoTelegram(db, { texto })
  // Hojas de cuaderno (Huion u otro): «/cuaderno [nombre]» (o «cuaderno», «hojas» solo) abre la tanda; las fotos van a Tandas.
  const abre = !msg.photo?.length && !msg.document && texto ? /^\/?(cuaderno|hojas)(?:@\w+)?(?:\s+(.+))?$/i.exec(texto.trim()) : null
  if (abre && (abre[2] || texto!.trim().startsWith('/') || /^(cuaderno|hojas)$/i.test(texto!.trim()))) {
    if (abre[2]) fijarAjuste(db, 'cuaderno_canal', abre[2].trim().slice(0, 60))
    hojas.hasta = Date.now() + 10 * 60_000
    return decir(`📓 Mandá las hojas (fotos o JPG, de a una o todas juntas): van al cuaderno «${nombreCuaderno(db)}» durante 10 minutos. Para otro cuaderno: /cuaderno y el nombre.`)
  }
  const imagenSuelta = msg.document && /^image\/(jpe?g|png|webp)$/i.test(String(msg.document.mime_type ?? '')) ? msg.document : null
  if (msg.photo?.length || imagenSuelta) {
    const enTanda = (msg.media_group_id && msg.media_group_id === hojas.grupo) || (Date.now() < hojas.hasta && !(texto ?? '').trim())
    if (enTanda || (texto && MARCA_CUADERNO.test(texto))) {
      for (const id of imagenSuelta ? [imagenSuelta.file_id] : fotosDe(msg)) {
        const { datos, nombre } = await bajarDe(id)
        await hojaDeCuaderno(db, datos, imagenSuelta?.file_name ?? nombre, msg.media_group_id ?? null)
      }
      return
    }
  }
  if (texto?.startsWith('/')) {
    const [cmd] = texto.split(/\s+/)
    return comando(db, cmd.toLowerCase().replace(/@\w+$/, ''), texto.slice(cmd.length).trim())
  }
  // Un video (Fragua #165): a la cola, en orden; avisa por el mismo canal cuando termina. Con «diario» o «prensa» en
  // el texto, va al diario propio (páginas filmadas).
  const vid = msg.video ?? msg.video_note ?? (String(msg.document?.mime_type ?? '').startsWith('video/') ? msg.document : null)
  if (vid) {
    const { datos, nombre } = await bajarDe(vid.file_id)
    const canal = canalActual.getStore()
    const { item, antes } = (await import('./video.ts')).encolarVideo(db, datos, vid.file_name ?? nombre, { nota: texto ?? null, aviso: (t) => (canal ? conCanal(canal, () => decir(t)) : decir(t)) })
    return decir(`🎬 Recibido${item.modo === 'prensa' ? ': va al diario (lo leo página por página y lo traduzco)' : ''}. ${antes ? `Hay ${antes} antes en la cola; ` : ''}te aviso cuando esté.`)
  }
  if (msg.document) return archivo(db, msg.document, texto ?? '', reenvioDe(msg).reenviado)
  const voz = msg.voice ?? msg.audio
  if (voz) {
    // Cada audio queda anotado apenas llega (Fragua #328): si algo falla, no se pierde en silencio y el chat sabe en qué
    // estado está (no contesta «no me llegó»). Lo que él pida sobre él mientras tanto queda esperando.
    const A = await import('./audios-entrantes.ts')
    const ent = A.registrarAudio(db, { canal: nombreCanal(), nombre: String(voz.file_name ?? `nota de voz ${fechaLocal()} ${new Date().toTimeString().slice(0, 5)}`), duracion: voz.duration ?? null, tamano: voz.file_size ?? null, ref: voz.file_unique_id ?? voz.file_id })
    if ((voz.file_size ?? 0) > A.LIMITE_BOT) {
      A.marcar(db, ent.id, 'grande', { error: `pesa ${A.mb(voz.file_size)}; el bot baja hasta 20 MB` })
      return decir(`🎙 ${A.describir(ent)} pesa más de lo que ${nombreCanal()} me deja bajar (20 MB): no lo puedo escuchar. Mandámelo partido en dos, o subilo desde la app del celular. Lo que me pidas sobre ese audio queda esperando.`)
    }
    let datos: Buffer, nombre: string
    try { ({ datos, nombre } = await bajarDe(voz.file_id)) } catch (e) {
      const m = e instanceof Error ? e.message : String(e)
      A.marcar(db, ent.id, 'fallo', { error: m, intento: true })
      return decir(`⚠ No pude bajar ${A.describir(ent)}: ${m}. Mandámelo de nuevo (o subilo desde la app). Lo que me pidas sobre ese audio queda esperando.`)
    }
    const nombreAudio = nombre.endsWith('.oga') ? nombre.replace(/\.oga$/, '.ogg') : nombre
    A.marcar(db, ent.id, 'transcribiendo')
    let t: string, palabras: Palabra[]
    try { ({ texto: t, palabras } = await transcribirConTiempos(db, datos, nombreAudio, voz.duration ?? null)) } catch (e) {
      // Falló: el audio queda guardado y se reintenta solo (reintentarAudios); avisa con el nombre del archivo.
      const m = e instanceof Error ? e.message : String(e)
      A.guardarCopia(db, ent.id, datos, nombreAudio)
      A.marcar(db, ent.id, 'en_cola', { error: m, intento: true })
      return decir(`⏳ Recibí ${A.describir(ent)}, pero la transcripción falló (${m.slice(0, 160)}). Lo guardé y lo reintento solo; te aviso cuando esté. Lo que me pidas sobre ese audio queda esperando.`)
    }
    // A su Drive (carpeta Mastropiero/Audios), con la transcripción.
    void import('./google/drive.ts').then((d) => d.alDrive(db, { datos, nombre: nombreAudio, tipo: 'audio', origen: nombreCanal(), descripcion: t })).catch(() => {})
    if (!t.trim()) { A.marcar(db, ent.id, 'fallo', { error: 'no se entendió nada' }); return decir('No entendí el audio.') }
    A.marcar(db, ent.id, 'transcripto', { error: null })
    // Reenviado de otro chat: es la voz de otra persona (Fragua #431). No va como nota suya, ni a Sueños, ni a sus registros.
    const reenvio = reenvioDe(msg)
    // Fragua #459: si él enseñó su voz y la huella de este audio no es la suya, tampoco es suyo (aunque no diga reenviado).
    const VP = await import('./voz-propia.ts')
    // Fragua #395: frase por frase si hay tiempos; si no, con la huella del audio entero.
    const VN = await import('./voces-nota.ts')
    const oida = reenvio.reenviado ? null : await VN.oirNota(db, datos, palabras).catch(() => null)
    const ajenoPorVoz = !reenvio.reenviado && !!VP.vozPropia(db) && (oida ? oida.ajena : VP.esEl(db, VP.huellaDeAudio(datos)).es === false)
    if (reenvio.reenviado || ajenoPorVoz) {
      const a = await guardarAudioAjeno(db, t, { segundos: voz.duration ?? null, id: voz.file_unique_id ?? voz.file_id, nombre: reenvio.nombre ?? (reenvio.reenviado ? await VN.quienHabla(db, datos).catch(() => null) : oida?.quien ?? null) })
      const guardado = a.pieza ?? a.repetida?.id ?? null
      if (guardado) A.marcar(db, ent.id, 'transcripto', { piezaId: guardado })
      const quien = a.hablante ? `de ${a.hablante}${a.personaId ? '' : ' (no la tengo en tus personas)'}` : ajenoPorVoz ? 'de otra persona (no es su voz: la huella no coincide con la que él enseñó)' : 'de otra persona (no sé de quién: WhatsApp no lo dice)'
      const ordenes = A.tomarOrdenes(db, ent.id)
      const esperando = ordenes.length ? ` Mientras este audio llegaba te pidió: ${ordenes.map((x, i) => `${i + 1}) ${x}`).join(' ')} — hacelo ahora.` : ''
      return conversar(db, `(Audio ${ajenoPorVoz ? 'con otra voz' : 'reenviado'} ${quien}: NO es su voz ni lo dijo él; no le atribuyas nada de esto ni lo anotes como suyo.${guardado ? ` Quedó en su corpus como audio de un tercero [#${guardado}].` : ''} Si no sabés de quién es y importa, preguntale.${esperando}) Lo que dice el audio: ${t}`, { porVoz: true })
    }
    // Una nota puede traer otras voces (alguien con él, un video de fondo): se separan antes de guardarla, de destilarla y
    // de decidir qué es, y lo de los demás no se toma como suyo (Fragua #205). Si se oye otra voz, también en las cortas.
    const oidas = oida?.hayOtro ? await separarNota(db, t, { palabras, oida }).catch(() => null) : null
    const suya = oidas ? oidas.suyo : t
    // Un audio que cuenta un sueño («soñé que…») va a Sueños, no a la charla.
    if (PARECE_SUENO.test(suya)) return guardarSuenoTelegram(db, { texto: suya })
    // Una nota larga es material (una caminata pensando en voz alta): queda como pieza suya, además de lo que se haga con ella.
    const larga = (voz.duration ?? 0) >= 90 || t.length >= 900
    const voces = oidas ?? (larga && !oida?.hayOtro ? await separarNota(db, t, { palabras, oida }).catch(() => null) : null)
    const g = larga ? guardarNotaDeVoz(db, voces?.contenido ?? t, voz.duration ?? null, voz.file_unique_id ?? voz.file_id, voces ? voces.suyo : undefined) : null
    const pieza = g?.pieza ?? null
    if (PARECE_REGISTRO.test(suya) && (await registrarYContar(db, await clasificar(db, { texto: suya }).catch(() => null), { texto: suya }))) return
    if (g?.completada) await decir(`🎙 Completé la nota${g.completada.fecha ? ` del ${g.completada.fecha.slice(8, 10)}/${g.completada.fecha.slice(5, 7)}` : ''} (#${g.completada.id}): la que tenía había quedado cortada; ahora está entera.`)
    else if (g?.repetida) await decir(`🎙 Ya lo tenía: es la nota${g.repetida.fecha ? ` del ${g.repetida.fecha.slice(8, 10)}/${g.repetida.fecha.slice(5, 7)}` : ''} (#${g.repetida.id}). No la guardo de nuevo.`)
    else if (pieza) await decir(`🎙 Guardé tu nota de voz${voz.duration ? ` (${Math.max(1, Math.round(voz.duration / 60))} min)` : ''} en tu corpus, como tuya.`)
    const guardada = pieza ?? g?.completada?.id ?? g?.repetida?.id
    if (guardada) A.marcar(db, ent.id, 'transcripto', { piezaId: guardada })
    const otras = voces ? ` En la grabación había ${voces.fondo ? 'un video o una grabación de fondo' : 'otras voces'}: abajo va solo lo que dijo él; lo demás no es suyo.` : ''
    const dicho = voces ? voces.suyo || `(No se pudo saber qué parte dijo él. La grabación entera, con cada voz marcada:)\n${voces.contenido}` : t
    const ordenes = A.tomarOrdenes(db, ent.id)
    const esperando = ordenes.length ? ` Mientras este audio llegaba te pidió: ${ordenes.map((o, i) => `${i + 1}) ${o}`).join(' ')} — hacelo ahora.` : ''
    // Lo que trae para anotar (side quests, gastos, ideas) se da de alta acá, no queda librado a la respuesta (Fragua #413).
    const N = await import('./nota-anotaciones.ts')
    const anotado = guardada && (!voces || voces.suyo) ? N.textoAnotado(await N.anotarDeNota(db, voces?.suyo || t, { pieza: guardada })) : ''
    const avisoVoces = otras && !guardada ? `(Nota de voz por ${nombreCanal()}.${otras})\n` : ''
    return conversar(db, guardada ? `(Nota de voz por ${nombreCanal()}, ya guardada en su corpus [#${guardada}].${otras} ${anotado || 'No traía side quests, gastos ni ideas para anotar.'}${esperando}) ${dicho}` : esperando ? `${avisoVoces}(${esperando.trim()}) ${dicho}` : `${avisoVoces}${dicho}`, { porVoz: true })
  }
  if (msg.photo?.length) return recibirFotos(db, fotosDe(msg), texto, msg.media_group_id ?? null)
  if (texto && !/https?:\/\//.test(texto) && PARECE_REGISTRO.test(texto)) {
    if (await registrarYContar(db, await clasificar(db, { texto }).catch(() => null), { texto })) return
  }
  if (texto) {
    // Un link: se lee y se guarda en Markdown (y si es un sitio con índice, se rastrea); después lo charlamos.
    const { ES_MAPA, piezaEsCascara } = await import('./lector/index.ts')
    // El aviso de «me reenviaste esto» y la cita los pone el canal: ni su texto ni sus links son algo que él haya escrito.
    const suyo = sinContexto(texto)
    const links = linksDe(suyo).slice(0, 30)
    const link = links[0]
    if (!link) return conversar(db, texto)
    const cita = CITA.test(texto)
    if (!cita && !links.some((l) => ES_MAPA.test(l)) && !links.reduce((x, l) => x.split(l).join(' '), suyo).replace(/[^\p{L}\p{N}?]/gu, '')) return guardarLinksSolos(db, links)
    const nota = suyo.replace(link, '').trim()
    const g = await guardarLinkTelegram(db, link, nota)
    if (g) await decir(g.linea, [[{ texto: '📄 MD', dato: `md:p:${g.piezaId}` }]])
    // Un link de Maps es un lugar (Fragua #219): el nombre, la dirección y las coordenadas van al chat, que lo toma como
    // dónde estaba en lo que dictó en esos minutos (Fragua #218).
    const lugar = g && ES_MAPA.test(link) ? String((db.prepare('SELECT contenido FROM corpus WHERE id = ?').get(g.piezaId) as { contenido?: string } | undefined)?.contenido ?? '').replace(/^# /, '').replace(/\[Abrir en Google Maps\]\([^)]*\)/, '').replace(/\s*\n+\s*/g, ' · ').trim() : ''
    // Un link con un pedido («tirame 6 ideas para hacer», Fragua #467) es una orden sobre esa página, no algo para
    // archivar: el modelo recibe el pedido y el texto de la página para hacerlo en este turno.
    // Lo que dice un mensaje reenviado lo escribió otro: no es un pedido suyo.
    if (!lugar && pideAlgo(nota) && !REENVIADO.test(texto) && !reenvioDe(msg).reenviado) {
      const p = g ? (db.prepare('SELECT contenido, meta FROM corpus WHERE id = ?').get(g.piezaId) as { contenido: string | null; meta: string | null } | undefined) : undefined
      // Los links de adentro de la página no son suyos: se guardan solo los otros que mandó él.
      return conversar(db, pedidoConLink(nombreCanal(), link, cita ? texto.replace(link, '').trim() : nota, g, p?.contenido ?? '', piezaEsCascara(p?.meta)), { pedido: true, links: links.slice(1) })
    }
    return conversar(db, `Te comparto esto por ${nombreCanal()}:\n${texto}${lugar ? `\n(📍 Es un lugar de Google Maps: ${lugar}. Si en estos minutos dictó algo, es de ahí.)` : g ? `\n(Ya quedó guardado en el corpus como pieza #${g.piezaId}: «${g.titulo}». No me preguntes si lo guardás.)` : ''}`, { links: links.slice(1) })
  }
}

/** El texto sin lo que le suma el canal adelante (whatsapp.ts, contextoDe): que lo reenvió o a qué responde. */
const CITA = /^\(Respondés a esto que te dije:/m
const REENVIADO = /^\(Me reenviaste esto desde otro chat:/m
export const sinContexto = (t: string) => t.replace(/^\((?:Me reenviaste esto desde otro chat:|Respondés a esto que te dije:)[^\n]*\)[ \t]*$/gm, '').trim()

/** ¿Lo que acompaña a un link es un pedido (y no una etiqueta o nada)? Una pregunta, un imperativo o una frase de 3 palabras. */
export function pideAlgo(nota: string): boolean {
  const t = nota.trim()
  if (!t) return false
  if (t.includes('?')) return true
  if (/(?<!\p{L})(tir[aá]me|d[aá]me|hac[eé](me|lo)?|arm[aá](me|lo)?|resum[ií](me|lo)?|explic[aá](me|lo)?|dec[ií]me|cont[aá]me|pas[aá]me|busc[aá]|compar[aá]|propon[eé]|sac[aá](me)?|escrib[ií](me)?|list[aá](me)?|analiz[aá](lo)?|traduc[ií](lo|me)?|revis[aá](lo)?|opin[aá]|gener[aá]|cre[aá]|ideas?)(?!\p{L})/iu.test(t)) return true
  return t.split(/\s+/).filter((w) => /\p{L}/u.test(w)).length >= 3
}

/** El turno de un link con pedido: el pedido primero, después la página (recortada) para hacerlo sin ir a buscarla. */
export function pedidoConLink(canal: string, link: string, nota: string, g: { piezaId: number; titulo: string } | null, pagina: string, cascara = false): string {
  const cuerpo = pagina.trim().slice(0, 12_000)
  return [
    `Por ${canal} me pasó un link y me pidió: «${nota}».`,
    `Hacé eso ahora, en esta respuesta, con lo que dice la página; no alcanza con avisar que se guardó.`,
    g ? `(El link ya quedó guardado en su corpus como pieza #${g.piezaId}: «${g.titulo}».)` : `(No pude leer la página: ${link}. Hacé lo que puedas con el link y decile qué faltó.)`,
    cuerpo ? `\nLo que dice la página${pagina.trim().length > cuerpo.length ? ' (el principio; el resto, con leer_pagina)' : ''}:\n${cuerpo}` : '',
    cascara ? '\n(De la página salió muy poco texto: puede ser solo el título o la vista previa. Si no alcanza para lo que pidió, decíselo en vez de adivinar.)' : '',
  ].filter(Boolean).join('\n')
}

let offset = 0
/** El bucle de long polling: pregunta, procesa de a una (en orden), y vuelve a preguntar. */
/**
 * Cuánto esperar después de fallar n veces seguidas. Un 409 (otra instancia con el mismo bot) espera largo: 1, 2, 4 y
 * hasta 10 minutos. Lo demás (timeout, fetch failed, 5xx) es pasajero: 5, 10, 20 y hasta 2 minutos.
 */
export function esperaTelegram(conflicto: boolean, seguidas: number): number {
  return conflicto ? Math.min(600_000, 60_000 * 2 ** Math.max(0, seguidas - 1)) : Math.min(120_000, 5_000 * 2 ** Math.max(0, seguidas - 1))
}
export const AVISO_OTRA_INSTANCIA = 'Otra instancia está escuchando este bot (¿la compu y la nube a la vez?). Dejá Telegram prendido en una sola.'
const racha = { conflictos: 0, fallas: 0, colgados: 0, desde: 0, dicho: false }
/** Cortes de red que se resuelven solos: no cuentan como error hasta que se repiten. */
export const esPasajero = (m: string) => /aborted due to timeout|timed? ?out|fetch failed|ECONNRESET|ETIMEDOUT|EAI_AGAIN|ENOTFOUND|socket hang up|other side closed|\b5\d\d\b|Bad Gateway|Gateway Timeout/i.test(m)
export const TELEGRAM_FALLAS_ERROR = 3
/** Antes de esto, un corte de red se arregla solo y no es noticia. */
export const TELEGRAM_CORTE_MS = 5 * 60_000
/**
 * Un álbum llega como un mensaje por foto (Fragua #488): se junta en uno, para leer las fotos en orden y contestar una
 * vez. Si lo último de la tanda es de un álbum, puede faltar el resto: se pregunta una vez más, sin esperar.
 */
export async function albumesJuntos(us: any[]): Promise<any[]> {
  const grupoDe = (u: any) => (u?.message?.photo?.length ? u.message.media_group_id : null) ?? null
  if (us.length && grupoDe(us.at(-1))) {
    const mas = await pedir('getUpdates', { offset: us.at(-1).update_id + 1, timeout: 1, allowed_updates: ['message', 'edited_message', 'callback_query'] }).catch(() => null)
    const nuevos = (mas?.ok !== false && Array.isArray(mas?.result) ? mas.result : []).filter((u: any) => u.update_id > us.at(-1).update_id)
    us = [...us, ...nuevos]
  }
  const out: any[] = []
  for (const u of us) {
    const g = grupoDe(u)
    const antes = out.at(-1)
    if (!g || grupoDe(antes) !== g) { out.push(u); continue }
    const album = [...(antes.message.album ?? [antes.message.photo.at(-1).file_id]), u.message.photo.at(-1).file_id]
    const caption = [antes.message.caption, u.message.caption].filter(Boolean).join('\n') || undefined
    out[out.length - 1] = { ...antes, update_id: u.update_id, message: { ...antes.message, album, caption } }
  }
  return out
}
/** Una vuelta del polling; devuelve cuánto esperar antes de la siguiente (para los tests, sin timers). */
export async function vueltaTelegram(db: Db, ahora = Date.now()): Promise<number> {
  // El último mensaje ya procesado vive en la base: un servidor que recién arranca (un relevo) no vuelve a contestar
  // lo que ya contestó el anterior.
  if (!offset) offset = Number(ajuste(db, 'telegram_offset')) || 0
  try {
    // 25 s de long polling (antes 50): una conexión que la red corta en silencio se detecta en 40 s y no en 65 (Fragua #466).
    // Después de una que no volvió, la siguiente no espera novedades: contesta en el acto y dice si hay red (Fragua #490).
    const r = await pedir('getUpdates', { offset, timeout: racha.fallas || racha.colgados ? 0 : 25, allowed_updates: ['message', 'edited_message', 'callback_query'] })
    if (r?.ok === false && (r.error_code === 409 || /conflict/i.test(r.description ?? ''))) {
      // Otra instancia escucha el mismo bot: las dos contestarían lo mismo. Se avisa UNA vez por racha y se espera cada vez más.
      racha.conflictos++
      estado.ultimoError = AVISO_OTRA_INSTANCIA
      if (racha.conflictos === 1) registrarError(db, 'servidor', `telegram: ${AVISO_OTRA_INSTANCIA}`)
      return esperaTelegram(true, racha.conflictos)
    }
    // 429 (Fragua #202): Telegram dice cuánto esperar; se espera eso y se sigue, sin contarlo como falla ni loguearlo.
    if (r?.ok === false && r.error_code === 429) return Math.min(60, Math.max(1, Number(r.parameters?.retry_after) || 5)) * 1000
    if (r?.ok === false) throw new Error(r.description ?? 'Telegram dijo que no')
    if (racha.conflictos || racha.fallas) console.log(`  telegram: volvió a andar${racha.desde ? ` (${Math.round((ahora - racha.desde) / 60_000)} min sin respuesta)` : ''}`)
    const habiaCorte = racha.fallas > 0
    racha.conflictos = 0
    racha.fallas = 0
    racha.colgados = 0
    racha.desde = 0
    racha.dicho = false
    estado.ultimoError = null
    if (habiaCorte && sinEntregar.length) void entregarPendientes()
    for (const u of await albumesJuntos(r.result ?? [])) {
      offset = u.update_id + 1
      fijarAjuste(db, 'telegram_offset', String(offset))
      await procesarActualizacion(db, u).catch((e) => decir(`Se me trabó algo: ${e instanceof Error ? e.message : e}`))
    }
    return 300
  } catch (e) {
    // Un corte (timeout, sin red, 5xx) no es otra instancia: se reintenta con espera creciente y se loguea solo la primera.
    const motivo = e instanceof Error ? e.message : String(e)
    // Un long polling que se quedó colgado (la red cerró la conexión callada) es lo mismo que una respuesta sin novedades
    // (Fragua #490): se vuelve a preguntar ya, sin contarlo como falla. Si esa tampoco vuelve, entonces sí.
    if (!racha.fallas && !racha.colgados && /aborted due to timeout|timed? ?out/i.test(motivo)) { racha.colgados++; estado.ultimoError = null; return 300 }
    racha.fallas++
    if (racha.fallas === 1) racha.desde = ahora
    estado.ultimoError = motivo
    // Un corte pasajero (timeout, sin red, 5xx) que la vuelta siguiente resuelve no es un error (Fragua #265): va al log y
    // recién cuenta como error si se repite y ya lleva TELEGRAM_CORTE_MS (Fragua #490). Lo demás, a la primera.
    if (!esPasajero(estado.ultimoError)) { if (racha.fallas === 1) console.error('  telegram:', estado.ultimoError) }
    else if (!racha.dicho && racha.fallas >= TELEGRAM_FALLAS_ERROR && ahora - racha.desde >= TELEGRAM_CORTE_MS) { racha.dicho = true; console.error(`  telegram: escuchar (getUpdates): ${estado.ultimoError} (${racha.fallas} veces seguidas, ${Math.max(1, Math.round((ahora - racha.desde) / 60_000))} min sin respuesta; sigo reintentando${sinEntregar.length ? ` y guardo ${sinEntregar.length} mensaje${sinEntregar.length === 1 ? '' : 's'} para cuando vuelva` : ''})`) }
    else if (racha.fallas === 1) console.log('  telegram (pasajero, reintento):', estado.ultimoError)
    return esperaTelegram(false, racha.fallas)
  }
}
export function escucharTelegram(db: Db) {
  if (estado.escuchando || !telegramActivo()) return
  estado.escuchando = true
  void pedir('setMyCommands', { commands: COMANDOS.map(([command, description]) => ({ command, description })) }).catch(() => {})
  const vuelta = async () => {
    const espera = await vueltaTelegram(db)
    if (estado.escuchando) setTimeout(vuelta, espera)
  }
  void vuelta()
}
export function dejarDeEscuchar() {
  estado.escuchando = false
}

// ─── los audios que quedaron en cola (Fragua #328) ────────────────────────

/**
 * Cada tanto: los audios cuya transcripción falló se reintentan desde la copia guardada (hasta 5 veces). Cuando uno
 * sale, queda como nota suya, se avisa con su nombre y se hace lo que él pidió sobre ese audio mientras esperaba.
 */
export async function reintentarAudios(db: Db, ahora = Date.now()): Promise<number> {
  const A = await import('./audios-entrantes.ts')
  let hechos = 0
  for (const a of A.sinResolver(db, ahora).filter((x) => x.estado === 'en_cola' && x.archivo)) {
    if (a.intentos >= A.MAX_INTENTOS) {
      A.marcar(db, a.id, 'fallo', { error: `${a.error ?? 'no se pudo transcribir'} (${a.intentos} intentos)` })
      mensajeDeMastropiero(db, conversacionHoy(db).id, `⚠ No pude transcribir ${A.describir(a)} después de ${a.intentos} intentos (${(a.error ?? '').slice(0, 160)}). Mandámelo de nuevo o subilo desde la app.${a.ordenes.length ? ` Lo que pediste sobre él sigue anotado: ${a.ordenes.join(' · ')}.` : ''}`, { canales: true })
      continue
    }
    let datos: Buffer
    try { datos = fs.readFileSync(a.archivo!) } catch { A.marcar(db, a.id, 'fallo', { error: 'la copia guardada ya no está' }); continue }
    A.marcar(db, a.id, 'transcribiendo')
    let t: string, palabras: Palabra[]
    try { ({ texto: t, palabras } = await transcribirConTiempos(db, datos, a.archivo!, a.duracion)) } catch (e) {
      A.marcar(db, a.id, 'en_cola', { error: e instanceof Error ? e.message : String(e), intento: true })
      continue
    }
    if (!t.trim()) { A.marcar(db, a.id, 'fallo', { error: 'no se entendió nada' }); continue }
    // Igual que si hubiera llegado bien la primera vez: lo de otra voz no queda como suyo (Fragua #395).
    const oida = await (await import('./voces-nota.ts')).oirNota(db, datos, palabras).catch(() => null)
    const voces = oida?.hayOtro && !oida.ajena ? await separarNota(db, t, { palabras, oida }).catch(() => null) : null
    const suyo = oida?.ajena ? '' : voces ? voces.suyo : t
    const g: { pieza: number | null; repetida: { id: number } | null } = oida?.ajena ? await guardarAudioAjeno(db, t, { segundos: a.duracion, id: a.ref, nombre: oida.quien }) : guardarNotaDeVoz(db, voces?.contenido ?? t, a.duracion, a.ref, voces ? voces.suyo : undefined)
    const pieza = g.pieza ?? g.repetida?.id ?? null
    A.marcar(db, a.id, 'transcripto', { error: null, piezaId: pieza })
    A.borrarCopia(db, a.id)
    void import('./google/drive.ts').then((d) => d.alDrive(db, { datos, nombre: a.nombre, tipo: 'audio', origen: a.canal, descripcion: t })).catch(() => {})
    hechos++
    // Lo que trae para anotar, igual que si hubiera llegado bien la primera vez (Fragua #413).
    if (pieza && suyo) { const N = await import('./nota-anotaciones.ts'); const an = N.textoAnotado(await N.anotarDeNota(db, suyo, { pieza })); if (an) mensajeDeMastropiero(db, conversacionHoy(db).id, `🎙 ${an.replace(/ No lo vuelvas a anotar: contáselo\.$/, '')}`, { canales: true }) }
    const ordenes = A.tomarOrdenes(db, a.id)
    mensajeDeMastropiero(db, conversacionHoy(db).id, `🎙 Ya transcribí ${A.describir(a)}${pieza ? `: quedó en tu corpus [#${pieza}]` : ''}.${ordenes.length ? ' Ahora hago lo que me pediste sobre él.' : ''}`, { canales: true })
    if (ordenes.length) await enviar(db, conversacionHoy(db).id, `(Llegó la transcripción de ${A.describir(a)}${pieza ? `, guardada en su corpus [#${pieza}]` : ''}. Mientras llegaba pidió: ${ordenes.map((o, i) => `${i + 1}) ${o}`).join(' ')} — hacelo ahora, con esa transcripción.)\n\n${t.slice(0, 20_000)}`, { via: 'encargo' }).catch((e) => console.error('  audios:', e instanceof Error ? e.message : e))
  }
  return hechos
}
