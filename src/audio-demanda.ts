/**
 * Audio a demanda (Fragua #484), desde donde está el material y con un botón:
 * - una clase de la Academia, al nivel que pida (de Niño de 10 a Frontera), de unos 10 minutos;
 * - un debate a dos voces sobre un cuaderno, de unos 30.
 * Lo graba el podcast del Taller (guion por capítulos, con el largo respetado) por su cola, y al terminar le llega solo:
 * el mp3 a su WhatsApp (o a su Telegram) y a su Drive. El material sale de la clase o del cuaderno, no de su archivo.
 */
import type { Db } from './db.ts'

export type PedidoAudio = { de: 'clase' | 'cuaderno'; id: number; nivel: number | null; minutos: number }
export type Episodio = { temas: string; contexto: string; minutos: number; formato: 'clase' | 'debate'; regla: string; meta: Record<string, unknown>; cuadernoId?: number }

const MINUTOS = { clase: 10, cuaderno: 30 }
const entre = (n: unknown, min: number, max: number, si: number) => { const x = Math.round(Number(n)); return Number.isFinite(x) && x > 0 ? Math.min(max, Math.max(min, x)) : si }

/** Busca por id o por nombre (por el chat dice «la de electrónica», no un número). */
function hallar(db: Db, tabla: 'cuadernos' | 'aprendizajes', campo: 'titulo' | 'tema', que: unknown): { id: number; nombre: string } {
  const t = String(que ?? '').trim()
  const fila = (/^\d+$/.test(t)
    ? db.prepare(`SELECT id, ${campo} AS nombre FROM ${tabla} WHERE id = ?`).get(Number(t))
    : t ? db.prepare(`SELECT id, ${campo} AS nombre FROM ${tabla} WHERE ${campo} LIKE ? ESCAPE '\\' ORDER BY LENGTH(${campo}) LIMIT 1`).get(`%${t.replace(/[\\%_]/g, '\\$&')}%`) : null) as { id: number; nombre: string } | null
  if (!fila) throw new Error(tabla === 'cuadernos' ? `No encuentro el cuaderno «${t}»` : `No encuentro «${t}» en su Academia`)
  return fila
}

/** Lo que se encola: se valida al pedirlo (así el error se ve en el momento y no media hora después en la cola). */
export function pedirAudio(db: Db, b: { sesion?: unknown; dominio?: unknown; cuaderno?: unknown; nivel?: unknown; minutos?: unknown }): { args: Record<string, unknown>; titulo: string } {
  if (b.cuaderno != null && b.cuaderno !== '') {
    const c = hallar(db, 'cuadernos', 'titulo', b.cuaderno)
    if (!db.prepare('SELECT 1 FROM cuaderno_fuentes WHERE cuaderno_id = ? LIMIT 1').get(c.id)) throw new Error('El cuaderno no tiene fuentes todavía')
    return { args: { tipo: 'charla', de: 'cuaderno', cuaderno: c.id, minutos: entre(b.minutos, 3, 40, MINUTOS.cuaderno) }, titulo: `Debate · ${c.nombre}` }
  }
  const s = b.sesion ? db.prepare('SELECT id, aprendizaje_id AS dominio, tema, nivel FROM tutor_sesiones WHERE id = ?').get(Number(b.sesion)) as { id: number; dominio: number; tema: string; nivel: number } | undefined : null
  if (b.sesion && !s) throw new Error(`No existe la clase ${b.sesion}`)
  const d = s ? { id: s.dominio, nombre: s.tema } : hallar(db, 'aprendizajes', 'tema', b.dominio)
  return { args: { tipo: 'charla', de: 'clase', dominio: d.id, sesion: s?.id ?? null, nivel: b.nivel ? entre(b.nivel, 1, 6, 1) : null, minutos: entre(b.minutos, 3, 40, MINUTOS.clase) }, titulo: `Clase · ${d.nombre}` }
}

async function episodioDeClase(db: Db, b: Record<string, any>): Promise<Episodio> {
  const ac = await import('./academia.ts')
  const d = ac.leerDominio(db, Number(b.dominio))
  if (!d) throw new Error('Ese dominio ya no está en su Academia')
  // La clase que estaba mirando; si no dijo cuál, la que está lista o la última que tuvo.
  const sid = Number(b.sesion) || (db.prepare(`SELECT id FROM tutor_sesiones WHERE aprendizaje_id = ? AND tipo = 'clase' ORDER BY CASE estado WHEN 'en_curso' THEN 0 WHEN 'lista' THEN 1 ELSE 2 END, id DESC LIMIT 1`).get(d.id) as { id: number } | undefined)?.id
  const s = sid ? ac.leerSesionTutor(db, sid) : null
  const tema = s?.paquete?.tema ?? s?.tema ?? ac.listarDominios(db, Date.now(), d.id)[0]?.temaSiguiente ?? d.tema
  const n = ac.NIVELES_TUTOR[Math.max(1, Math.min(6, Number(b.nivel) || s?.nivel || d.tutorNivel)) - 1]
  let material = ''
  try { material = (await ac.materialParaClase(db, d, tema)).texto } catch { /* sin material: con la clase alcanza */ }
  const p = s?.paquete
  const contexto = [
    p?.explicacion ? `La clase escrita (nivel ${s!.nivel}):\n${p.explicacion}` : '',
    p?.ejemplos?.length ? `Ejemplos:\n${p.ejemplos.map((x) => `- ${x}`).join('\n')}` : '',
    p?.preguntas?.length ? `Lo que tiene que poder responder al final:\n${p.preguntas.map((x) => `- ${x.pregunta} (${x.clave})`).join('\n')}` : '',
    material ? `Material suyo y de su archivo:\n${material}` : '',
  ].filter(Boolean).join('\n\n')
  return {
    temas: tema === d.tema ? tema : `${tema} (${d.tema})`, contexto, minutos: Number(b.minutos) || MINUTOS.clase, formato: 'clase',
    regla: `Es una clase del nivel ${n.n} (${n.nombre}). ${n.regla}`, meta: { dominioId: d.id, sesionId: s?.id ?? null, nivel: n.n },
  }
}

async function episodioDeCuaderno(db: Db, b: Record<string, any>): Promise<Episodio> {
  const { fragmentosPara, leerCuaderno } = await import('./cuadernos.ts')
  const c = leerCuaderno(db, Number(b.cuaderno))
  if (!c) throw new Error('Ese cuaderno ya no existe')
  const frs = fragmentosPara(db, c.id, null, 20)
  return {
    temas: c.titulo, contexto: [c.descripcion ?? '', ...frs.map((f) => `(${f.pieza.titulo})\n${f.texto}`)].filter(Boolean).join('\n\n---\n\n'),
    minutos: Number(b.minutos) || MINUTOS.cuaderno, formato: 'debate', regla: '', meta: { cuadernoId: c.id }, cuadernoId: c.id,
  }
}

/** El material listo para grabar (corre cuando le toca en la cola: toma la clase o el cuaderno como estén en ese momento). */
export const episodioDe = (db: Db, b: Record<string, any>): Promise<Episodio> => (b.de === 'cuaderno' ? episodioDeCuaderno(db, b) : episodioDeClase(db, b))
