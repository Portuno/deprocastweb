/**
 * El control de lo que se graba (Fragua #495): pausarlo, ver qué quedó guardado y borrar un tramo o una charla entera.
 * - Qué cuenta como grabación: lo que el teléfono escucha (pasivo y conversación), las llamadas en vivo y el Directo. Un
 *   mensaje de voz que él manda a propósito no: eso es un mensaje.
 * - En pausa: lo que llega se descarta sin transcribirlo. La pausa queda con su hora de inicio y fin, así un tramo que el
 *   teléfono sube más tarde se juzga por cuándo se dijo. En una llamada también vale decirlo: «pausá la grabación» …
 *   «seguí grabando»; lo dicho en el medio no se guarda al cortar.
 * - Borrar es de verdad y en todos lados: el registro, los turnos, la pieza del corpus con sus índices, las versiones de
 *   la transcripción, el PDF y su entrada en el Archivo, lo que entró al chat. El audio de su Drive va a la papelera de
 *   Drive; de la tanda en bruto (rollos.ts) se callan esos segundos, o se va entera. Lo que ya se sacó en limpio (una tarea, un gasto, un recuerdo) no se toca, y se lo dice.
 */
import fs from 'node:fs'
import path from 'node:path'
import type { Db } from './db.ts'
import type { Turno } from './llamadas-vivo.ts'

const ESQUEMA = `CREATE TABLE IF NOT EXISTS grabacion_pausas (id INTEGER PRIMARY KEY AUTOINCREMENT, desde INTEGER NOT NULL, hasta INTEGER);`
const listas = new WeakSet<Db>()
function asegurar(db: Db) { if (!listas.has(db)) { db.exec(ESQUEMA); listas.add(db) } }
const hayTabla = (db: Db, t: string) => !!db.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?`).get(t)

// ─── la pausa ───────────────────────────────────────────────────────────

/** Pausa desde ahora, por unos minutos o hasta que la reanude. */
export function pausarGrabacion(db: Db, minutos: number | null = null, ahora = Date.now()) {
  reanudarGrabacion(db, ahora)
  db.prepare('INSERT INTO grabacion_pausas (desde, hasta) VALUES (?, ?)').run(ahora, minutos && minutos > 0 ? ahora + Math.min(minutos, 7 * 24 * 60) * 60_000 : null)
  return estadoPausa(db, ahora)
}
export function reanudarGrabacion(db: Db, ahora = Date.now()) {
  asegurar(db)
  db.prepare('UPDATE grabacion_pausas SET hasta = ? WHERE hasta IS NULL OR hasta > ?').run(ahora, ahora)
  return estadoPausa(db, ahora)
}
/** ¿Estaba en pausa en ese momento? */
export function enPausa(db: Db, en = Date.now()): boolean {
  asegurar(db)
  return !!db.prepare('SELECT 1 FROM grabacion_pausas WHERE desde <= ? AND (hasta IS NULL OR hasta > ?) LIMIT 1').get(en, en)
}
export function estadoPausa(db: Db, ahora = Date.now()): { pausada: boolean; hasta: number | null } {
  asegurar(db)
  const r = db.prepare('SELECT hasta FROM grabacion_pausas WHERE desde <= ? AND (hasta IS NULL OR hasta > ?) ORDER BY id DESC LIMIT 1').get(ahora, ahora) as { hasta: number | null } | undefined
  return { pausada: !!r, hasta: r?.hasta ?? null }
}

export const PIDE_PAUSA = /(?<!\p{L})(?:(?:paus[aá]|par[aá]|cort[aá]|deten[eé]|fren[aá])(?:me)?\s+(?:de\s+grabar|(?:la\s+)?grabaci[oó]n)|no\s+(?:me\s+)?grab(?:es|és)|dej[aá]\s+de\s+grabar)(?!\p{L})/iu
export const PIDE_SEGUIR = /(?<!\p{L})(?:(?:segu[ií]|volv[eé]\s+a)\s+graba(?:ndo|r)|(?:reanud[aá]|retom[aá])\s+(?:la\s+)?grabaci[oó]n|pod[eé]s\s+(?:volver\s+a\s+)?grabar)(?!\p{L})/iu
/** Los turnos de una llamada sin lo que se dijo en pausa: la del sistema, o la que pidió hablando. */
export function sinLoPausado(db: Db, turnos: Turno[]): Turno[] {
  let hablada = false
  return turnos.filter((t) => {
    if (t.quien === 'el' && hablada && PIDE_SEGUIR.test(t.texto)) { hablada = false; return true }
    if (hablada) return false
    if (t.quien === 'el' && PIDE_PAUSA.test(t.texto) && !PIDE_SEGUIR.test(t.texto)) { hablada = true; return false }
    return !enPausa(db, t.en)
  })
}

/** Lo que sus agentes tienen que decir si pregunta: la verdad. */
export const REGLA_GRABACION = `- Si pregunta si lo grabás, decí la verdad y nunca prometas que no queda nada: de las llamadas, la escucha del teléfono, el Directo y la charla en vivo quedan el texto y el sonido en bruto, en su Archivo (el audio vive en su Drive, si está conectado), con un documento de quién dijo qué, en qué segundo y qué ánimo se estima. En una llamada, además, el audio pasa por el modelo de voz de Google, y el texto queda en su corpus y en un PDF. Puede pausar la grabación, ver lo guardado y borrar un tramo o una llamada entera.`
export const REGLA_GRABACION_LLAMADA = `${REGLA_GRABACION} En la llamada, si dice «pausá la grabación», lo que se diga hasta «seguí grabando» no se guarda en Deprocast al cortar, y en el audio queda en silencio: confirmáselo así, sin prometer más que eso.`

// ─── qué quedó guardado ─────────────────────────────────────────────────

export type Grabacion = { clave: string; que: 'llamada' | 'escucha' | 'directo'; titulo: string; desde: number; hasta: number; turnos: number; comienzo: string; guarda: string[]; rollos: number[] }
const HUECO = 15 * 60_000
const corta = (s: string, n = 140) => { const t = s.replace(/\s+/g, ' ').trim(); return t.length > n ? `${t.slice(0, n - 1)}…` : t }
type Seg = { id: number; texto: string; destino: string; pieza_id: number | null; creado_en: number; en: number; fin: number | null; dispositivo_id: number; llamada: number | null }
const SEG = `SELECT id, texto, destino, pieza_id, creado_en, dispositivo_id, COALESCE(json_extract(meta, '$.inicio'), creado_en) AS en, json_extract(meta, '$.fin') AS fin, json_extract(meta, '$.llamada') AS llamada FROM voz_segmentos`
/** Los tramos escuchados que caen en el rango (por cuándo se dijeron; el teléfono pudo subirlos hasta dos semanas después). */
const segmentos = (db: Db, desde: number, hasta: number) => (db.prepare(`${SEG} WHERE creado_en >= ? AND creado_en <= ?`).all(desde - 60_000, hasta + 14 * 86_400_000) as Seg[]).filter((s) => s.en >= desde && s.en <= hasta).sort((a, b) => a.en - b.en)

export async function listarGrabaciones(db: Db, dias = 7, ahora = Date.now()): Promise<Grabacion[]> {
  const desde = ahora - Math.min(90, Math.max(1, dias)) * 86_400_000
  const out: Grabacion[] = []
  const L = await import('./llamadas-vivo.ts'), R = await import('./rollos.ts')
  /** Las tandas de sonido en bruto que le tocan, y cómo se dice. */
  const enBruto = (origen: string, a?: number, b?: number) => { const rollos = R.rollosEntre(db, origen, a, b).map((r) => r.id); return { rollos, dice: rollos.length ? 'audio en el Archivo' : '' } }
  for (const l of L.llamadasEntre(db, desde, ahora)) {
    const ts = turnosDe(db, l.id)
    const fin = l.fin ?? ts.at(-1)?.en ?? l.inicio
    const b = enBruto(`llamada:${l.id}`)
    out.push({ rollos: b.rollos, clave: `llamada:${l.id}`, que: 'llamada', titulo: `Llamada con ${l.agente === 'mastropiero' ? 'Mastropiero' : l.agente}`, desde: l.inicio, hasta: fin, turnos: ts.length, comienzo: corta(ts.find((t) => t.quien === 'el')?.texto ?? ''), guarda: [ts.length ? 'texto' : '', b.dice, l.piezaId ? `pieza #${l.piezaId}` : '', db.prepare('SELECT 1 FROM generados WHERE clave = ?').get(`llamada:${l.id}`) ? 'PDF' : ''].filter(Boolean) })
  }
  const conAudio = new Set(hayTabla(db, 'audios') ? (db.prepare(`SELECT ref_id FROM audios WHERE ref_tipo = 'voz_segmento' AND creado_en >= ?`).all(desde) as { ref_id: number }[]).map((r) => r.ref_id) : [])
  let tanda: Seg[] = []
  const cerrar = () => {
    if (!tanda.length) return
    const audios = tanda.filter((s) => conAudio.has(s.id)).length
    const piezas = tanda.filter((s) => s.pieza_id).length
    const b = enBruto('escucha:%', tanda[0].en, tanda.at(-1)!.en)
    out.push({ rollos: b.rollos, clave: `escucha:${tanda[0].en}-${tanda.at(-1)!.en}`, que: 'escucha', titulo: 'Escucha del teléfono', desde: tanda[0].en, hasta: tanda.at(-1)!.en, turnos: tanda.length, comienzo: corta(tanda.find((s) => s.destino !== 'ruido')?.texto ?? tanda[0].texto), guarda: ['texto', b.dice, audios ? `${audios} audio${audios === 1 ? '' : 's'} en tu Drive` : '', piezas ? `${piezas} pieza${piezas === 1 ? '' : 's'}` : ''].filter(Boolean) })
    tanda = []
  }
  for (const s of segmentos(db, desde, ahora)) { if (tanda.length && s.en - tanda.at(-1)!.en > HUECO) cerrar(); tanda.push(s) }
  cerrar()
  for (const s of db.prepare(`SELECT s.id, s.inicio, COALESCE(s.fin, s.ultimo, s.inicio) AS fin, s.informe IS NOT NULL AS informe, COUNT(m.id) AS n, (SELECT texto FROM directo_momentos WHERE sesion_id = s.id AND tipo = 'voz' ORDER BY desde LIMIT 1) AS t FROM directo_sesiones s LEFT JOIN directo_momentos m ON m.sesion_id = s.id WHERE s.inicio >= ? GROUP BY s.id`).all(desde) as any[])
    if (s.n || s.informe) out.push({ rollos: enBruto(`directo:${s.id}`).rollos, clave: `directo:${s.id}`, que: 'directo', titulo: 'Directo', desde: s.inicio, hasta: s.fin, turnos: s.n, comienzo: corta(s.t ?? ''), guarda: ['texto', enBruto(`directo:${s.id}`).dice, s.informe ? 'informe' : ''].filter(Boolean) })
  return out.sort((a, b) => b.desde - a.desde)
}

function turnosDe(db: Db, id: number): Turno[] {
  try { return JSON.parse((db.prepare('SELECT turnos FROM llamadas_vivo WHERE id = ?').get(id) as { turnos: string | null })?.turnos ?? '[]') } catch { return [] }
}
const partir = (clave: string) => {
  const m = /^(llamada|directo):(\d+)$|^(escucha):(\d+)-(\d+)$/.exec(clave)
  if (!m) throw new Error('Esa grabación no existe')
  return m[3] ? { que: 'escucha' as const, id: 0, desde: Number(m[4]), hasta: Number(m[5]) } : { que: m[1] as 'llamada' | 'directo', id: Number(m[2]), desde: 0, hasta: 0 }
}

/** Todo lo que quedó de una: cada cosa dicha, con su hora. */
export function verGrabacion(db: Db, clave: string): { clave: string; dichos: { en: number; quien: string; texto: string }[] } {
  const g = partir(clave)
  if (g.que === 'llamada') return { clave, dichos: turnosDe(db, g.id).map((t) => ({ en: t.en, quien: t.quien === 'el' ? 'Vos' : 'Agente', texto: t.texto })) }
  if (g.que === 'escucha') return { clave, dichos: segmentos(db, g.desde, g.hasta).map((s) => ({ en: s.en, quien: s.destino === 'ruido' ? 'Ruido' : s.destino === 'ajeno' ? 'Otra voz' : '', texto: s.texto })) }
  return { clave, dichos: (db.prepare('SELECT desde, tipo, app, detalle, texto, nota FROM directo_momentos WHERE sesion_id = ? ORDER BY desde, id').all(g.id) as any[]).map((m) => ({ en: m.desde, quien: m.tipo === 'voz' ? 'Vos' : m.tipo === 'medio' ? 'Se escuchó' : 'Pantalla', texto: m.texto ?? [m.app, m.detalle, m.nota].filter(Boolean).join(' · ') })) }
}

// ─── borrar ─────────────────────────────────────────────────────────────

export const LO_QUE_QUEDA = 'Lo que ya se había sacado en limpio de ahí (una tarea, un gasto, un recuerdo) no se tocó.'
type Cuenta = { borrado: string[]; fallo: string[] }

export function sacarPieza(db: Db, id: number | null, c: Cuenta) {
  if (!id || !db.prepare('SELECT 1 FROM corpus WHERE id = ?').get(id)) return
  db.prepare('DELETE FROM vectores WHERE pieza_id = ?').run(id)
  db.prepare('DELETE FROM pasajes WHERE pieza_id = ?').run(id)
  db.prepare(`DELETE FROM tareas WHERE corpus_id = ? AND estado IN ('pendiente', 'asignada')`).run(id)
  db.prepare('UPDATE tareas SET corpus_id = NULL WHERE corpus_id = ?').run(id)
  db.prepare('DELETE FROM corpus WHERE id = ?').run(id)
  c.borrado.push(`la pieza #${id} de tu corpus`)
}
/** Un mensaje del chat que traía lo grabado: queda el lugar, sin el texto. */
function sacarDelChat(db: Db, donde: string, ...args: (string | number)[]) {
  return Number(db.prepare(`UPDATE mensajes SET texto = '(borrado: era una grabación)' WHERE rol = 'operador' AND ${donde}`).run(...args).changes)
}

async function sacarEscucha(db: Db, xs: Seg[], c: Cuenta) {
  if (!xs.length) return
  const D = await import('./google/drive.ts')
  let audios = 0, chat = 0
  for (const s of xs) {
    const colas = new Set<number>((db.prepare(`SELECT id FROM drive_cola WHERE origen = 'teléfono' AND descripcion = ? AND ABS(creado - ?) < 600000`).all(s.texto, s.creado_en) as { id: number }[]).map((r) => r.id))
    if (hayTabla(db, 'audios')) {
      for (const a of db.prepare(`SELECT id, archivo FROM audios WHERE ref_tipo = 'voz_segmento' AND ref_id = ?`).all(s.id) as { id: number; archivo: string }[]) {
        const d = D.enDrive(db, a.archivo)
        if (d?.colaId) colas.add(d.colaId)
        db.prepare('DELETE FROM transcripciones WHERE audio_id = ?').run(a.id)
        db.prepare('DELETE FROM audios WHERE id = ?').run(a.id)
        D.olvidarAdjunto(db, a.archivo)
      }
    }
    for (const id of colas) { try { await D.borrarDeCola(db, id); audios++ } catch (e) { c.fallo.push(`un audio en tu Drive (${e instanceof Error ? e.message : e})`) } }
    if (s.destino === 'chat') chat += sacarDelChat(db, 'texto = ? AND ABS(en - ?) < 600000', s.texto, s.creado_en)
    sacarPieza(db, s.pieza_id, c)
    db.prepare('DELETE FROM voz_segmentos WHERE id = ?').run(s.id)
    db.prepare('DELETE FROM voz_turnos WHERE dispositivo_id = ? AND texto = ? AND inicio = ?').run(s.dispositivo_id, s.texto, s.en)
  }
  c.borrado.push(`${xs.length} tramo${xs.length === 1 ? '' : 's'} escuchado${xs.length === 1 ? '' : 's'}`)
  if (audios) c.borrado.push(`${audios} audio${audios === 1 ? '' : 's'} (los de Drive, a su papelera)`)
  if (chat) c.borrado.push(`${chat} mensaje${chat === 1 ? '' : 's'} del chat`)
}

/** Borra una grabación entera o, con desde y hasta, solo ese tramo. No se deshace. */
export async function borrarGrabacion(db: Db, clave: string, o: { desde?: number | null; hasta?: number | null } = {}, ahora = Date.now()): Promise<{ clave: string; borrado: string[]; fallo: string[]; queda: string }> {
  const g = partir(clave)
  const c: Cuenta = { borrado: [], fallo: [] }
  const tramo = o.desde != null || o.hasta != null
  const desde = o.desde ?? 0, hasta = o.hasta ?? Number.MAX_SAFE_INTEGER
  if (tramo && !(desde <= hasta)) throw new Error('Ese tramo termina antes de empezar')
  const dentro = (en: number) => en >= desde && en <= hasta
  if (g.que === 'escucha') {
    const xs = segmentos(db, g.desde, g.hasta).filter((s) => !tramo || dentro(s.en))
    if (xs.length) await callarBruto(db, 'escucha:%', { desde: Math.min(...xs.map((s) => s.en)), hasta: Math.max(...xs.map((s) => s.fin ?? s.en + 60_000)) }, c)
    await sacarEscucha(db, xs, c)
  } else if (tramo) await callarBruto(db, clave, { desde, hasta }, c)
  if (g.que === 'llamada') {
    const L = await import('./llamadas-vivo.ts')
    L.llamadasEntre(db, 0, 1) // la tabla
    const l = db.prepare('SELECT * FROM llamadas_vivo WHERE id = ?').get(g.id) as any
    if (!l) throw new Error('Esa llamada no existe')
    const fin = l.fin ?? ahora
    const todos = turnosDe(db, g.id)
    const quedan = tramo ? todos.filter((t) => !dentro(t.en)) : []
    if (tramo && todos.length && quedan.length === todos.length) return { clave, ...c, queda: LO_QUE_QUEDA }
    // Las llamadas de antes pasaban por el chat, tramo por tramo.
    await sacarEscucha(db, segmentos(db, l.inicio, fin).filter((s) => s.llamada === g.id && (!tramo || dentro(s.en))), c)
    // Sin turnos guardados (la llamada se cortó mal), un tramo es solo del audio: el resto de la llamada queda.
    if (tramo && !todos.length && c.borrado.includes(EL_BRUTO) && (await import('./rollos.ts')).rollosEntre(db, clave).length) return { clave, ...c, queda: LO_QUE_QUEDA }
    await sacarInforme(db, g.id, c)
    if (quedan.length) {
      // Queda la llamada sin ese tramo: la pieza y el PDF se rehacen con el resto.
      db.prepare('UPDATE llamadas_vivo SET turnos = ? WHERE id = ?').run(JSON.stringify(quedan), g.id)
      if (l.pieza_id) for (const t of ['vectores', 'pasajes']) db.prepare(`DELETE FROM ${t} WHERE pieza_id = ?`).run(l.pieza_id)
      await L.terminarLlamada(db, g.id, fin)
      c.borrado = [...c.borrado.filter((x) => x === EL_BRUTO), `${todos.length - quedan.length === 1 ? 'un turno' : `${todos.length - quedan.length} turnos`} de la llamada (la pieza y el PDF se rehicieron sin eso)`]
    } else {
      sacarDelChat(db, 'texto LIKE ?', `☎ Llamada de %[#${l.pieza_id ?? 'x'}]%`)
      sacarPieza(db, l.pieza_id ?? null, c)
      await sacarBruto(db, clave, c)
      db.prepare('DELETE FROM llamadas_vivo WHERE id = ?').run(g.id)
      c.borrado.unshift('la llamada')
    }
  }
  if (g.que === 'directo') {
    const s = db.prepare('SELECT * FROM directo_sesiones WHERE id = ?').get(g.id) as any
    if (!s) throw new Error('Ese Directo no existe')
    if (!tramo && s.estado === 'activa') throw new Error('Ese Directo sigue prendido: cerralo primero, o borrá solo un tramo')
    const n = Number(db.prepare('DELETE FROM directo_momentos WHERE sesion_id = ? AND hasta >= ? AND desde <= ?').run(g.id, desde, hasta).changes)
    if (tramo && !n) return { clave, ...c, queda: LO_QUE_QUEDA }
    if (!tramo) await sacarBruto(db, clave, c)
    // Su voz y el informe salieron de esos momentos: su voz se rehace con lo que queda; el informe se va.
    const fecha = new Date(s.inicio).toISOString()
    const voz = db.prepare(`SELECT desde, texto FROM directo_momentos WHERE sesion_id = ? AND tipo = 'voz' ORDER BY desde, id`).all(g.id) as { desde: number; texto: string }[]
    for (const p of db.prepare(`SELECT id FROM corpus WHERE fuente = 'operador' AND titulo LIKE 'Directo · % · lo que dijo' AND fecha = ?`).all(fecha) as { id: number }[]) {
      if (!voz.length) { sacarPieza(db, p.id, c); continue }
      for (const t of ['vectores', 'pasajes']) db.prepare(`DELETE FROM ${t} WHERE pieza_id = ?`).run(p.id)
      db.prepare('UPDATE corpus SET contenido = ? WHERE id = ?').run(voz.map((m) => `[${new Date(m.desde).toTimeString().slice(0, 5)}] ${m.texto}`).join('\n'), p.id)
    }
    sacarPieza(db, s.pieza_id ?? null, c)
    if (s.informe) c.borrado.push('el informe')
    c.borrado.unshift(tramo ? `${n} momento${n === 1 ? '' : 's'} del Directo` : 'el Directo')
    if (tramo) db.prepare('UPDATE directo_sesiones SET informe = NULL, resumen = NULL, pieza_id = NULL WHERE id = ?').run(g.id)
    else db.prepare('DELETE FROM directo_sesiones WHERE id = ?').run(g.id)
  }
  return { clave, ...c, queda: LO_QUE_QUEDA }
}

const EL_BRUTO = 'esos segundos del audio en bruto'
/** Un tramo de la tanda en bruto: queda en silencio, y sale de su documento (rollos.ts). */
async function callarBruto(db: Db, origen: string, t: { desde: number; hasta: number }, c: Cuenta) {
  try { if (await (await import('./rollos.ts')).silenciar(db, origen, [t])) c.borrado.push(EL_BRUTO) } catch (e) { c.fallo.push(`el audio en bruto (${e instanceof Error ? e.message : e})`) }
}
async function sacarBruto(db: Db, origen: string, c: Cuenta) {
  try { if (await (await import('./rollos.ts')).borrarRollos(db, origen)) c.borrado.push('el audio en bruto y su documento') } catch (e) { c.fallo.push(`el audio en bruto (${e instanceof Error ? e.message : e})`) }
}

/** El PDF de una llamada: el archivo, su entrada en el Archivo y su copia en Drive. */
async function sacarInforme(db: Db, id: number, c: Cuenta) {
  const D = await import('./google/drive.ts')
  const { dirAdjuntos } = await import('./chat/adjuntos.ts')
  const archivo = `llamada-${id}.pdf`
  const estaba = db.prepare('DELETE FROM generados WHERE clave = ? OR adjunto = ?').run(`llamada:${id}`, archivo).changes > 0
  const d = D.enDrive(db, archivo)
  try { if (d?.colaId) await D.borrarDeCola(db, d.colaId); else if (d?.fileId) await D.borrarDeDrive(db, d.fileId) } catch (e) { c.fallo.push(`el PDF en tu Drive (${e instanceof Error ? e.message : e})`) }
  D.olvidarAdjunto(db, archivo)
  const ruta = path.join(dirAdjuntos(), archivo)
  if (fs.existsSync(ruta)) fs.rmSync(ruta, { force: true })
  if (estaba) c.borrado.push('el PDF')
}
