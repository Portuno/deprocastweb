/**
 * La quema nocturna (Fragua #450): las horas de audio que quedan en su Drive se procesan de noche, en la nube.
 *  1. Busca los audios de su Drive que todavía no pasaron (los que llegaron por Telegram o WhatsApp ya se transcribieron
 *     al llegar: esos no).
 *  2. Transcribe cada uno por tramos de diez minutos y lo deja en el corpus (fuente «Audios de su Drive»).
 *  3. Lo criba con la escala 1–12 y lo cruza con sus 72 arquetipos (los que tienen oficio o lo que manejan). El valor es
 *     una estimación de la máquina: va en el meta de la pieza, no en su peso (el peso es su voto y la compuerta lo usa
 *     como evidencia).
 *  4. Regla dura: cada tanda deja algo que él use al día siguiente. Si con el presupuesto de la noche todavía no salió
 *     nada usable, sigue hasta el doble del presupuesto; lo usable (valor 7 o más y una cosa concreta para hacer) queda en
 *     Tareas humanas. Si igual no sale nada, el informe lo dice así, sin rellenar.
 *  5. A la mañana, el informe de la noche: qué dejó para hoy, qué fue lo mejor y cuánto queda.
 * El presupuesto (minutos de audio por noche) es el ajuste quema_minutos (120 de fábrica). Solo corre en la nube.
 */
import { ajuste, json, type Db } from './db.ts'

export const MINUTOS_DE_FABRICA = 120
export const VALOR_USABLE = 7
/** Lo más que se baja de un archivo: más que esto no se procesa (queda marcado «grande»). */
export const TAMANO_MAXIMO = 300 * 1024 * 1024
const MAX_INTENTOS = 3

export type AudioDrive = { id: string; nombre: string; mime: string; tamano: number | null; modificado: string | null; link: string | null; carpeta: string | null }
type Fuentes = {
  listar: (db: Db, max: number) => Promise<AudioDrive[]>
  bajar: (db: Db, id: string) => Promise<Buffer>
  transcribir: (db: Db, datos: Buffer, nombre: string) => Promise<{ texto: string; segundos: number | null }>
}
const reales: Fuentes = {
  listar: async (db, max) => (await import('./google/drive.ts')).listarAudios(db, max),
  bajar: async (db, id) => (await import('./google/drive.ts')).bajarArchivo(db, id),
  transcribir: async (db, datos, nombre) => {
    const A = await import('./audios-entrantes.ts')
    const { nanTranscribir } = await import('./nan.ts')
    const segundos = A.duracionDeAudio(datos, nombre)
    return { texto: await A.transcribirPorTramos(datos, nombre, segundos, (d, n) => nanTranscribir(db, d, n)), segundos }
  },
}
let fuentes: Fuentes = reales
export function _probarQuema(f: Partial<Fuentes> | null) { fuentes = f ? { ...reales, ...f } : reales }

function asegurar(db: Db) {
  db.exec(`CREATE TABLE IF NOT EXISTS quema_audios (
    file_id TEXT PRIMARY KEY, nombre TEXT NOT NULL, carpeta TEXT, tamano INTEGER, modificado TEXT, link TEXT,
    estado TEXT NOT NULL DEFAULT 'pendiente',   -- pendiente | hecho | grande | fallo
    pieza_id INTEGER, segundos REAL, valor INTEGER, arquetipos TEXT, resumen TEXT, para_manana TEXT, error TEXT, intentos INTEGER NOT NULL DEFAULT 0,
    noche TEXT, en INTEGER NOT NULL, hecho_en INTEGER);
  CREATE INDEX IF NOT EXISTS quema_audios_estado ON quema_audios (estado, modificado);
  CREATE TABLE IF NOT EXISTS quema_noches (noche TEXT PRIMARY KEY, audios INTEGER NOT NULL, minutos REAL NOT NULL, usables INTEGER NOT NULL, informe TEXT NOT NULL, avisada INTEGER NOT NULL DEFAULT 0, en INTEGER NOT NULL);`)
}

/** Anota los audios nuevos de su Drive (sin procesarlos). Devuelve cuántos sumó. */
export async function buscarAudios(db: Db, ahora = Date.now(), max = 2000): Promise<number> {
  asegurar(db)
  const audios = await fuentes.listar(db, max)
  // Lo que subió Deprocast (los audios de Telegram y WhatsApp) ya se transcribió al llegar.
  const subidos = new Set<string>()
  // La cola se vacía a los 30 días; adjuntos_drive queda. Sin mirar las dos, una pista con la voz de una IA (charlas-ia.ts)
  // volvería a entrar un mes después como dicha por él.
  for (const t of ['drive_cola', 'adjuntos_drive']) {
    try { for (const r of db.prepare(`SELECT file_id FROM ${t} WHERE file_id IS NOT NULL`).all() as { file_id: string }[]) subidos.add(r.file_id) } catch { /* sin esa tabla */ }
  }
  const ins = db.prepare(`INSERT OR IGNORE INTO quema_audios (file_id, nombre, carpeta, tamano, modificado, link, en) VALUES (?, ?, ?, ?, ?, ?, ?)`)
  let n = 0
  for (const a of audios) if (!subidos.has(a.id)) n += Number(ins.run(a.id, a.nombre, a.carpeta, a.tamano, a.modificado, a.link, ahora).changes)
  return n
}

type Arquetipo = { n: number; oficio: string; maneja: string | null }
function arquetipos(db: Db): Arquetipo[] {
  try {
    return (db.prepare(`SELECT n, COALESCE(oficio, 'arquetipo ' || n) AS oficio, maneja FROM arquetipo_fichas WHERE COALESCE(oficio, maneja) IS NOT NULL ORDER BY n`).all() as Arquetipo[])
  } catch { return [] }
}

const SISTEMA = (arqs: Arquetipo[]) => `Te paso la transcripción de un audio de la persona (puede ser una nota suya, una charla o una reunión grabada). Cribalo con su escala del 1 al 12:
1 a 3 = ruido, no le sirve; 4 a 6 = vale guardarlo; 7 a 9 = tiene algo que conviene volver a ver; 10 a 12 = pide una acción.
${arqs.length ? `Cruzalo con sus arquetipos (número: oficio — qué maneja) y decí a cuáles les toca (ninguno si no le toca a ninguno):\n${arqs.map((a) => `${a.n}: ${a.oficio}${a.maneja ? ` — ${a.maneja}` : ''}`).join('\n')}\n` : ''}«para_manana»: UNA cosa concreta que él pueda usar mañana sacada de este audio (una decisión, una tarea, una idea para un proyecto, a quién escribir), dicha en una línea que empiece con un verbo. Si el audio no deja nada así, null: no inventes.
Castellano rioplatense, sin adornos.
Forma: {"titulo": string, "resumen": string, "valor": number, "arquetipos": number[], "para_manana": string | null}`

/** Procesa un audio anotado: bajar, transcribir, corpus, cribar y cruzar. */
async function procesar(db: Db, a: { file_id: string; nombre: string; carpeta: string | null; tamano: number | null; link: string | null; modificado: string | null }, noche: string, arqs: Arquetipo[], ahora: number) {
  const marcar = (estado: string, error: string | null) =>
    db.prepare(`UPDATE quema_audios SET estado = ?, error = ?, intentos = intentos + 1, noche = ? WHERE file_id = ?`).run(estado, error, noche, a.file_id)
  if ((a.tamano ?? 0) > TAMANO_MAXIMO) { marcar('grande', `pesa ${Math.round((a.tamano ?? 0) / 1024 / 1024)} MB`); return null }
  let t: { texto: string; segundos: number | null }
  try {
    t = await fuentes.transcribir(db, await fuentes.bajar(db, a.file_id), a.nombre)
  } catch (e) {
    const intentos = (db.prepare('SELECT intentos FROM quema_audios WHERE file_id = ?').get(a.file_id) as { intentos: number }).intentos + 1
    marcar(intentos >= MAX_INTENTOS ? 'fallo' : 'pendiente', e instanceof Error ? e.message.slice(0, 300) : String(e))
    return null
  }
  const texto = t.texto.trim()
  const { asegurarFuente } = await import('./corpus.ts')
  const { ingerir } = await import('./mastropiero.ts')
  const { pedirJson } = await import('./modelo.ts')
  let d: { titulo?: string; resumen?: string; valor?: number; arquetipos?: number[]; para_manana?: string | null } = {}
  if (texto) {
    try {
      d = (await pedirJson<typeof d>({ db, clase: 'mastropiero', agenteId: 'quema' }, SISTEMA(arqs), `Archivo: ${a.nombre}${a.carpeta ? ` (carpeta ${a.carpeta})` : ''}\n\n${texto.slice(0, 14_000)}`, { temperatura: 0.2, maxTokens: 700 })).datos ?? {}
    } catch { d = {} } // sin criba hoy: la transcripción igual queda
  }
  const valor = Number.isFinite(Number(d.valor)) ? Math.max(1, Math.min(12, Math.round(Number(d.valor)))) : null
  const validos = new Set(arqs.map((x) => x.n))
  const arq = [...new Set((Array.isArray(d.arquetipos) ? d.arquetipos : []).map(Number).filter((n) => validos.has(n)))].slice(0, 4)
  const paraManana = typeof d.para_manana === 'string' && d.para_manana.trim() ? d.para_manana.trim().slice(0, 300) : null
  const resumen = typeof d.resumen === 'string' ? d.resumen.trim().slice(0, 1000) : null
  let piezaId: number | null = null
  if (texto) {
    asegurarFuente(db, { id: 'drive-audio', nombre: 'Audios de su Drive', nivel: 'propia', descripcion: 'Los audios de su Drive, transcriptos de noche (la quema, Fragua #450).' })
    const titulo = (typeof d.titulo === 'string' && d.titulo.trim()) || a.nombre.replace(/\.[a-z0-9]+$/i, '')
    piezaId = ingerir(db, {
      fuente: 'drive-audio', nivel: 'propia', titulo, contenido: texto, url: a.link, fecha: a.modificado?.slice(0, 10) ?? null, origenId: `drive-audio:${a.file_id}`,
      dominio: a.carpeta || null, meta: { quema: { valor, arquetipos: arq, resumen, paraManana, noche, archivo: a.nombre } },
    }, ahora).corpusId ?? null
  }
  db.prepare(`UPDATE quema_audios SET estado = 'hecho', pieza_id = ?, segundos = ?, valor = ?, arquetipos = ?, resumen = ?, para_manana = ?, error = NULL, noche = ?, hecho_en = ? WHERE file_id = ?`)
    .run(piezaId, t.segundos, valor, JSON.stringify(arq), resumen, paraManana, noche, ahora, a.file_id)
  return { piezaId, segundos: t.segundos ?? 0, valor, paraManana }
}

/**
 * La tanda de una noche. Con el presupuesto de minutos; si al llegar no salió nada usable, sigue hasta el doble. Lo
 * usable va a Tareas humanas. Devuelve el informe (que se manda a la mañana), o null si no había nada que quemar.
 */
export async function quemar(db: Db, noche: string, ahora = Date.now()) {
  asegurar(db)
  if (db.prepare('SELECT 1 FROM quema_noches WHERE noche = ?').get(noche)) return null // ya se quemó esta noche
  try { await buscarAudios(db, ahora) } catch { /* sin Google hoy: lo ya anotado igual se procesa */ }
  const presupuesto = Math.max(0, Number(ajuste(db, 'quema_minutos') ?? MINUTOS_DE_FABRICA) || 0) * 60
  if (!presupuesto) return null
  const arqs = arquetipos(db)
  const siguiente = db.prepare(`SELECT file_id, nombre, carpeta, tamano, link, modificado FROM quema_audios WHERE estado = 'pendiente' AND (noche IS NULL OR noche != ?) ORDER BY COALESCE(modificado, '') DESC LIMIT 1`)
  let segundos = 0, audios = 0, usables = 0
  for (;;) {
    if (segundos >= presupuesto * (usables ? 1 : 2)) break
    const a = siguiente.get(noche) as Parameters<typeof procesar>[1] | undefined
    if (!a) break
    const r = await procesar(db, a, noche, arqs, ahora)
    if (!r) continue
    audios++
    segundos += r.segundos || 60 // sin duración medida, cuenta un minuto
    if (r.paraManana && (r.valor ?? 0) >= VALOR_USABLE) usables++
  }
  if (!audios) return null
  // Lo usable, a Tareas humanas (lo de más valor primero, tres como mucho).
  const { anotarEnTablero } = await import('./fragua-destinos.ts')
  const deLaNoche = db.prepare(`SELECT nombre, pieza_id, valor, arquetipos, resumen, para_manana FROM quema_audios WHERE noche = ? AND estado = 'hecho' ORDER BY COALESCE(valor, 0) DESC`).all(noche) as { nombre: string; pieza_id: number | null; valor: number | null; arquetipos: string; resumen: string | null; para_manana: string | null }[]
  const paraHoy = deLaNoche.filter((x) => x.para_manana && (x.valor ?? 0) >= VALOR_USABLE).slice(0, 3)
  for (const x of paraHoy) {
    try { anotarEnTablero(db, { destino: 'humanas', titulo: x.para_manana!, detalle: `Del audio «${x.nombre}»${x.pieza_id ? ` [#${x.pieza_id}]` : ''} (valor ${x.valor}).${x.resumen ? ` ${x.resumen}` : ''}`, prioridad: (x.valor ?? 0) >= 10 ? 'alta' : 'media', origen: 'quema' }, ahora) } catch { /* el tablero no está: queda en el informe */ }
  }
  const nombres = new Map(arqs.map((a) => [a.n, a.oficio]))
  const quedan = db.prepare(`SELECT COUNT(*) AS n FROM quema_audios WHERE estado = 'pendiente'`).get() as { n: number }
  const mejor = deLaNoche[0]
  const minutos = Math.round(segundos / 60)
  const informe = [
    `🔥 **La quema de anoche**: ${audios} audio${audios === 1 ? '' : 's'} (${minutos} min).`,
    paraHoy.length ? `\nPara hoy:\n${paraHoy.map((x) => `• ${x.para_manana}${x.pieza_id ? ` [#${x.pieza_id}]` : ''}`).join('\n')}\n(Están en Tareas humanas.)` : '\nEsta tanda no dejó nada usable para hoy: lo que había era para guardar.',
    mejor?.valor ? `\nLo mejor: «${mejor.nombre}» (${mejor.valor}${json<number[]>(mejor.arquetipos, []).length ? `, ${json<number[]>(mejor.arquetipos, []).map((n) => nombres.get(n)).filter(Boolean).join(', ')}` : ''})${mejor.pieza_id ? ` [#${mejor.pieza_id}]` : ''}.` : '',
    quedan.n ? `Quedan ${quedan.n} audio${quedan.n === 1 ? '' : 's'} sin quemar.` : 'No queda audio sin quemar en tu Drive.',
  ].filter(Boolean).join('\n')
  db.prepare(`INSERT INTO quema_noches (noche, audios, minutos, usables, informe, en) VALUES (?, ?, ?, ?, ?, ?)`).run(noche, audios, minutos, paraHoy.length, informe, ahora)
  return { audios, minutos, usables: paraHoy.length, informe }
}

/** El informe de la última noche que todavía no se le mandó (una vez). */
export function informeDeLaNoche(db: Db): string | null {
  asegurar(db)
  const r = db.prepare(`SELECT noche, informe FROM quema_noches WHERE avisada = 0 ORDER BY noche DESC LIMIT 1`).get() as { noche: string; informe: string } | undefined
  if (!r) return null
  db.prepare('UPDATE quema_noches SET avisada = 1 WHERE avisada = 0').run()
  return r.informe
}

/** Cómo va: lo quemado, lo que queda y lo que no se pudo. */
export function estadoQuema(db: Db) {
  asegurar(db)
  const por = Object.fromEntries((db.prepare(`SELECT estado, COUNT(*) AS n FROM quema_audios GROUP BY estado`).all() as { estado: string; n: number }[]).map((r) => [r.estado, r.n]))
  const noches = db.prepare(`SELECT noche, audios, minutos, usables FROM quema_noches ORDER BY noche DESC LIMIT 14`).all()
  return { pendientes: por.pendiente ?? 0, hechos: por.hecho ?? 0, grandes: por.grande ?? 0, fallos: por.fallo ?? 0, minutosPorNoche: Number(ajuste(db, 'quema_minutos') ?? MINUTOS_DE_FABRICA), noches }
}
