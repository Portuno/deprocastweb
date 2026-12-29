/**
 * Sus charlas de voz con IAs (Claude, ChatGPT, Gemini…), grabadas en la compu en dos pistas: el micrófono y lo que suena
 * en el sistema (scripts/grabar-charla.ts). Llegan en FLAC, sin pérdida, y se guardan tal como llegaron (con su sha-256):
 * en su Drive si está conectado, o acá si no.
 * - Cada pista se transcribe por separado, con tiempos. La del micrófono es él; la del sistema, la IA.
 * - LA REGLA: lo que dijo una IA nunca queda como dicho por él. Por eso cada charla deja dos piezas: lo suyo (nivel propia)
 *   y lo de la IA (nivel generada). Si el micrófono oyó los parlantes, ese eco se descarta; si en el micrófono suena otra
 *   persona (según su huella, voz-propia.ts), va como «otra voz» y tampoco es suyo.
 * - Más de una IA en la pista del sistema, o ninguna dicha: queda «sin identificar» y se le pregunta. No se adivina.
 */
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { spawn } from 'node:child_process'
import type { Db } from './db.ts'
import { asegurarFuente, piezaPorOrigen, insertar } from './corpus.ts'
import { agruparFrases, frases, rasgoDeTramo, type Frase, type Palabra } from './voces.ts'

const SR = 16000
/** Whisper recibe tramos de 10 minutos (19 MB en WAV), y así nunca hay una charla entera en memoria. */
const TRAMO = 600
export const MAX_PISTA = 300 * 1024 * 1024
export const SIN_IDENTIFICAR = 'IA sin identificar'

export type Pista = 'microfono' | 'sistema'
/** quien: 'el' y 'otro' salen del micrófono; 'ia', del sistema. voz: cuál de las voces del sistema (A, B…). */
export type Turno = { desde: number; hasta: number; quien: 'el' | 'otro' | 'ia'; voz: string | null; texto: string }
export type Charla = {
  id: number; inicio: number; fin: number; ia: string; para: string; espero: string
  estado: 'subiendo' | 'procesando' | 'lista' | 'fallo'; error: string | null
  sinIdentificar: boolean; voces: Record<string, string | null>; turnos: Turno[]
  audios: Record<Pista, { url: string; sha: string } | null>; piezaSuya: number | null; piezaIa: number | null
}

const listas = new WeakSet<Db>()
function esquema(db: Db) {
  if (listas.has(db)) return
  db.exec(`CREATE TABLE IF NOT EXISTS charlas_ia (
    id INTEGER PRIMARY KEY AUTOINCREMENT, clave TEXT NOT NULL UNIQUE, inicio INTEGER NOT NULL, fin INTEGER NOT NULL,
    ia TEXT NOT NULL, para TEXT NOT NULL, espero TEXT NOT NULL, estado TEXT NOT NULL DEFAULT 'subiendo', error TEXT,
    mic TEXT, mic_sha TEXT, sis TEXT, sis_sha TEXT, turnos TEXT, voces TEXT, pieza_suya INTEGER, pieza_ia INTEGER, creado INTEGER NOT NULL);
  CREATE INDEX IF NOT EXISTS charlas_ia_inicio ON charlas_ia(inicio);`)
  listas.add(db)
}
const audio = (a: string | null, sha: string | null) => (a ? { url: `/adjuntos/${a}`, sha: sha ?? '' } : null)
function deFila(r: any): Charla {
  const voces: Record<string, string | null> = JSON.parse(r.voces ?? '{}')
  return {
    id: r.id, inicio: r.inicio, fin: r.fin, ia: r.ia, para: r.para, espero: r.espero, estado: r.estado, error: r.error,
    sinIdentificar: r.estado === 'lista' && Object.values(voces).some((v) => !v), voces, turnos: JSON.parse(r.turnos ?? '[]'),
    audios: { microfono: audio(r.mic, r.mic_sha), sistema: audio(r.sis, r.sis_sha) }, piezaSuya: r.pieza_suya, piezaIa: r.pieza_ia,
  }
}
export function leerCharla(db: Db, id: number): Charla {
  esquema(db)
  const r = db.prepare('SELECT * FROM charlas_ia WHERE id = ?').get(id)
  if (!r) throw new Error('Esa charla no existe')
  return deFila(r)
}
/** La lista, sin los turnos (se piden al abrir una). */
export function listarCharlas(db: Db, limite = 200): Omit<Charla, 'turnos'>[] {
  esquema(db)
  return (db.prepare('SELECT * FROM charlas_ia ORDER BY inicio DESC LIMIT ?').all(limite) as any[]).map((r) => { const { turnos: _, ...c } = deFila(r); return c })
}

// ─── lo que llega del grabador ──────────────────────────────────────────

const corto = (v: unknown, n: number) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, n)
/** La ficha de la charla. La clave la pone el grabador: si reintenta, es la misma charla. */
export function crearCharla(db: Db, b: { clave?: unknown; inicio?: unknown; fin?: unknown; ia?: unknown; para?: unknown; espero?: unknown }, ahora = Date.now()): Charla {
  esquema(db)
  const clave = String(b.clave ?? ''), inicio = Number(b.inicio), fin = Number(b.fin)
  if (!/^[\w-]{8,64}$/.test(clave)) throw new Error('Falta la clave de la charla')
  if (!(inicio > 0 && fin >= inicio && fin <= ahora + 86_400_000)) throw new Error('La fecha de la charla no es válida')
  db.prepare('INSERT OR IGNORE INTO charlas_ia (clave, inicio, fin, ia, para, espero, creado) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(clave, inicio, fin, corto(b.ia, 80), corto(b.para, 500), corto(b.espero, 500), ahora)
  return leerCharla(db, (db.prepare('SELECT id FROM charlas_ia WHERE clave = ?').get(clave) as { id: number }).id)
}

/** Una pista, tal como se grabó. Con las dos, se transcribe. */
export async function recibirPista(db: Db, id: number, cual: string, datos: Buffer, sha: string): Promise<Charla> {
  const c = leerCharla(db, id)
  if (cual !== 'microfono' && cual !== 'sistema') throw new Error('La pista es «microfono» o «sistema»')
  const real = crypto.createHash('sha256').update(datos).digest('hex')
  if (real !== sha) throw new Error('El audio llegó distinto de como se grabó: subilo de nuevo')
  const ext = datos.subarray(0, 4).toString('latin1') === 'fLaC' ? 'flac' : datos.subarray(0, 4).toString('latin1') === 'RIFF' ? 'wav' : null
  if (!ext) throw new Error('La pista tiene que ser FLAC o WAV')
  const ya = c.audios[cual]
  if (ya && ya.sha !== sha) throw new Error('Esa pista ya está guardada y es otra: el original no se pisa')
  if (!ya) {
    const { dirAdjuntos } = await import('./chat/adjuntos.ts')
    const archivo = `charla-${id}-${cual}-${sha.slice(0, 12)}.${ext}`
    fs.mkdirSync(dirAdjuntos(), { recursive: true })
    const ruta = path.join(dirAdjuntos(), archivo)
    fs.writeFileSync(`${ruta}.tmp`, datos)
    fs.renameSync(`${ruta}.tmp`, ruta)
    const col = cual === 'microfono' ? 'mic' : 'sis'
    db.prepare(`UPDATE charlas_ia SET ${col} = ?, ${col}_sha = ? WHERE id = ?`).run(archivo, sha, id)
    // Lo que él manda vive en su Drive; la copia de acá se va recién cuando Drive la confirma. Sin Drive, queda acá.
    const D = await import('./google/drive.ts')
    D.alDrive(db, { datos, nombre: archivo, mime: `audio/${ext}`, tipo: 'audio', origen: `charla con ${c.ia || 'una IA'} · ${cual === 'microfono' ? 'él' : 'la IA'}`, adjunto: archivo })
  }
  db.prepare(`UPDATE charlas_ia SET estado = 'procesando' WHERE id = ? AND estado = 'subiendo' AND mic IS NOT NULL AND sis IS NOT NULL`).run(id)
  return leerCharla(db, id)
}

// ─── escuchar ───────────────────────────────────────────────────────────

type Transcripcion = { palabras: Palabra[]; segmentos?: { inicio: number; fin: number; texto: string }[] }
let transcribir = async (db: Db, wav: Buffer, nombre: string): Promise<Transcripcion> => (await import('./nan.ts')).nanTranscribirDetallado(db, wav, nombre, { palabras: true, segmentos: true })
let avisar = async (db: Db, texto: string, clave: string) => {
  const { conversacionHoy, mensajeDeMastropiero } = await import('./chat/index.ts')
  mensajeDeMastropiero(db, conversacionHoy(db).id, texto, { clave })
}
export function _probarCharlas(o: { transcribir?: typeof transcribir; avisar?: typeof avisar }) { if (o.transcribir) transcribir = o.transcribir; if (o.avisar) avisar = o.avisar }

function tramoPcm(ruta: string, desde: number): Promise<Int16Array> {
  return new Promise((listo, falla) => {
    const p = spawn('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-ss', String(desde), '-t', String(TRAMO), '-i', ruta, '-ac', '1', '-ar', String(SR), '-f', 's16le', 'pipe:1'], { windowsHide: true })
    const out: Buffer[] = []
    let err = ''
    p.stdout.on('data', (d: Buffer) => out.push(d))
    p.stderr.on('data', (d: Buffer) => { err += d })
    p.on('error', falla)
    p.on('close', (c) => {
      if (c !== 0) return falla(new Error(`ffmpeg no pudo leer la pista: ${err.slice(0, 200)}`))
      const b = Buffer.concat(out)
      listo(new Int16Array(b.buffer.slice(b.byteOffset, b.byteOffset + (b.length & ~1))))
    })
  })
}

const PASO = SR / 50
/**
 * Qué tramos de 20 ms suenan. Cada pista calla mientras habla el otro, y en el silencio Whisper inventa frases: sin esto,
 * un «gracias por ver el video» quedaría como dicho por él.
 */
function sonoros(m: Int16Array): boolean[] {
  const e: number[] = []
  for (let i = 0; i + PASO <= m.length; i += PASO) {
    let s = 0
    for (let j = i; j < i + PASO; j++) s += (m[j] / 32768) ** 2
    e.push(Math.max(-100, 10 * Math.log10(s / PASO || 1e-10)))
  }
  const piso = [...e].sort((a, b) => a - b)[Math.floor(e.length * 0.1)] ?? -100
  const umbral = Math.min(-40, Math.max(-60, piso + 8))
  return e.map((v) => v > umbral)
}
const suena = (s: boolean[], f: Frase) => {
  const xs = s.slice(Math.floor(f.desde * 50), Math.max(Math.floor(f.desde * 50) + 1, Math.ceil(f.hasta * 50)))
  return xs.filter(Boolean).length >= xs.length * 0.15 && xs.some(Boolean)
}

type Oida = Frase & { ajena?: boolean; rasgo?: ReturnType<typeof rasgoDeTramo> }
/** Las frases de una pista, con su tiempo en la charla entera. */
async function oirPista(db: Db, ruta: string, cual: Pista): Promise<{ frases: Oida[]; palabras: Palabra[] }> {
  const out: Oida[] = [], ps: Palabra[] = []
  const { wavDePcm } = await import('./llamadas-vivo.ts')
  for (let t = 0; ; t += TRAMO) {
    const m = await tramoPcm(ruta, t)
    const s = sonoros(m)
    // Menos de medio segundo de sonido en todo el tramo: no hay qué transcribir (ni qué pagar).
    if (s.filter(Boolean).length >= 25) {
      const r = await transcribir(db, wavDePcm(Buffer.from(m.buffer, m.byteOffset, m.byteLength), SR), `${cual}-${t}.wav`)
      const fs_ = (r.palabras.length ? frases(r.palabras) : (r.segmentos ?? []).map((x) => ({ desde: x.inicio, hasta: x.fin, texto: x.texto, palabras: x.texto.split(/\s+/).length })))
        .filter((f) => f.texto.trim() && suena(s, f))
      const marcas = cual === 'microfono' ? (await (await import('./voces-nota.ts')).marcarFrases(db, Float32Array.from(m, (v) => v / 32768), fs_))?.marcas : null
      for (const [i, f] of fs_.entries()) {
        const medio = (f.desde + f.hasta) / 2, mitad = Math.min(1.5, (f.hasta - f.desde) / 2)
        out.push({ ...f, desde: f.desde + t, hasta: f.hasta + t, ajena: marcas?.[i] === 'otro', rasgo: cual === 'sistema' ? rasgoDeTramo(m, medio - mitad, medio + mitad) : undefined })
        if (cual === 'sistema') await new Promise<void>((ok) => setImmediate(ok)) // medir la voz no traba el servidor
      }
      const dichas = r.palabras.length ? r.palabras : fs_.map((f) => ({ start: f.desde, end: f.hasta, word: f.texto }))
      for (const p of dichas) ps.push({ start: p.start + t, end: p.end + t, word: p.word })
    }
    if (m.length < TRAMO * SR) return { frases: out, palabras: ps }
  }
}

const letras = (t: string) => t.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').match(/[a-z0-9ñ]+/g) ?? []
/** ¿Lo que oyó el micrófono es la IA saliendo por los parlantes? Las mismas palabras, en el mismo momento. */
export function esEco(f: { desde: number; hasta: number; texto: string }, sistema: Palabra[]): boolean {
  const mias = letras(f.texto)
  const suyas = new Set(sistema.filter((p) => p.end >= f.desde - 0.4 && p.start <= f.hasta + 0.4).flatMap((p) => letras(p.word)))
  const iguales = mias.filter((w) => suyas.has(w)).length
  return mias.length > 0 && iguales / mias.length >= (mias.length < 3 ? 1 : 0.6)
}

/** Las IAs que él dijo que estaban («Claude y Gemini» son dos). */
export const iasDichas = (ia: string) => ia.split(/\s*[,;+&/]\s*|\s+y\s+/i).map((x) => x.trim()).filter(Boolean)

export function armarTurnos(mic: Oida[], sis: Oida[], palabrasSis: Palabra[], ia: string): { turnos: Turno[]; voces: Record<string, string | null> } {
  const g = agruparFrases(sis, sis.map((f) => f.rasgo ?? { tono: NaN, timbre: [], sonoros: 0 }))
  const sueltos: Turno[] = [
    ...mic.filter((f) => !esEco(f, palabrasSis)).map((f) => ({ desde: f.desde, hasta: f.hasta, quien: f.ajena ? 'otro' as const : 'el' as const, voz: null, texto: f.texto })),
    ...sis.map((f, i) => ({ desde: f.desde, hasta: f.hasta, quien: 'ia' as const, voz: g.dos ? 'AB'[g.etiquetas[i]] ?? 'A' : 'A', texto: f.texto })),
  ].sort((a, b) => a.desde - b.desde)
  const turnos: Turno[] = []
  for (const t of sueltos) {
    const u = turnos.at(-1)
    if (u && u.quien === t.quien && u.voz === t.voz && t.desde - u.hasta < 4) { u.hasta = Math.max(u.hasta, t.hasta); u.texto += ` ${t.texto}` } else turnos.push({ ...t })
  }
  const dichas = iasDichas(ia)
  const usadas = [...new Set(turnos.flatMap((t) => (t.voz ? [t.voz] : [])))].sort()
  // Un nombre solo se pone solo si hay una sola voz y él dijo una sola IA. Si no, lo dice él.
  return { turnos, voces: Object.fromEntries(usadas.map((v) => [v, usadas.length === 1 && dichas.length === 1 ? dichas[0] : null])) }
}

// ─── las dos piezas ─────────────────────────────────────────────────────

const reloj = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`
const nombreDe = (c: Pick<Charla, 'voces'>, voz: string | null) => (voz && c.voces[voz]) || SIN_IDENTIFICAR

/** Lo suyo y lo de la IA, cada cosa en su pieza. Al corregir quién es quién, se reescriben las mismas. */
async function guardarPiezas(db: Db, id: number, ahora = Date.now()) {
  const c = leerCharla(db, id)
  const nombres = [...new Set(Object.keys(c.voces).map((v) => nombreDe(c, v)))].join(' y ') || c.ia || SIN_IDENTIFICAR
  const cuando = new Date(c.inicio).toLocaleString('es-AR', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })
  const fecha = new Date(c.inicio).toISOString()
  const meta = { charla: { id, ia: nombres, para: c.para, espero: c.espero, inicio: c.inicio, fin: c.fin } }
  asegurarFuente(db, { id: 'charlas-ia', nombre: 'Charlas con IAs · lo suyo', nivel: 'propia', descripcion: 'Lo que él dijo en sus charlas de voz con IAs (la pista del micrófono).' })
  asegurarFuente(db, { id: 'charlas-ia-voz', nombre: 'Charlas con IAs · lo de la IA', nivel: 'generada', descripcion: 'Lo que contestaron las IAs en esas charlas (la pista del sistema). Nunca es algo que haya dicho él.' })
  const suyo = c.turnos.filter((t) => t.quien === 'el').map((t) => `[${reloj(t.desde)}] ${t.texto}`).join('\n')
  const deIa = c.turnos.filter((t) => t.quien === 'ia').map((t) => `[${reloj(t.desde)} · ${nombreDe(c, t.voz)}] ${t.texto}`).join('\n')
  const guardar = async (col: 'pieza_suya' | 'pieza_ia', titulo: string, contenido: string) => {
    const propia = col === 'pieza_suya', origenId = `charla-ia:${id}:${propia ? 'el' : 'ia'}`
    const ya = piezaPorOrigen(db, origenId)
    if (ya) {
      if (ya.contenido === contenido && ya.titulo === titulo) return
      for (const t of ['vectores', 'pasajes']) db.prepare(`DELETE FROM ${t} WHERE pieza_id = ?`).run(ya.id)
      if (contenido) db.prepare('UPDATE corpus SET titulo = ?, contenido = ?, autor = ?, meta = ? WHERE id = ?').run(titulo, contenido, propia ? null : nombres, JSON.stringify(meta), ya.id)
      else { (await import('./grabacion.ts')).sacarPieza(db, ya.id, { borrado: [], fallo: [] }); db.prepare(`UPDATE charlas_ia SET ${col} = NULL WHERE id = ?`).run(id) }
      return
    }
    if (!contenido) return
    const pieza = propia
      ? (await import('./mastropiero.ts')).ingerir(db, { fuente: 'charlas-ia', nivel: 'propia', titulo, contenido, fecha, dominio: 'charla-ia', origenId, meta }, ahora).corpusId
      : insertar(db, { fuente: 'charlas-ia-voz', nivel: 'generada', estado: 'disponible', titulo, contenido, fecha, autor: nombres, etiquetas: ['charla-ia'], origenId, meta }, ahora)
    db.prepare(`UPDATE charlas_ia SET ${col} = ? WHERE id = ?`).run(pieza, id)
  }
  await guardar('pieza_suya', `Lo que le dije a ${nombres} · ${cuando}`, suyo)
  await guardar('pieza_ia', `Lo que contestó ${nombres} · ${cuando}`, deIa)
}

async function rutaDe(db: Db, url: string): Promise<string> {
  const { dirAdjuntos } = await import('./chat/adjuntos.ts')
  const local = path.join(dirAdjuntos(), path.basename(url))
  const ruta = fs.existsSync(local) ? local : await (await import('./google/drive.ts')).adjuntoDePaso(db, path.basename(url))
  if (!ruta) throw new Error('No encuentro el audio (ni acá ni en Drive)')
  return ruta
}

async function procesarUna(db: Db, id: number) {
  const c = leerCharla(db, id)
  if (!c.audios.microfono || !c.audios.sistema) throw new Error('Falta una de las dos pistas')
  const mic = await oirPista(db, await rutaDe(db, c.audios.microfono.url), 'microfono')
  const sis = await oirPista(db, await rutaDe(db, c.audios.sistema.url), 'sistema')
  const r = armarTurnos(mic.frases, sis.frases, sis.palabras, c.ia)
  // Si la borró mientras se transcribía, no vuelve.
  if (!db.prepare(`UPDATE charlas_ia SET turnos = ?, voces = ?, estado = 'lista', error = NULL WHERE id = ?`).run(JSON.stringify(r.turnos), JSON.stringify(r.voces), id).changes) return
  await guardarPiezas(db, id)
  if (leerCharla(db, id).sinIdentificar) {
    const cuantas = Object.keys(r.voces).length
    await avisar(db, `En tu charla${c.ia ? ` con ${c.ia}` : ''} de las ${new Date(c.inicio).toTimeString().slice(0, 5)} ${cuantas > 1 ? 'oí más de una IA' : 'no sé qué IA habla'}. Decime quién es en Hoy → Charlas con IAs; hasta entonces queda «sin identificar».`, `charla-ia:${id}`)
      .catch((e) => console.error('  charla → aviso:', e instanceof Error ? e.message : e))
  }
}

const trabajando = new WeakMap<Db, Promise<void>>()
/** Transcribe lo que espera, de a una. Lo que quedó a medias al reiniciar sigue con esto mismo. */
export function procesarCharlas(db: Db): Promise<void> {
  esquema(db)
  const p = (trabajando.get(db) ?? Promise.resolve()).then(async () => {
    for (;;) {
      const r = db.prepare(`SELECT id FROM charlas_ia WHERE estado = 'procesando' ORDER BY id LIMIT 1`).get() as { id: number } | undefined
      if (!r) return
      try { await procesarUna(db, r.id) } catch (e) { db.prepare(`UPDATE charlas_ia SET estado = 'fallo', error = ? WHERE id = ?`).run((e instanceof Error ? e.message : String(e)).slice(0, 300), r.id) }
    }
  })
  trabajando.set(db, p)
  return p
}
export function reintentarCharla(db: Db, id: number): Charla {
  esquema(db)
  db.prepare(`UPDATE charlas_ia SET estado = 'procesando', error = NULL WHERE id = ? AND estado = 'fallo'`).run(id)
  void procesarCharlas(db)
  return leerCharla(db, id)
}

// ─── lo que dice él ─────────────────────────────────────────────────────

/** Quién es cada voz del sistema. Un nombre vacío la deja sin identificar. */
export async function identificarVoces(db: Db, id: number, nombres: Record<string, unknown>): Promise<Charla> {
  const c = leerCharla(db, id)
  if (c.estado !== 'lista') throw new Error('Esa charla todavía no está transcripta')
  for (const v of Object.keys(c.voces)) if (v in nombres) c.voces[v] = corto(nombres[v], 80) || null
  db.prepare('UPDATE charlas_ia SET voces = ? WHERE id = ?').run(JSON.stringify(c.voces), id)
  await guardarPiezas(db, id)
  return leerCharla(db, id)
}

/** Corregir de quién es un turno. Lo del sistema pasa de una voz a otra (o a una nueva), pero nunca a ser de él. */
export async function corregirTurno(db: Db, id: number, i: number, de: string): Promise<Charla> {
  const c = leerCharla(db, id)
  const t = c.turnos[i]
  if (c.estado !== 'lista' || !t) throw new Error('Ese turno no existe')
  if (t.quien === 'ia') {
    if (!/^[A-D]$/.test(de)) throw new Error('Lo que sonó en el sistema es de una IA: no puede quedar como tuyo')
    t.voz = de
  } else {
    if (de !== 'el' && de !== 'otro') throw new Error('Lo del micrófono es tuyo o de otra voz')
    t.quien = de
  }
  const usadas = [...new Set(c.turnos.flatMap((x) => (x.voz ? [x.voz] : [])))].sort()
  db.prepare('UPDATE charlas_ia SET turnos = ?, voces = ? WHERE id = ?').run(JSON.stringify(c.turnos), JSON.stringify(Object.fromEntries(usadas.map((v) => [v, c.voces[v] ?? null]))), id)
  await guardarPiezas(db, id)
  return leerCharla(db, id)
}

/** Borra la charla entera: las dos pistas (lo de Drive, a su papelera), las dos piezas y la ficha. */
export async function borrarCharla(db: Db, id: number): Promise<{ borrado: string[]; fallo: string[] }> {
  const c = leerCharla(db, id)
  const cuenta = { borrado: [] as string[], fallo: [] as string[] }
  const D = await import('./google/drive.ts')
  const { dirAdjuntos } = await import('./chat/adjuntos.ts')
  for (const a of Object.values(c.audios)) {
    if (!a) continue
    const archivo = path.basename(a.url), d = D.enDrive(db, archivo)
    try {
      if (d?.fileId) await D.borrarDeDrive(db, d.fileId)
      else if (d?.colaId) await D.borrarDeCola(db, d.colaId)
    } catch (e) { cuenta.fallo.push(`una pista en tu Drive (${e instanceof Error ? e.message : e})`); continue }
    D.olvidarAdjunto(db, archivo)
    fs.rmSync(path.join(dirAdjuntos(), archivo), { force: true })
    cuenta.borrado.push('una pista')
  }
  // Si una pista sigue en Drive, la ficha queda para poder volver a intentarlo.
  if (cuenta.fallo.length) return cuenta
  const { sacarPieza } = await import('./grabacion.ts')
  sacarPieza(db, c.piezaSuya, cuenta)
  sacarPieza(db, c.piezaIa, cuenta)
  db.prepare('DELETE FROM charlas_ia WHERE id = ?').run(id)
  return cuenta
}
