/**
 * Lo que Mastropiero le sugiere, y lo que él contesta, cambia el sistema (plan v37). Cada respuesta que nombra una misión
 * abierta suya («hacé el presupuesto de Ana») la deja anotada como sugerida en esa charla. Si después dice «ya la hice»,
 * se marca hecha en el acto, sin pasar por el modelo; si dice «no me la vuelvas a sugerir» o «sacala», se descarta. Y el
 * prompt sabe qué le sugirió hace poco, así lo que no resuelve la regla lo resuelve el modelo con la misión correcta.
 *
 * Una misión cerrada no se vuelve a sugerir porque deja de estar abierta (todas las listas que ve Mastropiero son de
 * abiertas).
 */
import type { Db } from '../db.ts'
import { actualizarMision, leerMision, listarMisiones, marcarSecundaria } from '../misiones.ts'

const VENTANA = 3 * 3_600_000
const normal = (s: string) => s.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9ñ\s]/g, ' ').replace(/\s+/g, ' ').trim()

/** Las misiones abiertas suyas que nombra un texto (por título, o por [#id]). */
export function misionesNombradas(db: Db, texto: string): { id: number; titulo: string }[] {
  const t = ` ${normal(texto)} `
  const ids = new Set([...texto.matchAll(/\[#(\d+)\]|#(\d+)\b/g)].map((m) => Number(m[1] ?? m[2])))
  return listarMisiones(db, { abiertas: true, limite: 300 })
    .filter((m) => m.personaje === 'jugador' && (m.estado === 'activa' || m.estado === 'sugerida'))
    .filter((m) => { const n = normal(m.titulo); return ids.has(m.id) || (n.length >= 8 && t.includes(` ${n} `)) })
    .map((m) => ({ id: m.id, titulo: m.titulo }))
}

/**
 * Lo demás que nombró (plan v38, «ya la hice» para todo): correos sin atender (por su asunto), encargos programados (por
 * su título) y propuestas abiertas de La Fragua. Así «ya le contesté» o «pausá ese» se resuelven con la herramienta justa.
 */
function anotarMencionados(db: Db, cid: number, respuesta: string, ahora: number): { tipo: string; ref: string; titulo: string }[] {
  const t = ` ${normal(respuesta)} `
  const esta = (titulo: string) => { const n = normal(titulo); return n.length >= 8 && t.includes(` ${n} `) }
  const ins = db.prepare('INSERT INTO chat_mencionados (conversacion_id, tipo, ref, titulo, en) VALUES (?, ?, ?, ?, ?) ON CONFLICT (conversacion_id, tipo, ref) DO UPDATE SET en = excluded.en')
  const tabla = (sql: string) => { try { return db.prepare(sql).all() as { ref: string | number; titulo: string }[] } catch { return [] } }
  const hay: { tipo: string; ref: string; titulo: string }[] = []
  const sumar = (tipo: string, x: { ref: string | number; titulo: string }) => { ins.run(cid, tipo, String(x.ref), x.titulo, ahora); hay.push({ tipo, ref: String(x.ref), titulo: x.titulo }) }
  for (const c of tabla(`SELECT id AS ref, asunto AS titulo FROM correos WHERE atendido = 0 ORDER BY fecha DESC LIMIT 200`)) if (esta(c.titulo)) sumar('correo', c)
  for (const p of tabla(`SELECT id AS ref, titulo FROM programados`)) if (esta(p.titulo)) sumar('programado', p)
  for (const p of tabla(`SELECT id AS ref, titulo FROM propuestas WHERE estado = 'abierta' ORDER BY id DESC LIMIT 200`)) if (esta(p.titulo)) sumar('propuesta', p)
  return hay
}

// ─── lo ya recordado (Fragua #427) ──────────────────────────────────────
//
// El chat cerraba casi cada respuesta con la misma lista de pendientes arrastrados, y él ya lo había marcado como ruido.
// Regla: un pendiente que ya se le recordó y sigue sin acción suya deja de mencionarse. Vuelve solo si él lo nombra o si
// cambia de estado. Vale para todas las charlas (la tabla no es por conversación) y para lo que cuelga al pie aunque no
// sea una misión: las líneas de un cierre tipo «lo que sigue colgado» quedan anotadas por su texto.

/** Si él pregunta por sus pendientes, nombrarlos es contestar, no recordar. */
export const PIDE_PENDIENTES = /pendiente|tarea|side ?quest|qu[eé] (hago|tengo|me falta|sigue|queda)|colgad|abiert[oa]s?\b|recordame|recordarme/i

const ENCABEZADO_PIE = /^(lo que (todavia )?(sigue|siguen|queda|quedan) (colgad|pendient|abiert|en el aire)|(sigue|siguen|queda|quedan) (colgad|pendient|abiert)|pendientes?\b|para no perder de vista|te recuerdo|le recuerdo|recordatorio|de lo pendiente|lo pendiente|todavia (queda|quedan|sigue|siguen))/

/** Las líneas del cierre de pendientes al pie de una respuesta (vacío si no hay). */
export function pieDePendientes(texto: string): string[] {
  const parrafos = texto.trim().split(/\n\s*\n/).slice(-2)
  for (let i = 0; i < parrafos.length; i++) {
    const lineas = parrafos[i].split('\n').map((l) => l.trim()).filter(Boolean)
    const cabeza = normal(lineas[0]?.replace(/^[#>*_\-\s]+/, '') ?? '')
    if (!ENCABEZADO_PIE.test(cabeza)) continue
    // Ítems: las viñetas que siguen (en este párrafo o el próximo), o lo que viene después de los dos puntos, separado.
    const resto = [...lineas.slice(1), ...(parrafos[i + 1]?.split('\n') ?? [])].map((l) => l.trim()).filter((l) => /^([-*•·]|\d+[.)])\s+/.test(l)).map((l) => l.replace(/^([-*•·]|\d+[.)])\s+/, ''))
    const enLinea = lineas[0].includes(':') ? lineas[0].slice(lineas[0].indexOf(':') + 1).split(/;|·|,(?= )| y (?=[A-ZÁÉÍÓÚ])/).map((x) => x.trim()) : []
    // Dicho en prosa («lo que sigue colgado es lo de las casas y el fin de semana»): el párrafo entero, como un ítem.
    const prosa = !resto.length && !enLinea.some((x) => x.length >= 4) ? [lineas.join(' ').slice(0, 160)] : []
    return [...resto, ...enLinea, ...prosa].map((x) => x.replace(/[*_]/g, '').replace(/[.;,]+$/, '').trim()).filter((x) => x.length >= 4).slice(0, 12)
  }
  return []
}

/** Si pide un estado, una lista o un resumen, lo que queda pendiente es la respuesta. */
const PIDE_ESTADO = /c[oó]mo (va|viene|est[aá]|anda|quedamos)|estado|lista|resum|repas|plan|agenda|semana|falta/i
/**
 * La respuesta sin el cierre de pendientes en lista que nadie pidió (Fragua #501: el prompt ya lo decía y volvía igual).
 * Solo cuando es una lista (dos ítems o más) y arriba hay una respuesta: «queda pendiente la firma» en prosa es contenido.
 */
export function quitarPie(respuesta: string, pregunta: string): string {
  if (PIDE_PENDIENTES.test(pregunta) || PIDE_ESTADO.test(pregunta) || pieDePendientes(respuesta).length < 2) return respuesta
  const ps = respuesta.trim().split(/\n\s*\n/)
  const item = (l: string) => /^([-*•·]|\d+[.)])\s+/.test(l.trim())
  for (let i = Math.max(1, ps.length - 2); i < ps.length; i++) {
    const lineas = ps[i].split('\n').filter((l) => l.trim())
    if (!ENCABEZADO_PIE.test(normal(lineas[0]?.replace(/^[#>*_\-\s]+/, '') ?? ''))) continue
    const sigue = !lineas.slice(1).some(item) && !!ps[i + 1]?.split('\n').filter((l) => l.trim()).every(item)
    if (!lineas.slice(1).some(item) && !sigue && !lineas[0].includes(':')) continue
    const queda = [...ps.slice(0, i), ...ps.slice(i + (sigue ? 2 : 1))].join('\n\n').trim()
    if (queda.length >= 20) return queda
  }
  return respuesta
}

const PALABRAS_VACIAS = new Set(['sobre', 'desde', 'hasta', 'entre', 'para', 'porque', 'todavia', 'sigue', 'queda', 'quedan', 'tenes', 'tiene', 'hacer', 'decidir', 'mandar', 'contestar', 'revisar'])
const palabrasDe = (s: string) => normal(s).split(' ').filter((w) => w.length >= 4 && !PALABRAS_VACIAS.has(w))

/** Lo nombró él: si comparte las palabras que importan del título (dos, o la única que tiene). */
function loNombra(texto: string, titulo: string): boolean {
  const suyas = new Set(palabrasDe(texto))
  const del = [...new Set(palabrasDe(titulo))]
  if (!del.length) return false
  return del.filter((w) => suyas.has(w)).length >= Math.min(2, del.length)
}

/** El estado de hoy de lo recordado: null si ya no está pendiente (cerrado, atendido, resuelto). */
function estadoDe(db: Db, tipo: string, ref: string): string | null {
  try {
    if (tipo === 'mision') { const m = leerMision(db, Number(ref)); return m && ['activa', 'sugerida', 'parcial'].includes(m.estado) ? m.estado : null }
    if (tipo === 'correo') return (db.prepare('SELECT atendido FROM correos WHERE id = ?').get(ref) as { atendido: number } | undefined)?.atendido === 0 ? 'sin atender' : null
    if (tipo === 'propuesta') return (db.prepare('SELECT estado FROM propuestas WHERE id = ?').get(ref) as { estado: string } | undefined)?.estado === 'abierta' ? 'abierta' : null
    if (tipo === 'programado') { const p = db.prepare('SELECT activo FROM programados WHERE id = ?').get(ref) as { activo: number } | undefined; return p ? (p.activo ? 'activo' : 'pausado') : null }
  } catch { return null }
  return 'pie'
}

/** Anota lo que se le recordó en una respuesta. Si él había pedido sus pendientes, no cuenta como recordar. */
function anotarRecordados(db: Db, items: { tipo: string; ref: string; titulo: string }[], ahora: number) {
  const poner = db.prepare(`INSERT INTO ya_recordados (clave, tipo, titulo, estado, veces, primera, ultima) VALUES (?, ?, ?, ?, 1, ?, ?)
    ON CONFLICT (clave) DO UPDATE SET titulo = excluded.titulo, ultima = excluded.ultima, veces = CASE WHEN ya_recordados.estado IS excluded.estado THEN ya_recordados.veces + 1 ELSE 1 END, estado = excluded.estado`)
  for (const x of items) {
    const estado = estadoDe(db, x.tipo, x.ref)
    if (estado == null) continue
    poner.run(`${x.tipo}:${x.ref}`, x.tipo, x.titulo, estado, ahora, ahora)
  }
}

/** Lo que él escribe: si nombra algo ya recordado, vuelve a poder hablarse (lo trajo él). */
export function anotarDelOperador(db: Db, texto: string): number {
  try {
    const filas = db.prepare('SELECT clave, titulo FROM ya_recordados').all() as { clave: string; titulo: string }[]
    const borrar = db.prepare('DELETE FROM ya_recordados WHERE clave = ?')
    let n = 0
    for (const f of filas) if (loNombra(texto, f.titulo)) { borrar.run(f.clave); n++ }
    return n
  } catch { return 0 }
}

/** Lo ya recordado que sigue igual (lo que cambió de estado o se cerró sale de la lista y de la tabla). */
export function yaRecordados(db: Db): { tipo: string; titulo: string; veces: number; ultima: number }[] {
  let filas: { clave: string; tipo: string; titulo: string; estado: string | null; veces: number; ultima: number }[] = []
  try { filas = db.prepare('SELECT * FROM ya_recordados ORDER BY ultima DESC LIMIT 200').all() as any[] } catch { return [] }
  const borrar = db.prepare('DELETE FROM ya_recordados WHERE clave = ?')
  const quedan = []
  for (const f of filas) {
    const estado = estadoDe(db, f.tipo, f.clave.slice(f.tipo.length + 1))
    if (estado == null || estado !== f.estado) { borrar.run(f.clave); continue }
    quedan.push({ tipo: f.tipo, titulo: f.titulo, veces: f.veces, ultima: f.ultima })
  }
  return quedan
}

/** Para el prompt: lo que no se vuelve a nombrar. Si él pidió sus pendientes en este mensaje, no viaja. */
export function recordadosParaPrompt(db: Db, mensaje: string): string {
  if (PIDE_PENDIENTES.test(mensaje)) return ''
  const xs = yaRecordados(db).filter((x) => !loNombra(mensaje, x.titulo)).slice(0, 25)
  if (!xs.length) return ''
  return `Ya se lo recordaste y él no hizo nada con eso: no lo vuelvas a nombrar (ni al pie, ni como «lo que sigue colgado», ni de pasada) salvo que él lo traiga o cambie de estado. Nada de lista de pendientes al final de la respuesta:\n${xs.map((x) => `- ${x.titulo}`).join('\n')}`
}

/**
 * Después de cada respuesta: lo que nombró queda como «sugerido ahora» en esa charla (reemplaza lo anterior) y como ya
 * recordado (Fragua #427), salvo que él haya pedido sus pendientes en ese mensaje (`pidio`).
 */
export function anotarSugeridas(db: Db, cid: number, respuesta: string, ahora = Date.now(), o: { pidio?: string } = {}): number {
  let otros: { tipo: string; ref: string; titulo: string }[] = []
  try { otros = anotarMencionados(db, cid, respuesta, ahora) } catch { /* no frena */ }
  const ms = misionesNombradas(db, respuesta)
  if (!(o.pidio && PIDE_PENDIENTES.test(o.pidio))) {
    try {
      const pie = pieDePendientes(respuesta).map((t) => ({ tipo: 'pie', ref: normal(t).slice(0, 80), titulo: t }))
      anotarRecordados(db, [...ms.map((m) => ({ tipo: 'mision', ref: String(m.id), titulo: m.titulo })), ...otros, ...pie], ahora)
    } catch { /* no frena */ }
  }
  if (!ms.length) return 0
  db.prepare('DELETE FROM chat_sugeridas WHERE conversacion_id = ? AND en < ?').run(cid, ahora - VENTANA)
  db.prepare('UPDATE chat_sugeridas SET ultima = 0 WHERE conversacion_id = ?').run(cid)
  const ins = db.prepare('INSERT INTO chat_sugeridas (conversacion_id, mision_id, titulo, en, ultima) VALUES (?, ?, ?, ?, 1) ON CONFLICT (conversacion_id, mision_id) DO UPDATE SET en = excluded.en, ultima = 1')
  for (const m of ms) ins.run(cid, m.id, m.titulo, ahora)
  return ms.length
}

type Sugerida = { misionId: number; titulo: string; en: number; ultima: boolean }
function vigentes(db: Db, cid: number, ahora: number): Sugerida[] {
  return (db.prepare('SELECT mision_id, titulo, en, ultima FROM chat_sugeridas WHERE conversacion_id = ? AND en >= ? ORDER BY ultima DESC, en DESC').all(cid, ahora - VENTANA) as any[])
    .map((r) => ({ misionId: r.mision_id, titulo: r.titulo, en: r.en, ultima: !!r.ultima }))
    .filter((s) => { const m = leerMision(db, s.misionId); return !!m && (m.estado === 'activa' || m.estado === 'sugerida') })
}

/** Para el prompt: lo que le sugirió hace poco y sigue abierto. */
export function sugeridasParaPrompt(db: Db, cid: number | null | undefined, ahora = Date.now()): string {
  if (!cid) return ''
  const s = vigentes(db, cid, ahora)
  let otros: { tipo: string; ref: string; titulo: string }[] = []
  try { otros = db.prepare('SELECT tipo, ref, titulo FROM chat_mencionados WHERE conversacion_id = ? AND en >= ? ORDER BY en DESC LIMIT 12').all(cid, ahora - VENTANA) as any[] } catch { /* sin la tabla */ }
  if (!s.length && !otros.length) return ''
  const COMO: Record<string, string> = { correo: 'si dice que ya contestó o que no hace falta: marcar_correo_atendido', programado: 'si pide pausarlo: cambiar_programado activo=false; borrarlo: borrar_programado', propuesta: 'si dice «esa no» o que ya está: resolver_propuestas' }
  return [
    s.length ? `Lo que le sugeriste hace poco y sigue abierto (está para saber de qué habla si contesta, no para repetírselo; si dice que ya lo hizo, marcalo hecho con marcar_mision o actualizar_mision; si dice que no va o que no se lo sugieras más, descartalo; lo cerrado no se vuelve a proponer):\n${s.map((x) => `- [#${x.misionId}] ${x.titulo}`).join('\n')}` : '',
    otros.length ? `Lo demás que le nombraste hace poco (no lo repitas; lo que diga sobre esto, hacelo en el sistema):\n${otros.map((x) => `- ${x.tipo} ${x.ref}: «${x.titulo}» (${COMO[x.tipo] ?? ''})`).join('\n')}` : '',
  ].filter(Boolean).join('\n\n')
}

const HECHO = /^(ya (la|lo|las|los|esa|ese|eso|le|les) (hice|termine|resolvi|mande|complete|hicimos|cerre|conteste|respondi|escribi)|ya (hice|termine|mande|resolvi|complete|conteste|respondi)|ya (la|lo) tengo|ya (esta|quedo|fue)( hech[ao]| list[ao])?|hech[ao]s?|list[ao],? (ya )?(la|lo) hice|terminad[ao]|completad[ao]|done)\b/
const DESCARTAR = /(no (me )?(la|lo|las|los) (vuelvas a |sigas )?(sugerir|sugieras|recomiendes|propongas|menciones)|sacal[ao]s?|descartal[ao]s?|borral[ao]s?|no (la|lo) voy a hacer|ya no va|olvidal[ao])/

/** Los correos sin atender que le nombró hace poco en esta charla. */
function correosNombrados(db: Db, cid: number, ahora: number): { ref: string; titulo: string }[] {
  try {
    return db.prepare(`SELECT m.ref, m.titulo FROM chat_mencionados m JOIN correos c ON c.id = m.ref WHERE m.conversacion_id = ? AND m.tipo = 'correo' AND m.en >= ? AND c.atendido = 0 ORDER BY m.en DESC`).all(cid, ahora - VENTANA) as any[]
  } catch { return [] }
}

/**
 * «Ya les contesté» sobre un mail que le nombró hace poco (Fragua #316/#317): si es uno solo (o lo nombra), sale de lo
 * pendiente en el acto y no se le vuelve a proponer. Si hay varios y no se sabe cuál, null (lo resuelve el modelo).
 */
function cerrarCorreoNombrado(db: Db, cid: number, t: string, ahora: number): string | null {
  const cs = correosNombrados(db, cid, ahora)
  if (!cs.length) return null
  const palabras = new Set(t.split(' ').filter((w) => w.length >= 5))
  const nombra = cs.filter((c) => normal(c.titulo).split(' ').some((w) => w.length >= 5 && palabras.has(w)))
  const elegido = nombra.length === 1 ? nombra[0] : cs.length === 1 ? cs[0] : null
  if (!elegido) return null
  db.prepare('UPDATE correos SET atendido = 1 WHERE id = ?').run(elegido.ref)
  db.prepare("DELETE FROM chat_mencionados WHERE conversacion_id = ? AND tipo = 'correo' AND ref = ?").run(cid, elegido.ref)
  return `✅ Listo: «${elegido.titulo}» ya no queda como pendiente. No te lo vuelvo a proponer.`
}

/**
 * El carril rápido: «ya la hice» o «sacala» sobre algo que le sugirió hace poco. Si se sabe de qué misión habla (la
 * única sugerida en la última respuesta, o la que nombra), la cierra y devuelve qué decirle. Si no, null (va al modelo).
 */
export function resolverRapido(db: Db, cid: number, texto: string, ahora = Date.now()): string | null {
  const t = normal(texto)
  if (!t || t.length > 90 || texto.includes('?')) return null
  const hecho = HECHO.test(t)
  const descartar = !hecho && DESCARTAR.test(t)
  if (!hecho && !descartar) return null
  // «Ya les contesté» habla de un mail antes que de una misión.
  if (hecho && /(conteste|respondi|escribi)/.test(t)) { const r = cerrarCorreoNombrado(db, cid, t, ahora); if (r) return r }
  const s = vigentes(db, cid, ahora)
  if (!s.length) return hecho ? cerrarCorreoNombrado(db, cid, t, ahora) : null
  // La que nombra (alguna palabra de su título de 5+ letras), o la única de la última respuesta.
  const palabras = new Set(t.split(' ').filter((w) => w.length >= 5))
  const nombra = s.filter((x) => normal(x.titulo).split(' ').some((w) => w.length >= 5 && palabras.has(w)))
  const ultimas = s.filter((x) => x.ultima)
  const elegida = nombra.length === 1 ? nombra[0] : !nombra.length && ultimas.length === 1 ? ultimas[0] : null
  if (!elegida) return null
  const m = leerMision(db, elegida.misionId)!
  if (hecho) {
    if (m.nivel === 'secundaria') marcarSecundaria(db, m.id, 'hecha', null, ahora)
    else actualizarMision(db, m.id, { estado: 'hecha' }, { por: 'operador', ahora })
  } else actualizarMision(db, m.id, { estado: 'descartada' }, { por: 'operador', ahora })
  db.prepare('DELETE FROM chat_sugeridas WHERE conversacion_id = ? AND mision_id = ?').run(cid, m.id)
  return hecho ? `✅ Listo: «${m.titulo}» quedó hecha. No te la vuelvo a sugerir.` : `🗑 Saqué «${m.titulo}»: no te la vuelvo a proponer.`
}
