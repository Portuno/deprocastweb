/**
 * Los rollos: el sonido en bruto de lo que se graba (las llamadas en vivo, la escucha del teléfono, el Directo y la
 * charla en vivo), en tandas de hasta 80 minutos, cada una con su documento de metadata.
 * - Cada fuente suma trozos (sumarTrozo) con la hora en que sonaron. Un rollo junta los de una misma fuente hasta 80
 *   minutos. Una llamada, un Directo o una charla se cortan si pasan 15 sin sonido; la escucha no, que es casi toda huecos.
 *   Los huecos quedan en silencio, así el segundo N del audio es el segundo N desde que empieza.
 * - El audio va al Archivo y vive en su Drive; sin Drive, queda acá. Los trozos se borran cuando el rollo está listo.
 * - La metadata (rollos-documento.ts): qué se dijo y cuándo (Whisper de NaN; lo que ya se transcribió al llegar no se paga
 *   de nuevo), qué más se oyó, quién habla, qué siente y las conversaciones con su título y su índice.
 * - Va por etapas y cada una queda guardada: si NaN se cae o el servidor se reinicia, sigue desde ahí.
 * - Lo dicho en pausa y lo que él borra queda en silencio en el audio y sale del documento (grabacion.ts).
 */
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { json, type Db } from './db.ts'
import { distancia, huellaDe, leerWav } from './conciencia/huella.ts'
import { agenteDe, clave, cuando, documentoDe, esquema, filaDe, fuenteDe, nombreDeVoz, refDe, rotulo, turnosDe, verRollo, type Emociones, type Fila, type Frase, type RolloVisto, type Voz } from './rollos-documento.ts'
import { leerConversaciones, leerEmociones, tandasDeTurnos, type Conversacion, type Leido } from './rollos-lectura.ts'
import { agruparVoces, cuadros, juntarSonidos, nivel, sonidoEnTexto, sonidosDe, SR, tramosConHabla, type Sonido, type Tramo } from './rollos-oido.ts'
import { armarAudio, callarEnOgg, dirRollos, muestras, type Pedazo, type Pista } from './rollos-sonido.ts'
import { ES_EL, NO_ES, vozPropia } from './voz-propia.ts'
import { frases as enFrases, rasgoDeTramo, type Palabra } from './voces.ts'

export const TANDA_MS = 80 * 60_000
export const HUECO_MS = 15 * 60_000
/** Whisper recibe hasta 10 minutos de habla por pedido (19 MB). */
const PARTE_S = 600
const MAX_INTENTOS = 12
/** Con menos palabras que esto no hay conversación que titular ni ánimo que estimar. */
const MIN_PALABRAS = 8

/** Lo dicho, en segundos desde el inicio de su trozo. */
export type Dicho = { d: number; h: number; t: string }
type Trozo = Pedazo & { origen: string; segmentos: string | null; rollo_id: number | null; creado: number }

const ceder = () => new Promise<void>((ok) => setImmediate(ok))
const redondo = (x: number) => Math.round(x * 100) / 100

let transcribir = async (db: Db, wav: Buffer): Promise<{ palabras: Palabra[]; segmentos: { inicio: number; fin: number; texto: string }[] }> => {
  const r = await (await import('./nan.ts')).nanTranscribirDetallado(db, wav, 'rollo.wav', { palabras: true, segmentos: true })
  return { palabras: r.palabras, segmentos: r.segmentos ?? [] }
}
export function _probarRollos(o: { transcribir?: typeof transcribir }) { if (o.transcribir) transcribir = o.transcribir }

// ─── lo que llega ───────────────────────────────────────────────────────

/** Lo que devolvió Whisper por un trozo, como se guarda acá. Si solo hay texto, vale por todo el trozo. */
export function dichosDe(tr: string | { texto: string; segmentos?: { inicio: number; fin: number; texto: string }[] }, dura: number): Dicho[] {
  const xs = typeof tr === 'string' ? [] : tr.segmentos ?? []
  const texto = (typeof tr === 'string' ? tr : tr.texto).trim()
  return xs.length ? xs.filter((s) => s.texto.trim()).map((s) => ({ d: redondo(s.inicio), h: redondo(s.fin), t: s.texto.trim() })) : texto ? [{ d: 0, h: redondo(dura), t: texto }] : []
}

export type NuevoTrozo = { origen: string; pista: Pista; desde: number; hasta?: number | null; datos: Buffer; nombre: string; segmentos?: Dicho[] | null }
/**
 * Suma un pedazo de sonido. `segmentos`: lo que se dijo, si ya se transcribió al llegar ([] = no había habla); sin eso, lo
 * transcribe el rollo. Devuelve su id, o null si no se guarda (en pausa, vacío o repetido).
 */
export async function sumarTrozo(db: Db, t: NuevoTrozo, ahora = Date.now()): Promise<number | null> {
  esquema(db)
  if (t.datos.length < 200 || !Number.isFinite(t.desde) || t.desde <= 0) return null
  const desde = Math.round(t.desde), w = leerWav(t.datos)
  const hasta = w ? desde + Math.round((w.muestras.length / w.sr) * 1000) : Math.round(t.hasta ?? desde + 60_000)
  if (hasta - desde < 200 || callado(mudosDe(db, t.origen, desde, hasta), desde, hasta)) return null
  const ya = 'WHERE origen = ? AND pista = ? AND desde = ?'
  if (db.prepare(`SELECT 1 FROM rollo_vistos ${ya}`).get(t.origen, t.pista, desde) || db.prepare(`SELECT 1 FROM rollo_trozos ${ya}`).get(t.origen, t.pista, desde)) return null
  const ext = path.extname(t.nombre).toLowerCase()
  const archivo = `${desde}-${t.pista}-${crypto.randomBytes(4).toString('hex')}${/^\.[a-z0-9]{2,5}$/.test(ext) ? ext : '.wav'}`
  await fs.promises.mkdir(dirRollos(), { recursive: true })
  await fs.promises.writeFile(path.join(dirRollos(), archivo), t.datos)
  const r = db.prepare('INSERT OR IGNORE INTO rollo_trozos (origen, pista, desde, hasta, archivo, segmentos, creado) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(t.origen, t.pista, desde, hasta, archivo, t.segmentos ? JSON.stringify(t.segmentos) : null, ahora)
  if (r.changes) return Number(r.lastInsertRowid)
  fs.rmSync(path.join(dirRollos(), archivo), { force: true })
  return null
}
/** Desde las fuentes: guardar el bruto nunca puede frenar ni romper lo que ya hacían. */
export async function sumarSinFrenar(db: Db, t: NuevoTrozo, ahora?: number) {
  try { await sumarTrozo(db, t, ahora) } catch (e) { console.error('  rollos:', e instanceof Error ? e.message : e) }
}

// ─── lo que no se guarda ────────────────────────────────────────────────

/** Lo que tiene que quedar en silencio: las pausas de la grabación, las que pidió hablando y lo que borró. En ms. */
function mudosDe(db: Db, origen: string, desde: number, hasta: number): Tramo[] {
  esquema(db)
  const xs = db.prepare('SELECT desde, hasta FROM rollo_mudos WHERE origen = ? AND desde < ? AND (hasta IS NULL OR hasta > ?)').all(origen, hasta, desde) as { desde: number; hasta: number | null }[]
  if (db.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'grabacion_pausas'`).get()) xs.push(...db.prepare('SELECT desde, hasta FROM grabacion_pausas WHERE desde < ? AND (hasta IS NULL OR hasta > ?)').all(hasta, desde) as typeof xs)
  return xs.map((x) => ({ desde: x.desde, hasta: x.hasta ?? Number.MAX_SAFE_INTEGER })).sort((a, b) => a.desde - b.desde)
}
/** ¿Los mudos tapan todo el tramo? */
function callado(mudos: Tramo[], desde: number, hasta: number) {
  let hastaDonde = desde
  for (const m of mudos) { if (m.desde > hastaDonde) break; hastaDonde = Math.max(hastaDonde, m.hasta) }
  return hastaDonde >= hasta
}
/** Una frase que toca un tramo mudo no queda, ni entera ni por la mitad. */
const toca = (mudos: Tramo[], desde: number, hasta: number) => mudos.some((m) => m.desde < hasta - 100 && m.hasta > desde + 100)

/** «Pausá la grabación» … «seguí grabando», dicho en voz alta en una llamada: eso queda en silencio. Devuelve cuántos anotó. */
export async function callarLoPedido(db: Db, origen: string, dichos: { en: number; texto: string }[]): Promise<number> {
  esquema(db)
  const { PIDE_PAUSA, PIDE_SEGUIR } = await import('./grabacion.ts')
  let abierta: number | null = null, n = 0
  const anotar = (desde: number, hasta: number | null) => {
    // La misma pausa puede venir de la transcripción del teléfono y de la de Whisper.
    if (callado(mudosDe(db, origen, desde, hasta ?? desde + 1), desde, hasta ?? desde + 1)) return
    db.prepare('INSERT INTO rollo_mudos (origen, desde, hasta) VALUES (?, ?, ?)').run(origen, desde, hasta)
    n++
  }
  for (const x of [...dichos].sort((a, b) => a.en - b.en)) {
    if (abierta == null) { if (PIDE_PAUSA.test(x.texto) && !PIDE_SEGUIR.test(x.texto)) abierta = x.en }
    else if (PIDE_SEGUIR.test(x.texto)) { anotar(abierta, x.en); abierta = null }
  }
  if (abierta != null) anotar(abierta, null)
  return n
}

// ─── de trozos a rollos ─────────────────────────────────────────────────

/** Parte los trozos de una fuente: hasta 80 minutos por rollo, y uno nuevo después de `hueco` sin sonido. */
export function partirEnTandas<T extends { desde: number; hasta: number }>(xs: T[], hueco = HUECO_MS): T[][] {
  const out: T[][] = []
  let fin = 0
  for (const x of [...xs].sort((a, b) => a.desde - b.desde)) {
    const u = out.at(-1)
    if (!u || x.desde - fin > hueco || x.hasta - u[0].desde > TANDA_MS) { out.push([x]); fin = x.hasta } else { u.push(x); fin = Math.max(fin, x.hasta) }
  }
  return out
}

/** ¿La fuente ya terminó? Entonces no hace falta esperar a ver si sigue. */
function termino(db: Db, origen: string, ahora: number): boolean {
  const f = fuenteDe(origen), id = refDe(origen)
  try {
    if (f === 'llamada') { const l = db.prepare('SELECT fin FROM llamadas_vivo WHERE id = ?').get(id) as { fin: number | null } | undefined; return !!l?.fin && ahora - l.fin > 10 * 60_000 }
    if (f === 'directo') { const s = db.prepare('SELECT estado FROM directo_sesiones WHERE id = ?').get(id) as { estado: string } | undefined; return s?.estado !== 'activa' }
  } catch { /* sin la tabla */ }
  return false
}

/** Arma los rollos que ya están completos. Espera a que dejen de llegar trozos: el teléfono puede subirlos tarde. */
export function cerrarRollos(db: Db, ahora = Date.now()): number[] {
  esquema(db)
  const hechos: number[] = []
  for (const { origen } of db.prepare('SELECT DISTINCT origen FROM rollo_trozos WHERE rollo_id IS NULL').all() as { origen: string }[]) {
    const escucha = fuenteDe(origen) === 'escucha'
    const tandas = partirEnTandas(db.prepare('SELECT * FROM rollo_trozos WHERE origen = ? AND rollo_id IS NULL').all(origen) as Trozo[], escucha ? TANDA_MS : HUECO_MS)
    tandas.forEach((xs, i) => {
      const quieto = ahora - Math.max(...xs.map((x) => x.creado))
      const completa = i < tandas.length - 1 || (escucha && ahora - xs[0].desde >= TANDA_MS)
      if (escucha && !completa) return
      if (quieto < (completa ? 5 * 60_000 : termino(db, origen, ahora) ? 2 * 60_000 : HUECO_MS)) return
      const id = Number(db.prepare('INSERT INTO rollos (origen, desde, hasta, creado) VALUES (?, ?, ?, ?)').run(origen, xs[0].desde, Math.max(...xs.map((x) => x.hasta)), ahora).lastInsertRowid)
      const u = db.prepare('UPDATE rollo_trozos SET rollo_id = ? WHERE id = ?')
      for (const x of xs) u.run(id, x.id)
      hechos.push(id)
    })
  }
  return hechos
}

const trozosDe = (db: Db, id: number) => db.prepare('SELECT * FROM rollo_trozos WHERE rollo_id = ? ORDER BY desde, id').all(id) as Trozo[]
function guardar(db: Db, id: number, x: Partial<Record<keyof Fila, unknown>>) {
  const ks = Object.keys(x) as (keyof Fila)[]
  db.prepare(`UPDATE rollos SET ${ks.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`).run(...ks.map((k) => { const v = x[k]; return v != null && typeof v === 'object' ? JSON.stringify(v) : v as string | number | null }), id)
}
/** Él borró o corrigió algo mientras se procesaba: lo calculado ya no vale y se empieza esa etapa de nuevo. */
class Cambio extends Error { constructor() { super('la grabación cambió mientras se procesaba'); this.name = 'Cambio' } }
const vigente = (db: Db, r: Fila) => { if (filaDe(db, r.id)?.cambio !== r.cambio) throw new Cambio() }

// ─── los archivos ───────────────────────────────────────────────────────

/** Un archivo del rollo: a su Drive o, sin Drive, acá. Devuelve su nombre. */
async function dejarArchivo(db: Db, r: Fila, ext: 'ogg' | 'md', datos: Buffer, descripcion: string): Promise<string> {
  const nombre = `rollo-${r.id}-${crypto.randomBytes(3).toString('hex')}.${ext}`, audio = ext === 'ogg'
  const cola = (await import('./google/drive.ts')).alDrive(db, { datos, nombre: `${audio ? 'bruto' : 'metadata'} ${rotulo(db, r.origen)}.${ext}`, mime: audio ? 'audio/ogg' : 'text/markdown', tipo: audio ? 'audio' : 'archivo', origen: 'grabación', descripcion, adjunto: nombre }, r.desde)
  if (cola == null) {
    const { dirAdjuntos } = await import('./chat/adjuntos.ts')
    await fs.promises.mkdir(dirAdjuntos(), { recursive: true })
    await fs.promises.writeFile(path.join(dirAdjuntos(), nombre), datos)
  }
  return nombre
}
async function leerArchivo(db: Db, nombre: string): Promise<Buffer> {
  const { dirAdjuntos } = await import('./chat/adjuntos.ts')
  const local = path.join(dirAdjuntos(), path.basename(nombre))
  const datos = fs.existsSync(local) ? await fs.promises.readFile(local) : await (await import('./google/drive.ts')).medioDeAdjunto(db, nombre)
  if (!datos) throw new Error('el audio no está ni acá ni en Drive')
  return datos
}
/** Lo saca de todos lados (en Drive, a la papelera). */
async function sacarArchivo(db: Db, nombre: string | null) {
  if (!nombre) return
  const D = await import('./google/drive.ts')
  const { dirAdjuntos } = await import('./chat/adjuntos.ts')
  const d = D.enDrive(db, nombre)
  // La cola se vacía al mes: de ahí en más solo queda el id de Drive.
  if (d?.colaId && db.prepare('SELECT 1 FROM drive_cola WHERE id = ?').get(d.colaId)) await D.borrarDeCola(db, d.colaId)
  else if (d?.fileId) await D.borrarDeDrive(db, d.fileId)
  D.olvidarAdjunto(db, nombre)
  fs.rmSync(path.join(dirAdjuntos(), path.basename(nombre)), { force: true })
}

async function guardarAudio(db: Db, r: Fila, datos: Buffer) {
  const viejo = r.audio
  r.audio = await dejarArchivo(db, r, 'ogg', datos, `${rotulo(db, r.origen)}, desde ${cuando(r.desde)}. En bruto.`)
  guardar(db, r.id, { audio: r.audio })
  await alArchivo(db, r)
  await sacarArchivo(db, viejo)
}
async function asegurarAudio(db: Db, r: Fila, denuevo = false) {
  const ts = trozosDe(db, r.id)
  if ((r.audio && !denuevo) || !ts.length) return
  const datos = await armarAudio(ts, r.desde, r.hasta, mudosDe(db, r.origen, r.desde, r.hasta), String(r.id))
  vigente(db, r)
  await guardarAudio(db, r, datos)
}

/** Las dos entradas del Archivo: el audio y, cuando está, su documento. */
async function alArchivo(db: Db, r: Fila) {
  const { registrarGenerado } = await import('./archivo.ts')
  const v = verRollo(db, r.id)
  const resumen = v.conversaciones.map((c) => c.titulo).join(' · ') || null
  const comun = { titulo: v.titulo, resumen, origen: fuenteDe(r.origen), origenRef: `rollo:${r.id}`, creadoEn: r.desde }
  const poner = (x: { clave: string; tipo: 'audio' | 'documento'; nombre: string; mime: string; adjunto: string; texto?: string }) => {
    registrarGenerado(db, { ...comun, ...x })
    db.prepare('UPDATE generados SET adjunto = ?, nombre = ?, resumen = ? WHERE clave = ?').run(x.adjunto, x.nombre, resumen, x.clave)
  }
  if (r.audio) poner({ clave: `rollo:${r.id}`, tipo: 'audio', nombre: `${v.titulo}.ogg`, mime: 'audio/ogg', adjunto: r.audio })
  if (r.documento) poner({ clave: `rollo:${r.id}:doc`, tipo: 'documento', nombre: `${v.titulo}.md`, mime: 'text/markdown', adjunto: r.documento, texto: documentoDe(v) })
}
async function publicar(db: Db, id: number) {
  const r = filaDe(db, id)
  if (!r) return
  const v = verRollo(db, id), viejo = r.documento
  r.documento = await dejarArchivo(db, r, 'md', Buffer.from(documentoDe(v)), v.titulo)
  guardar(db, id, { documento: r.documento })
  await alArchivo(db, r)
  await sacarArchivo(db, viejo)
}

// ─── transcribir ────────────────────────────────────────────────────────

/** Lo que falta transcribir de cada pista, mandando solo donde hay habla. Cada parte lista queda guardada. */
async function transcribirRollo(db: Db, r: Fila) {
  const { wavDePcm } = await import('./llamadas-vivo.ts')
  const { esRuido } = await import('./directo.ts')
  const mudos = mudosDe(db, r.origen, r.desde, r.hasta)
  for (const pista of ['el', 'agente', 'medio'] as Pista[]) {
    let grupo: Trozo[] = [], pedazos: { en: number; abs: number; dura: number }[] = [], pcm: Int16Array[] = [], largo = 0
    const cerrar = async () => {
      if (!grupo.length) return
      const porTrozo = new Map<number, Dicho[]>(grupo.map((t) => [t.id, []]))
      if (pedazos.length) {
        const todo = new Int16Array(largo)
        let k = 0
        for (const x of pcm) { todo.set(x, k); k += x.length }
        const tr = await transcribir(db, wavDePcm(Buffer.from(todo.buffer), SR))
        // Del segundo en el audio compacto al segundo real. Un fin que cae en el silencio de la unión se queda en su pedazo.
        const real = (s: number, fin = false) => { const x = pedazos.findLast((q) => (fin ? q.en < s : q.en <= s + 0.01)) ?? pedazos[0]; return x.abs + Math.max(0, Math.min(x.dura, s - x.en)) }
        const xs = tr.palabras.length
          ? enFrases(tr.palabras.map((w) => ({ word: w.word, start: real(w.start), end: Math.max(real(w.start), real(w.end, true)) })))
          : tr.segmentos.map((s) => ({ desde: real(s.inicio), hasta: Math.max(real(s.inicio), real(s.fin, true)), texto: s.texto.trim() }))
        for (const f of xs) {
          // Lo que Whisper inventa sobre el ruido no va; un «sí» o un «gracias» en una charla, sí.
          if (!f.texto || (f.texto.length >= 4 && esRuido(f.texto) && !/^¡?gracias\W*$/i.test(f.texto) && !sonidoEnTexto(f.texto))) continue
          const t = grupo.findLast((g) => (g.desde - r.desde) / 1000 <= f.desde + 0.01) ?? grupo[0], base = (t.desde - r.desde) / 1000
          porTrozo.get(t.id)!.push({ d: redondo(f.desde - base), h: redondo(f.hasta - base), t: f.texto })
        }
      }
      const u = db.prepare('UPDATE rollo_trozos SET segmentos = ? WHERE id = ?')
      for (const [id, ds] of porTrozo) u.run(JSON.stringify(ds), id)
      grupo = []; pedazos = []; pcm = []; largo = 0
    }
    for (const t of trozosDe(db, r.id).filter((x) => x.pista === pista && x.segmentos == null)) {
      const m = await muestras(t, SR, mudos)
      for (const q of m ? tramosConHabla(cuadros(aFloat(m))) : []) {
        const x = m!.subarray(Math.floor(q.desde * SR), Math.ceil(q.hasta * SR)), abs = (t.desde - r.desde) / 1000 + q.desde, u = pedazos.at(-1)
        // Lo que sigue pegado al trozo anterior va pegado (una palabra puede caer en la unión); lo demás, con medio segundo.
        if (u && Math.abs(u.abs + u.dura - abs) > 0.05) { pcm.push(new Int16Array(SR / 2)); largo += SR / 2 }
        pedazos.push({ en: largo / SR, abs, dura: x.length / SR })
        pcm.push(x)
        largo += x.length
      }
      grupo.push(t)
      await ceder()
      if (largo / SR >= PARTE_S - 60) await cerrar()
    }
    await cerrar()
  }
}
const aFloat = (m: Int16Array) => Float32Array.from(m, (v) => v / 32768)

// ─── oír ────────────────────────────────────────────────────────────────

type Oida = Frase & { huella: number[] | null }
/** De los trozos y lo dicho: las frases con su voz, lo que se oye además, y de quién es cada voz. */
async function oirRollo(db: Db, r: Fila) {
  const ts = trozosDe(db, r.id), mudos = mudosDe(db, r.origen, r.desde, r.hasta)
  const oidas: Oida[] = [], sonidos: Sonido[] = []
  for (const t of ts) {
    const base = (t.desde - r.desde) / 1000
    const m = await muestras(t, SR, mudos), f = m && aFloat(m)
    const habla: Tramo[] = []
    for (const x of json<Dicho[]>(t.segmentos, [])) {
      if (toca(mudos, t.desde + x.d * 1000, t.desde + x.h * 1000)) continue
      const que = sonidoEnTexto(x.t)
      if (que) { sonidos.push({ desde: redondo(base + x.d), hasta: redondo(base + x.h), que, detalle: null }); continue }
      habla.push({ desde: x.d, hasta: x.h })
      // Para reconocer una voz alcanza con 3 segundos del medio, y con menos de 1,2 no se reconoce a nadie.
      const medio = (x.d + x.h) / 2, dura = Math.min(3, x.h - x.d), suya = t.pista !== 'agente'
      const parte = f?.subarray(Math.max(0, Math.floor((medio - dura / 2) * SR)), Math.max(0, Math.ceil((medio + dura / 2) * SR))) ?? new Float32Array(0)
      const tono = m && suya ? rasgoDeTramo(m, medio - dura / 2, medio + dura / 2).tono : NaN
      oidas.push({ d: redondo(base + x.d), h: redondo(base + x.h), t: x.t, p: t.pista, v: null, db: Math.round(nivel(parte)), tono: Number.isFinite(tono) ? redondo(tono) : null, huella: suya && dura >= 1.2 && parte.length ? huellaDe(parte, SR) : null })
      await ceder()
    }
    // En la voz del agente no hay nada más que oír: sale limpia de la nube.
    if (f && t.pista !== 'agente') sonidos.push(...sonidosDe(cuadros(f), habla).map((s) => ({ ...s, desde: redondo(base + s.desde), hasta: redondo(base + s.hasta) })))
    await ceder()
  }
  oidas.sort((a, b) => a.d - b.d)
  const voces = await quienEsQuien(db, r, oidas)
  vigente(db, r)
  const ruidos = juntarSonidos(sonidos)
  guardar(db, r.id, { frases: oidas.map(({ huella, ...x }) => x), sonidos: [...ruidos, ...silencios(r, ts, oidas, ruidos)].sort((a, b) => a.desde - b.desde), voces })
}
/** Los ratos de más de un minuto sin nada: con el micrófono abierto («silencio») o porque no llegó sonido. */
function silencios(r: Fila, ts: Trozo[], oidas: Oida[], ruidos: Sonido[]): Sonido[] {
  const fin = (r.hasta - r.desde) / 1000, out: Sonido[] = []
  let hasta = 0
  for (const x of [...oidas.map((o) => ({ desde: o.d, hasta: o.h })), ...ruidos, { desde: fin, hasta: fin }].sort((a, b) => a.desde - b.desde)) {
    if (x.desde - hasta >= 60) {
      const con = ts.filter((t) => t.pista !== 'agente').reduce((s, t) => s + Math.max(0, Math.min(x.desde, (t.hasta - r.desde) / 1000) - Math.max(hasta, (t.desde - r.desde) / 1000)), 0)
      out.push({ desde: redondo(hasta), hasta: redondo(x.desde), que: con >= (x.desde - hasta) / 2 ? 'silencio' : 'sin sonido', detalle: null })
    }
    hasta = Math.max(hasta, x.hasta)
  }
  return out
}

/** Las voces de un rollo. La pista del agente es segura; en las otras se compara con la suya, con las que vinculó y entre sí. */
async function quienEsQuien(db: Db, r: Fila, oidas: Oida[]): Promise<Voz[]> {
  const voces: Voz[] = [], propia = vozPropia(db), micSuyo = fuenteDe(r.origen) !== 'escucha'
  const { conocidas, nombreDe } = await import('./voces-nota.ts')
  const xs = conocidas(db)
  if (oidas.some((f) => f.p === 'agente')) {
    voces.push({ id: 'agente', nombre: agenteDe(db, r.origen), seguro: true, porque: 'su pista' })
    for (const f of oidas) if (f.p === 'agente') f.v = 'agente'
  }
  const esEl = () => { if (!voces.some((v) => v.id === 'el')) voces.push({ id: 'el', nombre: 'Vos', seguro: true, porque: propia ? 'suena como tu voz' : 'tu micrófono' }); return 'el' }
  let n = 0
  for (const pista of ['el', 'medio'] as Pista[]) {
    const mias = oidas.filter((f) => f.p === pista)
    if (!mias.length) continue
    if (propia && pista === 'el') for (const f of mias) if (f.huella && distancia(f.huella, propia.huella) <= ES_EL) f.v = esEl()
    const { grupo, huellas } = agruparVoces(mias.map((f) => (f.huella && !f.v ? { huella: f.huella, dura: f.h - f.d } : null)))
    const ids = huellas.map((h, k) => {
      // En una llamada, el Directo o la charla el micrófono es suyo: la voz que más habla es él, salvo que se sepa que no.
      if (pista === 'el' && (propia ? distancia(h, propia.huella) <= (ES_EL + NO_ES) / 2 : k === 0 && micSuyo)) return esEl()
      const nombre = nombreDe(h, xs), ya = nombre && voces.find((v) => v.nombre === nombre)
      if (ya) return ya.id
      voces.push({ id: `v${++n}`, nombre, seguro: !!nombre, porque: nombre ? 'suena como su voz' : '', huella: h })
      return `v${n}`
    })
    mias.forEach((f, i) => { if (grupo[i] != null) f.v = ids[grupo[i]!] })
    // Lo corto que quedó sin voz: si en la pista hay una sola, es suya; si antes y después habla la misma, es de esa.
    const hay = new Set(mias.map((f) => f.v).filter(Boolean))
    if (!hay.size && pista === 'el' && micSuyo) hay.add(esEl())
    mias.forEach((f, i) => {
      const a = mias[i - 1], b = mias[i + 1]
      if (f.v) return
      if (hay.size === 1) f.v = [...hay][0]
      else if (a?.v && a.v === b?.v && f.d - a.h < 3 && b.d - f.h < 3) f.v = a.v
    })
  }
  return voces
}

// ─── leer ───────────────────────────────────────────────────────────────

async function leerRollo(db: Db, r: Fila) {
  const voces = json<Voz[]>(r.voces, []), emo = json<Emociones>(r.emociones, {}), ts = turnosDe(r)
  if (ts.reduce((s, t) => s + t.t.split(/\s+/).length, 0) < MIN_PALABRAS) return
  const leidos: Leido[] = ts.map((t, i) => ({ n: i + 1, s: t.d, voz: nombreDeVoz(voces.find((v) => v.id === t.v)), texto: t.t, como: t.como }))
  for (const parte of tandasDeTurnos(leidos)) {
    const piden = parte.map((x) => x.n).filter((n) => ts[n - 1].p !== 'agente' && !ts[n - 1].claves.some((k) => emo[k]))
    if (!piden.length) continue
    const e = await leerEmociones(db, parte, new Set(piden))
    vigente(db, r)
    for (const n of piden) emo[ts[n - 1].claves[0]] = e.get(n) ?? []
    guardar(db, r.id, { emociones: emo }) // cada parte queda: si se corta, no se paga de nuevo
  }
  const sinNombre = voces.filter((v) => !v.nombre).map((v) => nombreDeVoz(v))
  const c = await leerConversaciones(db, leidos, { fin: (r.hasta - r.desde) / 1000, sinNombre, donde: rotulo(db, r.origen).toLowerCase() })
  vigente(db, r)
  for (const x of c.nombres) {
    const v = voces.find((y) => !y.nombre && nombreDeVoz(y) === x.voz)
    if (v) { v.nombre = x.nombre; v.porque = x.porque }
  }
  guardar(db, r.id, { voces, conversaciones: c.conversaciones })
}

// ─── el trabajo ─────────────────────────────────────────────────────────

/** Los trozos ya están en el rollo: se van de acá, y queda anotado que se recibieron. */
function soltarTrozos(db: Db, ts: Trozo[], ahora = Date.now()) {
  for (const t of ts) {
    fs.rmSync(path.join(dirRollos(), t.archivo), { force: true })
    db.prepare('INSERT OR IGNORE INTO rollo_vistos (origen, pista, desde, en) VALUES (?, ?, ?, ?)').run(t.origen, t.pista, t.desde, ahora)
    db.prepare('DELETE FROM rollo_trozos WHERE id = ?').run(t.id)
  }
  db.prepare('DELETE FROM rollo_vistos WHERE en < ?').run(ahora - 60 * 86_400_000)
}

/** Lleva un rollo hasta el final, desde la etapa en que estaba. */
async function procesar(db: Db, id: number, ahora: number) {
  let r = filaDe(db, id)
  if (r?.estado === 'transcribir') {
    await transcribirRollo(db, r)
    vigente(db, r)
    // Se puede haber guardado antes de saber qué pidió callar: entonces se arma de nuevo.
    const callo = fuenteDe(r.origen) === 'llamada' && await callarLoPedido(db, r.origen, trozosDe(db, id).filter((t) => t.pista === 'el').flatMap((t) => json<Dicho[]>(t.segmentos, []).map((x) => ({ en: t.desde + x.d * 1000, texto: x.t }))))
    await asegurarAudio(db, r, !!callo)
    guardar(db, id, { estado: 'oir' })
  }
  r = filaDe(db, id)
  if (r?.estado === 'oir') { await oirRollo(db, r); guardar(db, id, { estado: 'leer', intentos: 0 }) }
  r = filaDe(db, id)
  if (r?.estado === 'leer') { await leerRollo(db, r); vigente(db, r); guardar(db, id, { falta: null }); await terminar(db, id, ahora) }
}
async function terminar(db: Db, id: number, ahora: number) {
  guardar(db, id, { estado: 'listo', error: null, proximo: 0 })
  try { await publicar(db, id) } catch (e) { guardar(db, id, { estado: 'leer' }); throw e }
  soltarTrozos(db, trozosDe(db, id), ahora)
}
/** Después de muchos intentos se publica con lo que haya, y dice qué falta. Sin el audio guardado, los trozos no se tocan. */
async function rendirse(db: Db, id: number, ahora: number) {
  const r = filaDe(db, id)!, leyendo = r.estado === 'leer'
  await asegurarAudio(db, r)
  if (!r.audio) return
  if (!leyendo) await oirRollo(db, r)
  guardar(db, id, { falta: leyendo ? 'las emociones o los títulos' : 'parte de la transcripción' })
  await terminar(db, id, ahora)
}

let ocupado = false
/** Una vuelta: cierra lo que está completo y procesa lo que espera, de a uno. Devuelve los que quedaron listos. */
export async function trabajarRollos(db: Db, ahora = Date.now()): Promise<number[]> {
  if (ocupado) return []
  ocupado = true
  const listos: number[] = []
  try {
    const { enFondo } = await import('./nan.ts')
    cerrarRollos(db, ahora)
    for (const { id } of db.prepare(`SELECT id FROM rollos WHERE estado != 'listo' AND proximo <= ? ORDER BY id LIMIT 4`).all(ahora) as { id: number }[]) {
      try {
        await enFondo(() => procesar(db, id, ahora))
        listos.push(id)
      } catch (e) {
        const r = filaDe(db, id)
        if (!r || e instanceof Cambio) continue // la próxima vuelta lo retoma
        const m = e instanceof Error ? e.message : String(e), pausa = e instanceof Error && e.name === 'EnPausa'
        const intentos = r.intentos + (pausa ? 0 : 1)
        console.error(`  rollo ${id}:`, m)
        guardar(db, id, { intentos, error: m.slice(0, 300), proximo: ahora + (pausa ? 30 : Math.min(60, 2 ** intentos)) * 60_000 })
        const avisar = (x: unknown) => console.error(`  rollo ${id}:`, x instanceof Error ? x.message : x)
        // El bruto no espera a que los modelos vuelvan.
        if (r.estado === 'transcribir' && (pausa || intentos >= 2)) await asegurarAudio(db, r).catch(avisar)
        if (intentos >= MAX_INTENTOS) await rendirse(db, id, ahora).catch(avisar)
      }
    }
  } finally { ocupado = false }
  return listos
}

// ─── lo que él corrige y lo que borra ───────────────────────────────────

/** Le pone nombre a una voz. Si se la puede reconocer por cómo suena, desde ahora se la reconoce en las demás grabaciones. */
export async function nombrarVoz(db: Db, id: number, voz: string, o: { nombre?: string | null; yo?: boolean }, ahora = Date.now()): Promise<RolloVisto> {
  const r = filaDe(db, id)
  if (!r) throw new Error('Esa grabación no existe')
  const voces = json<Voz[]>(r.voces, []), v = voces.find((x) => x.id === voz)
  const nombre = o.yo ? 'Vos' : String(o.nombre ?? '').replace(/\s+/g, ' ').trim().slice(0, 60)
  if (!v || v.id === 'agente') throw new Error('Esa voz no está en la grabación')
  if (!nombre) throw new Error('Falta el nombre')
  const antes = nombreDeVoz(v)
  if (v.huella && o.yo) (await import('./voz-propia.ts')).sumarHuella(db, v.huella, ahora)
  else if (v.huella) {
    const H = await import('./hablantes.ts')
    const entidad = (await import('./entidades.ts')).asegurarPorNombre(db, nombre, 'persona', ahora)
    const h = H.identificar(db, v.huella, ahora).hablante
    // Si suena a otra persona que ya vinculó, esa no se pisa: el nombre vale solo en esta grabación.
    if (h.entidadId == null || h.entidadId === entidad) H.vincularHablante(db, h.id, entidad, ahora)
  }
  // Si esa persona ya era otra voz de la grabación, eran la misma.
  const misma = voces.find((x) => x !== v && (o.yo ? x.id === 'el' : x.seguro && x.nombre === nombre))
  if (!misma) Object.assign(v, { nombre, seguro: true, porque: 'lo dijiste vos' })
  const cambiar = (s: string) => s.replaceAll(antes, nombre)
  guardar(db, id, {
    cambio: r.cambio + 1,
    voces: misma ? voces.filter((x) => x !== v) : voces,
    frases: json<Frase[]>(r.frases, []).map((f) => (misma && f.v === v.id ? { ...f, v: misma.id } : f)),
    conversaciones: json<Conversacion[]>(r.conversaciones, []).map((c) => ({ ...c, titulo: cambiar(c.titulo), resumen: cambiar(c.resumen), indice: c.indice.map((x) => ({ ...x, titulo: cambiar(x.titulo) })) })),
  })
  if (r.documento) await publicar(db, id)
  return verRollo(db, id)
}

/** Los rollos de una fuente («escucha:%» son todos los teléfonos) que tocan un rango de tiempo. */
export function rollosEntre(db: Db, origen: string, desde = 0, hasta = Number.MAX_SAFE_INTEGER): { id: number; estado: string; desde: number; hasta: number }[] {
  esquema(db)
  return db.prepare('SELECT id, estado, desde, hasta FROM rollos WHERE origen LIKE ? AND desde <= ? AND hasta >= ? ORDER BY desde').all(origen, hasta, desde) as { id: number; estado: string; desde: number; hasta: number }[]
}

async function borrarRollo(db: Db, r: Fila) {
  await sacarArchivo(db, r.audio)
  await sacarArchivo(db, r.documento)
  soltarTrozos(db, trozosDe(db, r.id))
  db.prepare('DELETE FROM generados WHERE clave IN (?, ?)').run(`rollo:${r.id}`, `rollo:${r.id}:doc`)
  db.prepare('DELETE FROM rollos WHERE id = ?').run(r.id)
}
/** Borra una grabación entera: el audio, el documento, sus entradas del Archivo y los trozos que esperaban. Devuelve cuántas cosas borró. */
export async function borrarRollos(db: Db, origen: string): Promise<number> {
  esquema(db)
  const sueltos = db.prepare('SELECT * FROM rollo_trozos WHERE origen = ? AND rollo_id IS NULL').all(origen) as Trozo[]
  const filas = db.prepare('SELECT * FROM rollos WHERE origen = ?').all(origen) as Fila[]
  // Lo que el teléfono todavía tenga por subir de esto tampoco entra.
  db.prepare('INSERT INTO rollo_mudos (origen, desde, hasta) VALUES (?, 0, NULL)').run(origen)
  soltarTrozos(db, sueltos)
  for (const r of filas) await borrarRollo(db, r)
  return filas.length + (sueltos.length ? 1 : 0)
}

/**
 * Borra unos tramos: quedan en silencio en el audio, salen de la transcripción y los títulos se vuelven a pensar sin eso.
 * Si a un rollo no le queda nada dicho, se va entero. Devuelve cuántos rollos tocó.
 */
export async function silenciar(db: Db, origen: string, tramos: Tramo[]): Promise<number> {
  esquema(db)
  if (!tramos.length) return 0
  const origenes = (db.prepare('SELECT origen FROM rollos WHERE origen LIKE ? UNION SELECT origen FROM rollo_trozos WHERE origen LIKE ?').all(origen, origen) as { origen: string }[]).map((x) => x.origen)
  let n = 0
  for (const o of origenes) {
    for (const t of tramos) db.prepare('INSERT INTO rollo_mudos (origen, desde, hasta) VALUES (?, ?, ?)').run(o, t.desde, t.hasta)
    const sueltos = (db.prepare('SELECT * FROM rollo_trozos WHERE origen = ? AND rollo_id IS NULL').all(o) as Trozo[]).filter((x) => callado(mudosDe(db, o, x.desde, x.hasta), x.desde, x.hasta))
    soltarTrozos(db, sueltos)
    if (sueltos.length) n++
    for (const r of db.prepare('SELECT * FROM rollos WHERE origen = ?').all(o) as Fila[]) {
      if (!tramos.some((t) => t.desde < r.hasta && t.hasta > r.desde)) continue
      n++
      const mudos = mudosDe(db, o, r.desde, r.hasta), enMs = (s: number) => r.desde + s * 1000
      const antes = json<Frase[]>(r.frases, []), quedan = antes.filter((f) => !toca(mudos, enMs(f.d), enMs(f.h)))
      if ((antes.length && !quedan.length) || callado(mudos, r.desde, r.hasta)) { await borrarRollo(db, r); continue }
      r.cambio++
      guardar(db, r.id, { cambio: r.cambio, proximo: 0 })
      if (r.audio) {
        // Con los trozos todavía acá se arma de nuevo; si no, se callan esos segundos en el que quedó guardado.
        if (trozosDe(db, r.id).length) await asegurarAudio(db, r, true)
        else await guardarAudio(db, r, await callarEnOgg(await leerArchivo(db, r.audio), mudos.map((m) => ({ desde: Math.max(0, (m.desde - r.desde) / 1000), hasta: (Math.min(m.hasta, r.hasta) - r.desde) / 1000 }))))
      }
      if (!antes.length) continue
      const emo = json<Emociones>(r.emociones, {})
      for (const f of antes) if (!quedan.includes(f)) delete emo[clave(f)]
      guardar(db, r.id, { frases: quedan, emociones: emo, sonidos: json<Sonido[]>(r.sonidos, []).filter((s) => !toca(mudos, enMs(s.desde), enMs(s.hasta)) || s.que === 'silencio' || s.que === 'sin sonido'), conversaciones: [], ...(r.estado === 'listo' ? { estado: 'leer', intentos: 0 } : {}) })
      if (r.documento) await publicar(db, r.id) // ya, sin esperar a los títulos nuevos
    }
  }
  return n
}
