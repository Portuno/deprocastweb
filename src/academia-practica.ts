/**
 * La práctica de la Academia desde el teléfono (Mobile: la Academia). La misma de la página /academia/: 12 preguntas de
 * opción múltiple por dominio y nivel, se aprueba con 8. Lee y escribe lo mismo que la página, así lo que hace en un
 * lado aparece en el otro:
 * - las preguntas: las del corpus Gnosis de ese nivel (con los distractores mejorados de curaduria/dist-*) más las
 *   generadas (curaduria/nuevas y curaduria/banco-<dominio>);
 * - el resultado: en el perfil (data/users/yo/perfil): practicas, examenes, resp (cada pregunta), dias y pxUlt; dar un
 *   nivel por aprobado sube dominios[d].verificado. Al guardar, el perfil avisa al resto de Deprocast (escribirDoc).
 * Si un nivel tiene menos de 4 preguntas, se generan en la nube (como hace la página) y el teléfono vuelve a pedir.
 */
import { fechaLocal, type Db } from './db.ts'
import { enLaNube } from './reproceso.ts'
import { APRUEBA, corpusGnosis, escribirDoc, hash32, leerColeccion, leerDoc, RUTA_PERFIL, type DominioG } from './edificios/academia.ts'

export const PX_N = 12
export const MIN_PX = 4
export type ItemPx = { id: string; q: string; ops: string[]; c: number; ex: string }
type Resp = { n: number; ok: number; ult?: number; f?: string; rearmado?: number }
export type PerfilAcademia = {
  formato?: string; version?: string; corpus?: string
  dominios?: Record<string, { verificado?: number; declarado?: number; interes?: number; [k: string]: unknown }>
  practicas?: { f: string; d: string; n: number; ok: number; tot: number }[]
  examenes?: Record<string, { fecha: string; ok: number; tot: number; modo?: string }>
  resp?: Record<string, Resp>
  dias?: Record<string, { rep?: number; [k: string]: unknown }>
  pxUlt?: { dom: string; n: number }
  [k: string]: unknown
}

const PERFIL_VACIO = (): PerfilAcademia => ({ formato: 'gnosis-perfil', version: '0.3.0', corpus: '', dominios: {} })
export const leerPerfil = (db: Db): PerfilAcademia => ({ ...PERFIL_VACIO(), ...(leerDoc<PerfilAcademia>(db, RUTA_PERFIL) ?? {}) })
const nombreCorto = (n: string) => n.split(/[:,]/)[0].trim()
/** Lo mínimo para aprobar una tanda de tot preguntas (8 de 12; con menos, dos tercios). */
export const minimoPara = (tot: number) => Math.min(APRUEBA, Math.ceil((tot * 2) / 3))

function corpus() {
  const x = corpusGnosis()
  if (!x) throw new Error('La Academia todavía no tiene su corpus: subilo desde la Academia en la web')
  return x.c
}
const dominio = (id: string): DominioG => {
  const d = corpus().dominios.find((x) => x.id === id)
  if (!d) throw new Error(`No hay un dominio «${id}» en la Academia`)
  return d
}

// ─── el banco: lo mismo que bancoNivel() en la página ───

type PregCorpus = { id: string; nivel: number; enunciado: string; opciones: string[]; correcta: number; explicacion?: string; id_pagina?: string }
type Gen = { id?: string; dominio?: string; nivel?: number; tipo?: string; q?: string; op?: unknown[]; c?: number; v?: boolean; ex?: string }
/** El id de una generada sin id: el mismo hash de la página («gen-» + FNV-1a en base 36). */
const idGen = (q: string) => 'gen-' + hash32(q).toString(36)

function curaduria(db: Db) {
  const dist: Record<string, { op: string[]; c: number }> = {}
  const generadas: Gen[] = []
  for (const d of leerColeccion(db, 'curaduria')) {
    const x = d.datos as { dist?: typeof dist; preguntas?: Gen[] } | null
    if (d.id.startsWith('dist-') && x?.dist) Object.assign(dist, x.dist)
    if ((d.id === 'nuevas' || d.id.startsWith('banco-')) && Array.isArray(x?.preguntas)) generadas.push(...x.preguntas)
  }
  return { dist, generadas }
}

export function banco(db: Db, dom: string, n: number): ItemPx[] {
  const c = corpus()
  const d = dominio(dom)
  const { dist, generadas } = curaduria(db)
  const enCorpus = new Set(c.dominios.flatMap((x) => ((x.profundidad?.preguntas ?? []) as PregCorpus[]).map((q) => q.id_pagina).filter(Boolean)))
  const a = ((d.profundidad?.preguntas ?? []) as PregCorpus[]).filter((q) => q.nivel === n && Array.isArray(q.opciones)).map((q) => {
    const x = dist[q.id]
    return { id: q.id, q: q.enunciado, ops: (x?.op ?? q.opciones).map(String), c: x ? x.c : q.correcta, ex: q.explicacion ?? '' }
  })
  const vistos = new Set(a.map((x) => x.id))
  const b: ItemPx[] = []
  for (const g of generadas) {
    if (!g || typeof g.q !== 'string' || !g.q.trim()) continue
    if ((g.dominio ?? dom) !== dom || Number(g.nivel) !== n) continue
    if (g.tipo === 'vf' || typeof g.v === 'boolean' || !Array.isArray(g.op) || g.op.length < 3 || !(Number(g.c) >= 0 && Number(g.c) < g.op.length)) continue
    const id = g.id || idGen(g.q.trim())
    if (vistos.has(id) || enCorpus.has(id)) continue
    vistos.add(id)
    b.push({ id, q: g.q.trim(), ops: g.op.map(String), c: Number(g.c), ex: String(g.ex ?? '') })
  }
  return [...a, ...b].filter((x) => x.ops.length >= 2 && x.c >= 0 && x.c < x.ops.length)
}

/** Las 12 de una tanda: primero las que nunca contestó, después las que erró la última vez, al final las que sabe. */
export function elegir(db: Db, dom: string, n: number, perfil = leerPerfil(db), azar = Math.random): ItemPx[] {
  const orden = (id: string) => { const r = perfil.resp?.[id]; return r ? (r.ult ? 2 : 1) * 1e9 + (Number(String(r.f ?? '').replace(/-/g, '')) || 0) : 0 }
  return banco(db, dom, n).map((x) => ({ x, o: orden(x.id) + azar() })).sort((p, q) => p.o - q.o).slice(0, PX_N).map((y) => y.x)
    .map((x) => ({ x, o: azar() })).sort((p, q) => p.o - q.o).map((y) => y.x)
}

// ─── lo que ve el teléfono ───

const ver = (p: PerfilAcademia, d: string) => p.dominios?.[d]?.verificado ?? 0
const nivelQueToca = (p: PerfilAcademia, d: string) => Math.min(6, ver(p, d) + 1)

/** El tema que toca si no eligió: el último que practicó (o el siguiente nivel, si ya lo aprobó); si no, el que le interesa. */
export function temaInicial(p: PerfilAcademia): { dom: string; n: number } {
  const c = corpus()
  const u = p.pxUlt
  if (u && c.dominios.some((d) => d.id === u.dom)) return { dom: u.dom, n: ver(p, u.dom) >= u.n ? nivelQueToca(p, u.dom) : u.n }
  const d = c.dominios.find((x) => p.dominios?.[x.id]?.interes) ?? c.dominios[0]
  return { dom: d.id, n: nivelQueToca(p, d.id) }
}

export function temas(db: Db, p = leerPerfil(db)) {
  const c = corpus()
  return c.casas.map((k) => ({ id: k.id, nombre: k.nombre, dominios: k.dominios.map((id) => c.dominios.find((d) => d.id === id)).filter(Boolean).map((d) => ({ id: d!.id, nombre: nombreCorto(d!.nombre), verificado: ver(p, d!.id) })) }))
}

function datosTema(p: PerfilAcademia, dom: string, n: number) {
  const c = corpus()
  const d = dominio(dom)
  const casa = c.casas.find((k) => k.dominios.includes(dom))
  const res = (p.practicas ?? []).filter((x) => x.d === dom && x.n === n)
  return { dom, n, nombre: nombreCorto(d.nombre), casa: casa?.nombre ?? null, nivel: c.escala?.[n - 1]?.nombre ?? null, verificado: ver(p, dom), mejor: res.length ? Math.max(...res.map((x) => x.ok)) : null }
}

/** Una tanda para el teléfono. Si al nivel le faltan preguntas, se generan de fondo y vuelve «preparando». */
export function tanda(db: Db, o: { dom?: string | null; n?: number | null; azar?: boolean } = {}) {
  const p = leerPerfil(db)
  let { dom, n } = temaInicial(p)
  if (o.azar) {
    const ids = corpus().dominios.map((d) => d.id).filter((id) => id !== dom && ver(p, id) < 6)
    if (ids.length) { dom = ids[Math.floor(Math.random() * ids.length)]; n = nivelQueToca(p, dom) }
  } else if (o.dom) { dom = o.dom; n = o.n && o.n >= 1 && o.n <= 6 ? Math.round(o.n) : nivelQueToca(p, dom) }
  else if (o.n && o.n >= 1 && o.n <= 6) n = Math.round(o.n)
  const preguntas = elegir(db, dom, n, p)
  const tema = datosTema(p, dom, n)
  if (preguntas.length < PX_N) prepararDeFondo(db, dom, n)
  if (preguntas.length < MIN_PX) return { tema, preguntas: [], preparando: hayModelo(), aprueba: minimoPara(PX_N) }
  return { tema, preguntas, preparando: false, aprueba: minimoPara(preguntas.length) }
}

// ─── el resultado ───

/** Anota una tanda hecha en el teléfono (cada respuesta, la práctica y el examen) y, si lo pide y pasó, aprueba el nivel. */
export function anotarTanda(db: Db, x: { dom: string; n: number; respuestas?: { id: string; ok: boolean }[]; aprobar?: boolean }, ahora = Date.now()) {
  const dom = String(x.dom ?? '')
  const n = Math.round(Number(x.n))
  dominio(dom)
  if (!(n >= 1 && n <= 6)) throw new Error('Nivel inválido')
  const p = leerPerfil(db)
  const f = fechaLocal(ahora)
  const k = `${dom}.${n}`
  const rs = (Array.isArray(x.respuestas) ? x.respuestas : []).filter((r) => r && typeof r.id === 'string').slice(0, 50)
  let ok = 0
  if (rs.length) {
    p.resp ??= {}
    for (const r of rs) {
      const e = (p.resp[r.id] ??= { n: 0, ok: 0 })
      e.n++; if (r.ok) e.ok++; e.ult = r.ok ? 1 : 0; e.f = f
    }
    ok = rs.filter((r) => r.ok).length
    p.dias ??= {}
    const dd = (p.dias[f] ??= {})
    dd.rep = (dd.rep ?? 0) + rs.length
    p.practicas = [...(p.practicas ?? []), { f, d: dom, n, ok, tot: rs.length }].slice(-500)
    p.examenes = { ...(p.examenes ?? {}), [k]: { fecha: f, ok, tot: rs.length, modo: 'practica' } }
    p.pxUlt = { dom, n }
  }
  const tot = rs.length || p.examenes?.[k]?.tot || PX_N
  const hecho = rs.length ? ok : p.examenes?.[k]?.ok ?? 0
  const paso = hecho >= minimoPara(tot)
  if (x.aprobar) {
    if (!paso) throw new Error(`Para dar el nivel ${n} por aprobado hacen falta ${minimoPara(tot)} de ${tot}`)
    p.dominios ??= {}
    p.dominios[dom] = { ...(p.dominios[dom] ?? {}), verificado: Math.max(ver(p, dom), n) }
  }
  escribirDoc(db, RUTA_PERFIL, p, ahora)
  return { ok: hecho, tot, paso, minimo: minimoPara(tot), tema: datosTema(p, dom, n) }
}

// ─── generar lo que falta (en la nube, como la página) ───

const hayModelo = () => enLaNube()
const enCurso = new Set<string>()
let generador = async (db: Db, pedido: string): Promise<string> => {
  const { llamarModelo } = await import('./modelo.ts')
  const r = await llamarModelo({ db, clase: 'mastropiero', agenteId: 'academia' }, { mensajes: [{ role: 'user', content: pedido }], herramientas: [], json: true, temperatura: 0.5, maxTokens: 8000 })
  return r.texto ?? ''
}
export function _probarGenerador(f: typeof generador) { generador = f }

function contextoNivel(dom: string, n: number) {
  const c = corpus() as ReturnType<typeof corpus> & { escala: { nivel: number; nombre: string; significa?: string }[]; fuentes?: { id: string; nombre: string }[] }
  const d = dominio(dom) as DominioG & { profundidad?: { registros?: { concepto: string; niveles: string[] }[] } }
  const L = d.niveles[n - 1]
  const F = new Map((c.fuentes ?? []).map((f) => [f.id, f.nombre]))
  const qs = (d.profundidad?.quantomos ?? []).filter((q) => q.nivel === n).map((q) => `- [${q.id}] ${q.texto} (fuente: ${q.fuentes.map((f) => F.get(f) ?? f).join('; ')})`).join('\n')
  const regs = (d.profundidad?.registros ?? []).map((r) => `- ${r.concepto}: ${r.niveles[n - 1]}`).join('\n')
  const e = c.escala?.[n - 1]
  return `Dominio: ${d.nombre}. Qué es: ${d.panorama?.que ?? ''}\nNivel ${n} de 6 (${e?.nombre ?? ''}${e?.significa ? `: ${e.significa}` : ''}).\nExamen de salida: ${L?.examen ?? ''}\nTemas en orden: ${(L?.temas ?? []).map((t) => t.texto).join('; ')}.\nAfirmaciones con fuente de este nivel:\n${qs || '(no hay todavía)'}\nConceptos explicados para este nivel:\n${regs || '(no hay)'}`
}

/** Genera las que faltan para llegar a 12 y las guarda donde las guarda la página (curaduria/banco-<dominio>). */
export async function generarNivel(db: Db, dom: string, n: number, ahora = Date.now()): Promise<number> {
  const ya = banco(db, dom, n)
  const falta = PX_N - ya.length
  if (falta <= 0) return 0
  const pedido = `Sos un examinador exigente de una academia en español. Escribí ${falta} preguntas nuevas de opción múltiple para el nivel indicado, repartidas entre sus temas.
Reglas:
- 4 opciones; los tres distractores son plausibles para quien estudió a medias (errores típicos, un concepto vecino, una cifra, fecha o nombre cercano), con la misma forma gramatical y un largo parecido a la correcta (70 % a 130 %). Nada de «todas las anteriores», «ninguna», «siempre», «nunca».
- La correcta no puede adivinarse por ser la más larga, la más precisa o la única con sentido.
- Preferí preguntas que pidan entender o aplicar (un caso, un porqué, qué pasaría si), no repetir una frase literal.
- Ajustá la dificultad al nivel: ni más fácil ni más técnico.
- Basate en las afirmaciones con fuente; si no hay, en los temas y el examen de salida, con conocimiento establecido.
- No repitas ni parafrasees estas preguntas que ya existen: ${JSON.stringify(ya.map((x) => x.q).slice(0, 30))}
- En «ex» explicá en una o dos frases por qué es la correcta y, si sale de una afirmación, nombrá su fuente entre paréntesis.
Devolvé solo JSON: {"preguntas": [{"q": enunciado, "op": [4 opciones], "c": índice correcto 0-3, "ex": explicación, "tema": id del tema como "${dom}.${n}.2"}]}

${contextoNivel(dom, n)}`
  const t = (await generador(db, pedido)).trim()
  let data: any
  try { data = JSON.parse(t) } catch { const m = t.match(/[[{][\s\S]*[\]}]/); data = m ? JSON.parse(m[0]) : null }
  const vistos = new Set(ya.map((x) => x.q.toLowerCase()))
  const f = fechaLocal(ahora)
  const nuevas = (Array.isArray(data) ? data : data?.preguntas ?? []).filter((x: any) => x && typeof x.q === 'string' && x.q.trim() && Array.isArray(x.op) && x.op.length === 4 && Number(x.c) >= 0 && Number(x.c) < 4 && !vistos.has(x.q.trim().toLowerCase()))
    .slice(0, falta + 2).map((x: any) => {
      // Mezcladas una vez (la correcta no siempre primera), como las deja la página.
      const orden = [0, 1, 2, 3].sort(() => Math.random() - 0.5)
      const q = x.q.trim()
      return { id: idGen(q), dominio: dom, nivel: n, tema: /^[a-z0-9-]+\.[1-6]\.\d+$/.test(String(x.tema ?? '')) ? x.tema : `${dom}.${n}.1`, q, ex: String(x.ex ?? ''), autor: 'claude', fecha: f, tipo: 'mc', op: orden.map((i) => String(x.op[i])), c: orden.indexOf(Number(x.c)), mezclada: true, bk: 1 }
    })
  if (!nuevas.length) throw new Error('El modelo no devolvió preguntas')
  const ruta = `curaduria/banco-${dom}`
  const antes = (leerDoc<{ preguntas?: Gen[] }>(db, ruta)?.preguntas ?? []).filter((g) => !nuevas.some((x: { id: string }) => x.id === g.id))
  escribirDoc(db, ruta, { preguntas: [...antes, ...nuevas] }, ahora)
  return nuevas.length
}

function prepararDeFondo(db: Db, dom: string, n: number) {
  const k = `${dom}.${n}`
  if (!hayModelo() || enCurso.has(k)) return
  enCurso.add(k)
  void generarNivel(db, dom, n).catch((e) => console.error(`  academia: no pude preparar ${k}:`, e instanceof Error ? e.message : e)).finally(() => enCurso.delete(k))
}
