/**
 * Las llamadas en vivo con un agente (Fragua #457) y las marcas de la grabadora (Fragua #460).
 * Una llamada sale del teléfono. Usa la misma sesión de audio que la escucha, así la voz del agente y la transcripción no
 * se pelean el micrófono. Acá queda su rastro:
 * - empieza y termina, con su duración; cortar y retomar en menos de RETOMAR_MS sigue la misma llamada (suma un corte);
 * - al terminar, lo que se dijo (sus turnos por voz y lo que contestó el agente, del chat de Hoy entre el inicio y el fin)
 *   queda como pieza suya en el corpus. La pipeline de siempre le saca las entidades;
 * - el Diario del día la muestra (inicio, fin, duración).
 * Una marca es «esto importa»: un toque mientras graba. Queda la hora (y una nota, si la dice) y aparece en el Diario.
 */
import type { Db } from './db.ts'

export const RETOMAR_MS = 10 * 60_000
export type Llamada = { id: number; agente: string; inicio: number; fin: number | null; cortes: number; piezaId: number | null }
export type Marca = { id: number; en: number; nota: string | null }

const listas = new WeakSet<Db>()
function esquema(db: Db) {
  if (listas.has(db)) return
  db.exec(`CREATE TABLE IF NOT EXISTS llamadas_vivo (
    id INTEGER PRIMARY KEY AUTOINCREMENT, dispositivo_id INTEGER, agente TEXT NOT NULL, inicio INTEGER NOT NULL, fin INTEGER,
    cortes INTEGER NOT NULL DEFAULT 0, pieza_id INTEGER);
  CREATE INDEX IF NOT EXISTS llamadas_vivo_inicio ON llamadas_vivo(inicio);
  CREATE TABLE IF NOT EXISTS voz_marcas (id INTEGER PRIMARY KEY AUTOINCREMENT, dispositivo_id INTEGER, en INTEGER NOT NULL, nota TEXT);
  CREATE INDEX IF NOT EXISTS voz_marcas_en ON voz_marcas(en);`)
  listas.add(db)
}
const deFila = (r: any): Llamada => ({ id: r.id, agente: r.agente, inicio: r.inicio, fin: r.fin ?? null, cortes: r.cortes, piezaId: r.pieza_id ?? null })
const hm = (ms: number) => new Date(ms).toTimeString().slice(0, 5)
const nombreAgente = (a: string) => (a === 'mastropiero' ? 'Mastropiero' : a)

/** Empieza una llamada. Si la última de este dispositivo terminó hace menos de RETOMAR_MS (o quedó abierta), sigue esa. */
export function empezarLlamada(db: Db, dispositivoId: number | null, agente = 'mastropiero', ahora = Date.now()): Llamada & { retomada: boolean } {
  esquema(db)
  const ultima = db.prepare('SELECT * FROM llamadas_vivo WHERE dispositivo_id IS ? AND agente = ? ORDER BY id DESC LIMIT 1').get(dispositivoId, agente) as any
  if (ultima && (ultima.fin == null || ahora - ultima.fin < RETOMAR_MS)) {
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

/** Termina la llamada: queda el fin y, si habló, la pieza con lo que se dijo (si la retomó, se actualiza la misma). */
export async function terminarLlamada(db: Db, id: number, ahora = Date.now()): Promise<Llamada & { minutos: number; turnos: number }> {
  esquema(db)
  const r = db.prepare('SELECT * FROM llamadas_vivo WHERE id = ?').get(id) as any
  if (!r) throw new Error(`No hay llamada ${id}`)
  const fin = r.fin ?? ahora
  db.prepare('UPDATE llamadas_vivo SET fin = ? WHERE id = ?').run(fin, id)
  const minutos = Math.max(1, Math.round((fin - r.inicio) / 60_000))
  const { texto, turnos } = transcripcionDe(db, { inicio: r.inicio, fin, agente: r.agente })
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
  return { ...deFila(db.prepare('SELECT * FROM llamadas_vivo WHERE id = ?').get(id)), piezaId, minutos, turnos }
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
