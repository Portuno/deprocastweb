/**
 * El estado real de algo antes de proponerlo (Fragua #425). Antes de armar una banda, sugerir una tarea o repetir un
 * pendiente, se mira si ya está hecho o si ya no existe: las misiones (hechas o abiertas), los proyectos cuya ficha dice
 * que terminaron, y lo que él mismo dijo que hizo (en el chat o en sus piezas propias). Cada veredicto lleva su fuente y
 * su fecha; sin fuente, es «no veo si ya está», no un pendiente.
 *
 * Y lo que él dice que hizo («ya mandé el corte», «terminé el guion») cierra en el acto la misión abierta que nombra.
 */
import { fechaLocal, type Db } from './db.ts'
import { actualizarMision } from './misiones.ts'

const DIA = 86_400_000

export type FuenteEstado = { tipo: 'mision' | 'proyecto' | 'dicho' | 'pieza'; id: number; titulo: string; fecha: string | null }
export type EstadoReal = { estado: 'hecha' | 'terminado' | 'abierta' | 'sin_fuente'; fuente: FuenteEstado | null; motivo: string }

const norm = (s: string | null | undefined) => (s ?? '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9ñ\s]/g, ' ').replace(/\s+/g, ' ').trim()
const VACIAS = new Set([
  'para', 'como', 'sobre', 'desde', 'hasta', 'entre', 'cuando', 'donde', 'porque', 'tiene', 'tengo', 'hacer', 'hace', 'hice', 'todo', 'toda',
  'todos', 'todas', 'cada', 'otra', 'otro', 'solo', 'esta', 'este', 'esto', 'estos', 'estas', 'ese', 'esa', 'eso', 'algo', 'pero', 'mismo',
  'misma', 'ahora', 'despues', 'antes', 'hoy', 'manana', 'ayer', 'ya', 'que', 'con', 'los', 'las', 'del', 'una', 'uno', 'unos', 'unas',
  'mas', 'muy', 'bien', 'listo', 'lista', 'tarea', 'banda', 'minutos', 'terminar', 'termine', 'terminado', 'terminada', 'cerrar', 'cerre',
])
/** Las palabras que cuentan para decir que dos textos hablan de lo mismo (los números también: «escena 5»). */
const palabras = (s: string | null | undefined) => new Set(norm(s).split(' ').filter((w) => (w.length >= 4 || /^\d+$/.test(w)) && !VACIAS.has(w)))
/** Habla de lo mismo: comparten 2 palabras fuertes y al menos la mitad de las de la tarea (o la única que tiene). */
export function hablaDe(tarea: string, otro: string): boolean {
  const t = palabras(tarea)
  if (!t.size) return false
  const o = palabras(otro)
  const comunes = [...t].filter((w) => o.has(w)).length
  return t.size === 1 ? comunes === 1 : comunes >= 2 && comunes / t.size >= 0.5
}

/** Un dicho de «lo hice»: primera persona y verbo terminado. */
const HECHO = /\b(ya (lo |la |los |las )?(hice|tengo|mande|envie|termine|cerre|resolvi|entregue|publique|subi|pague|confirme|llame|escribi|grabe)|(lo |la )?(termine|cerre|mande|envie|entregue|resolvi|publique|pague|grabe)\b|(ya )?(esta|quedo) (hecho|hecha|listo|lista|cerrado|cerrada|terminado|terminada|resuelto|resuelta|mandado|enviado))/
/** Lo que lo desdice: negado, a medias o por hacer. */
const NO_HECHO = /\b(no (lo |la )?(hice|termine|cerre|mande|envie|esta|quedo)|todavia|falta|faltan|casi|a medias|la mitad|parte de|empece|voy a|tengo que|hay que|mañana|manana)\b/
export function diceHecho(frase: string): boolean {
  const t = norm(frase)
  return HECHO.test(t) && !NO_HECHO.test(t)
}
const frases = (texto: string) => texto.split(/(?<=[.!?\n;])\s+|\n+/).map((f) => f.trim()).filter((f) => f.length >= 6 && f.length <= 400)

/** Lo que dice la ficha de un proyecto que ya terminó (y no «por terminar» ni «sin estrenar»). */
const TERMINADO = /\b(terminad[oa]|finalizad[oa]|estrenad[oa]|entregad[oa]|cerrad[oa]|archivad[oa]|completad[oa]|publicad[oa]|lanzad[oa]|hech[oa]|cancelad[oa]|abandonad[oa])\b/
const NO_TERMINADO = /\b(por|sin|no|casi|antes de|a punto de|en)\s+(terminar|estrenar|entregar|cerrar|publicar|lanzar|curso|marcha|proceso)|\bsin (terminar|estrenar)\b/

type Visto = { tipo: FuenteEstado['tipo']; id: number; titulo: string; texto: string; en: number }
/** Lo que se mira, cargado una vez para revisar muchas cosas de una (una run trae decenas de bandas). */
export type ContextoEstado = { hechas: Visto[]; abiertas: Visto[]; terminados: (Visto & { nombres: string[] })[]; dichos: Visto[] }

export function contextoDeEstado(db: Db, ahora = Date.now()): ContextoEstado {
  const desde = ahora - 60 * DIA
  const misiones = db.prepare(
    `SELECT id, titulo, detalle, estado, COALESCE(cerrada_en, creada_en) AS en FROM misiones
     WHERE personaje = 'jugador' AND estado IN ('hecha', 'activa', 'sugerida') AND (estado != 'hecha' OR COALESCE(cerrada_en, creada_en) >= ?)
     ORDER BY id DESC LIMIT 800`,
  ).all(desde) as { id: number; titulo: string; detalle: string | null; estado: string; en: number }[]
  const hechas = misiones.filter((m) => m.estado === 'hecha').map((m) => ({ tipo: 'mision' as const, id: m.id, titulo: m.titulo, texto: m.titulo, en: m.en }))
  const abiertas = misiones.filter((m) => m.estado !== 'hecha').map((m) => ({ tipo: 'mision' as const, id: m.id, titulo: m.titulo, texto: m.titulo, en: m.en }))
  const terminados: ContextoEstado['terminados'] = []
  for (const e of db.prepare(`SELECT id, nombre, alias, json_extract(meta, '$.ficha.estado') AS estado, creada_en FROM entidades WHERE tipo IN ('proyecto', 'agrupacion', 'empresa') AND json_extract(meta, '$.ficha.estado') IS NOT NULL`).all() as { id: number; nombre: string; alias: string | null; estado: unknown; creada_en: number }[]) {
    const estado = norm(typeof e.estado === 'string' ? e.estado : JSON.stringify(e.estado))
    if (!TERMINADO.test(estado) || NO_TERMINADO.test(estado)) continue
    let alias: string[] = []
    try { alias = JSON.parse(e.alias ?? '[]') } catch { /* sin alias */ }
    terminados.push({ tipo: 'proyecto', id: e.id, titulo: e.nombre, texto: String(e.estado), en: e.creada_en, nombres: [e.nombre, ...alias].map(norm).filter((n) => n.length >= 4) })
  }
  // Lo que él dijo que hizo: sus mensajes del chat y sus piezas propias recientes, frase por frase.
  const dichos: Visto[] = []
  for (const m of db.prepare(`SELECT id, texto, en FROM mensajes WHERE rol = 'operador' AND en >= ? AND texto IS NOT NULL ORDER BY id DESC LIMIT 600`).all(desde) as { id: number; texto: string; en: number }[]) {
    for (const f of frases(m.texto)) if (diceHecho(f)) dichos.push({ tipo: 'dicho', id: m.id, titulo: f.slice(0, 160), texto: f, en: m.en })
  }
  for (const p of db.prepare(`SELECT id, titulo, substr(contenido, 1, 6000) AS contenido, creado_en FROM corpus WHERE creado_en >= ? AND fuente IN (SELECT id FROM fuentes WHERE nivel = 'propia') ORDER BY id DESC LIMIT 300`).all(desde) as { id: number; titulo: string; contenido: string; creado_en: number }[]) {
    for (const f of frases(p.contenido)) if (diceHecho(f)) dichos.push({ tipo: 'pieza', id: p.id, titulo: p.titulo, texto: f, en: p.creado_en })
  }
  return { hechas, abiertas, terminados, dichos }
}

const fuenteDe = (v: Visto): FuenteEstado => ({ tipo: v.tipo, id: v.id, titulo: v.titulo, fecha: fechaLocal(v.en) })
const masNueva = (xs: Visto[]) => xs.reduce<Visto | null>((a, b) => (!a || b.en > a.en ? b : a), null)

/** El estado real de una cosa (título y, si hay, detalle), con su fuente. */
export function estadoReal(ctx: ContextoEstado, titulo: string, detalle?: string | null): EstadoReal {
  const texto = `${titulo} ${detalle ?? ''}`
  const t = ` ${norm(texto)} `
  const proyecto = ctx.terminados.find((p) => p.nombres.some((n) => t.includes(` ${n} `)))
  if (proyecto) return { estado: 'terminado', fuente: fuenteDe(proyecto), motivo: `${proyecto.titulo} ya está ${norm(proyecto.texto).slice(0, 40)} (su ficha)` }
  const abierta = masNueva(ctx.abiertas.filter((m) => hablaDe(titulo, m.texto)))
  const hecha = masNueva(ctx.hechas.filter((m) => hablaDe(titulo, m.texto)))
  const dicho = masNueva(ctx.dichos.filter((d) => hablaDe(titulo, d.texto)))
  // Lo hecho manda si es posterior a la abierta que lo nombra (una abierta más nueva es que volvió a hacer falta).
  const ultimaHecha = masNueva([hecha, dicho].filter((x): x is Visto => !!x))
  if (ultimaHecha && (!abierta || ultimaHecha.en >= abierta.en)) {
    return ultimaHecha.tipo === 'mision'
      ? { estado: 'hecha', fuente: fuenteDe(ultimaHecha), motivo: `ya la hiciste (misión del ${fechaLocal(ultimaHecha.en)})` }
      : { estado: 'hecha', fuente: fuenteDe(ultimaHecha), motivo: `dijiste que ya está el ${fechaLocal(ultimaHecha.en)}: «${ultimaHecha.texto.slice(0, 80)}»` }
  }
  if (abierta) return { estado: 'abierta', fuente: fuenteDe(abierta), motivo: `sigue abierta (misión del ${fechaLocal(abierta.en)})` }
  return { estado: 'sin_fuente', fuente: null, motivo: 'no veo si ya está' }
}

/** Ya no va: hecha o de un proyecto terminado. */
export const yaNoVa = (e: EstadoReal) => e.estado === 'hecha' || e.estado === 'terminado'

/** Separa lo que todavía va de lo que ya está hecho o ya no existe, con el motivo de cada una que se saca. */
export function filtrarPorEstado<T extends { titulo: string; detalle?: string | null }>(ctx: ContextoEstado, xs: T[]): { quedan: T[]; sacadas: { x: T; motivo: string }[] } {
  const quedan: T[] = []
  const sacadas: { x: T; motivo: string }[] = []
  for (const x of xs) {
    const e = estadoReal(ctx, x.titulo, x.detalle)
    if (yaNoVa(e)) sacadas.push({ x, motivo: e.motivo })
    else quedan.push(x)
  }
  return { quedan, sacadas }
}

/** Para el prompt de la run: lo que ya está hecho o terminado, para que no arme bandas de eso. */
export function yaHechoParaPrompt(ctx: ContextoEstado, ahora = Date.now()): string {
  const recientes = [...ctx.hechas, ...ctx.dichos].filter((x) => x.en >= ahora - 21 * DIA).sort((a, b) => b.en - a.en).slice(0, 25)
  const l = [
    ...ctx.terminados.slice(0, 15).map((p) => `- ${p.titulo}: ${String(p.texto).slice(0, 60)} (proyecto terminado: nada de bandas para hacerlo)`),
    ...recientes.map((x) => `- ${x.texto.slice(0, 120)} (${x.tipo === 'mision' ? 'misión hecha' : 'él dijo que ya está'} el ${fechaLocal(x.en)})`),
  ]
  return l.length ? `Ya hecho o terminado (verificado: no armes bandas ni tareas de esto, salvo que él lo pida de nuevo):\n${l.join('\n')}` : ''
}

/**
 * Lo que él dice en el chat que ya hizo cierra la misión abierta que nombra, en el acto (con la fecha y su frase).
 * Conservador: solo misiones suyas abiertas que la frase nombra con claridad, y nunca si la frase dice que falta algo.
 */
export function cerrarLoQueDiceHecho(db: Db, texto: string, ahora = Date.now()): { id: number; titulo: string }[] {
  const dichas = frases(texto).filter(diceHecho)
  if (!dichas.length) return []
  // Primarias y side quests (la principal es su norte: no se cierra con una frase; las bandas tienen su propio botón).
  const abiertas = db.prepare(`SELECT id, titulo FROM misiones WHERE personaje = 'jugador' AND estado = 'activa' AND run_id IS NULL AND nivel IN ('primaria', 'terciaria') ORDER BY id DESC LIMIT 400`).all() as { id: number; titulo: string }[]
  const out: { id: number; titulo: string }[] = []
  for (const m of abiertas) {
    const frase = dichas.find((f) => hablaDe(m.titulo, f))
    if (!frase) continue
    try { actualizarMision(db, m.id, { estado: 'hecha', feedback: `Cerrada al decirlo en el chat el ${fechaLocal(ahora)}: «${frase.slice(0, 200)}»` }, { por: 'operador', ahora }) } catch { continue }
    out.push(m)
    if (out.length >= 5) break
  }
  return out
}
