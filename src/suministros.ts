/**
 * Suministros (Fragua #382, que redefine #381): preparación, una despensa de largo plazo. El número que manda es la
 * autonomía en días —cuántos días sostiene a la gente de la casa con lo que hay, por calorías y por agua—, no la cantidad
 * de latas. Cada ítem va en un estrato (72 horas, la mochila de salida; 2 semanas; 3 meses; 1 año) y una categoría, con
 * su vencimiento (para rotar), su mínimo (lo que baja de ahí pasa a la lista de compras: no hay dos listas paralelas) y
 * su costo (para comprar por tramos). Se marca lo que depende de una sola cosa y lo que falta en cada estrato.
 * Modo sigilo: esto no sale en informes ni en nada que se mande a otros, y en pantalla se ve tapado hasta que él lo abre.
 */
import { ajuste, fechaLocal, fijarAjuste, type Db } from './db.ts'
import { anotarCompras } from './compras.ts'

export const ESTRATOS_SUMINISTRO = ['72h', '2_semanas', '3_meses', '1_anio'] as const
export type Estrato = (typeof ESTRATOS_SUMINISTRO)[number]
export const DIAS_ESTRATO: Record<Estrato, number> = { '72h': 3, '2_semanas': 14, '3_meses': 90, '1_anio': 365 }
export const NOMBRE_ESTRATO: Record<Estrato, string> = { '72h': '72 horas (mochila)', '2_semanas': '2 semanas', '3_meses': '3 meses', '1_anio': '1 año' }

export const CATEGORIAS_SUMINISTRO = ['agua', 'comida', 'energia', 'botiquin', 'higiene', 'herramientas', 'comunicacion', 'documentos', 'semillas'] as const
export type CategoriaSuministro = (typeof CATEGORIAS_SUMINISTRO)[number]
export const NOMBRE_CATEGORIA: Record<CategoriaSuministro, string> = {
  agua: 'Agua y potabilización', comida: 'Comida no perecedera', energia: 'Energía', botiquin: 'Botiquín y medicación', higiene: 'Higiene y saneamiento',
  herramientas: 'Herramientas y reparación', comunicacion: 'Comunicación', documentos: 'Documentos y efectivo', semillas: 'Semillas y huerto',
}
/** Lo que cada estrato necesita tener (las categorías que, si faltan, son un hueco). */
const NECESITA: Record<Estrato, CategoriaSuministro[]> = {
  '72h': ['agua', 'comida', 'energia', 'botiquin', 'higiene', 'comunicacion', 'documentos'],
  '2_semanas': ['agua', 'comida', 'energia', 'botiquin', 'higiene', 'herramientas', 'comunicacion', 'documentos'],
  '3_meses': ['agua', 'comida', 'energia', 'botiquin', 'higiene', 'herramientas', 'comunicacion', 'documentos'],
  '1_anio': ['agua', 'comida', 'energia', 'botiquin', 'higiene', 'herramientas', 'comunicacion', 'documentos', 'semillas'],
}
/** Las que no pueden depender de una sola cosa. */
const CRITICAS: CategoriaSuministro[] = ['agua', 'energia', 'comunicacion']
/** Por persona y por día. */
export const KCAL_DIA = 2000
export const LITROS_DIA = 4
/** Cuántos días antes de vencer se avisa que toca consumirlo y reponerlo. */
export const AVISO_ROTACION_DIAS = 30

const ESQUEMA = `CREATE TABLE IF NOT EXISTS suministros (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  nombre TEXT NOT NULL,
  categoria TEXT NOT NULL,
  estrato TEXT NOT NULL,
  cantidad REAL NOT NULL DEFAULT 0,
  unidad TEXT,
  minimo REAL,
  kcal REAL,          -- por unidad
  litros REAL,        -- de agua por unidad
  vence TEXT,         -- YYYY-MM-DD
  costo REAL,         -- por unidad
  notas TEXT,
  creado_en INTEGER NOT NULL,
  editado_en INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS suministros_estrato ON suministros(estrato, categoria);`
// Fragua #381: cada vez que sube la cantidad queda una entrada con el costo de ese momento: de ahí salen el gasto por mes
// (por categoría) y lo que subió de precio entre una compra y la siguiente.
const ENTRADAS = `CREATE TABLE IF NOT EXISTS suministros_entradas (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  suministro_id INTEGER NOT NULL,
  cantidad REAL NOT NULL,
  costo REAL,
  en INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS suministros_entradas_en ON suministros_entradas(en);
CREATE INDEX IF NOT EXISTS suministros_entradas_item ON suministros_entradas(suministro_id, id);`
const listos = new WeakSet<Db>()
function asegurar(db: Db) { if (!listos.has(db)) { db.exec(ESQUEMA); db.exec(ENTRADAS); listos.add(db) } }

export type Suministro = {
  id: number; nombre: string; categoria: CategoriaSuministro; estrato: Estrato; cantidad: number; unidad: string | null; minimo: number | null
  kcal: number | null; litros: number | null; vence: string | null; costo: number | null; notas: string | null
}
const deFila = (r: any): Suministro => ({ id: r.id, nombre: r.nombre, categoria: r.categoria, estrato: r.estrato, cantidad: r.cantidad, unidad: r.unidad, minimo: r.minimo, kcal: r.kcal, litros: r.litros, vence: r.vence, costo: r.costo, notas: r.notas })
const norm = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9ñ ]+/g, ' ').replace(/\s+/g, ' ').trim()
const num = (v: unknown) => (v == null || v === '' || !Number.isFinite(Number(v)) ? null : Number(v))
const fecha = (v: unknown) => (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : null)

export function listarSuministros(db: Db, f: { estrato?: string | null; categoria?: string | null } = {}): Suministro[] {
  asegurar(db)
  const w: string[] = []; const a: string[] = []
  if (f.estrato) w.push('estrato = ?'), a.push(f.estrato)
  if (f.categoria) w.push('categoria = ?'), a.push(f.categoria)
  return (db.prepare(`SELECT * FROM suministros ${w.length ? `WHERE ${w.join(' AND ')}` : ''} ORDER BY estrato, categoria, nombre`).all(...a) as any[]).map(deFila)
}

export type CambioSuministro = Partial<{ nombre: string; categoria: string; estrato: string; cantidad: number | string; unidad: string | null; minimo: number | string | null; kcal: number | string | null; litros: number | string | null; vence: string | null; costo: number | string | null; notas: string | null }>

/** Por nombre (sin tildes ni mayúsculas) o por id. */
export function buscarSuministro(db: Db, x: number | string): Suministro | null {
  asegurar(db)
  if (typeof x === 'number' || /^\d+$/.test(String(x))) { const r = db.prepare('SELECT * FROM suministros WHERE id = ?').get(Number(x)); return r ? deFila(r) : null }
  const q = norm(String(x))
  const todos = listarSuministros(db)
  return todos.find((s) => norm(s.nombre) === q) ?? todos.find((s) => norm(s.nombre).includes(q) || q.includes(norm(s.nombre))) ?? null
}

/** Alta o cambio. Si ya hay uno con ese nombre, se actualiza (no se duplica). Lo que baja del mínimo va a compras. */
export function guardarSuministro(db: Db, c: CambioSuministro & { id?: number | null }, ahora = Date.now()): { suministro: Suministro; nuevo: boolean; aCompras: boolean } {
  asegurar(db)
  const ya = c.id ? buscarSuministro(db, c.id) : c.nombre ? buscarSuministro(db, c.nombre) : null
  if (c.categoria !== undefined && !(CATEGORIAS_SUMINISTRO as readonly string[]).includes(c.categoria)) throw new Error(`Categoría desconocida: ${c.categoria} (${CATEGORIAS_SUMINISTRO.join(', ')})`)
  if (c.estrato !== undefined && !(ESTRATOS_SUMINISTRO as readonly string[]).includes(c.estrato)) throw new Error(`Estrato desconocido: ${c.estrato} (${ESTRATOS_SUMINISTRO.join(', ')})`)
  let id: number
  if (ya) {
    const sets: [string, unknown][] = []
    if (c.nombre !== undefined && c.nombre.trim()) sets.push(['nombre', c.nombre.trim().slice(0, 120)])
    if (c.categoria !== undefined) sets.push(['categoria', c.categoria])
    if (c.estrato !== undefined) sets.push(['estrato', c.estrato])
    if (c.cantidad !== undefined) sets.push(['cantidad', Math.max(0, num(c.cantidad) ?? 0)])
    for (const k of ['minimo', 'kcal', 'litros', 'costo'] as const) if (c[k] !== undefined) sets.push([k, num(c[k])])
    if (c.unidad !== undefined) sets.push(['unidad', c.unidad?.trim() || null])
    if (c.vence !== undefined) sets.push(['vence', fecha(c.vence)])
    if (c.notas !== undefined) sets.push(['notas', c.notas?.trim() || null])
    if (sets.length) db.prepare(`UPDATE suministros SET ${sets.map(([k]) => `${k} = ?`).join(', ')}, editado_en = ? WHERE id = ?`).run(...(sets.map(([, v]) => v) as any[]), ahora, ya.id)
    id = ya.id
  } else {
    const nombre = String(c.nombre ?? '').trim().slice(0, 120)
    if (!nombre) throw new Error('El suministro necesita un nombre')
    const r = db.prepare(`INSERT INTO suministros (nombre, categoria, estrato, cantidad, unidad, minimo, kcal, litros, vence, costo, notas, creado_en, editado_en) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(nombre, c.categoria ?? 'comida', c.estrato ?? '2_semanas', Math.max(0, num(c.cantidad) ?? 0), c.unidad?.trim() || null, num(c.minimo), num(c.kcal), num(c.litros), fecha(c.vence), num(c.costo), c.notas?.trim() || null, ahora, ahora)
    id = Number(r.lastInsertRowid)
  }
  const s = buscarSuministro(db, id)!
  const entro = s.cantidad - (ya?.cantidad ?? 0)
  if (entro > 0) db.prepare('INSERT INTO suministros_entradas (suministro_id, cantidad, costo, en) VALUES (?, ?, ?, ?)').run(s.id, entro, s.costo, ahora)
  return { suministro: s, nuevo: !ya, aCompras: reponer(db, s, ahora) }
}

/** Suma o resta («se acabó el café», «compré 6 bidones»). */
export function ajustarCantidad(db: Db, x: number | string, delta: number, ahora = Date.now()) {
  const s = buscarSuministro(db, x)
  if (!s) throw new Error(`No encuentro «${x}» en Suministros`)
  return guardarSuministro(db, { id: s.id, cantidad: Math.max(0, s.cantidad + delta) }, ahora)
}

export function borrarSuministro(db: Db, id: number) { asegurar(db); db.prepare('DELETE FROM suministros WHERE id = ?').run(id); db.prepare('DELETE FROM suministros_entradas WHERE suministro_id = ?').run(id) }

export type Gasto = {
  meses: { mes: string; total: number; categorias: { categoria: string; nombre: string; total: number }[] }[]
  subas: { id: number; nombre: string; antes: number; ahora: number; pct: number; en: string }[]
}
const mesDe = (ms: number) => fechaLocal(ms).slice(0, 7)
const r2 = (n: number) => Math.round(n * 100) / 100

/** Lo que se fue en suministros los últimos meses (por categoría) y lo que subió de precio de una compra a la siguiente. */
export function gastoSuministros(db: Db, ahora = Date.now(), meses = 6): Gasto {
  asegurar(db)
  const d = new Date(ahora)
  const desde = new Date(d.getFullYear(), d.getMonth() - (meses - 1), 1).getTime()
  const filas = db.prepare(`SELECT e.cantidad, e.costo, e.en, s.categoria FROM suministros_entradas e JOIN suministros s ON s.id = e.suministro_id WHERE e.en >= ? AND e.costo IS NOT NULL`).all(desde) as { cantidad: number; costo: number; en: number; categoria: CategoriaSuministro }[]
  const porMes = new Map<string, Map<string, number>>()
  for (const f of filas) {
    const m = porMes.get(mesDe(f.en)) ?? new Map<string, number>()
    m.set(f.categoria, (m.get(f.categoria) ?? 0) + f.cantidad * f.costo)
    porMes.set(mesDe(f.en), m)
  }
  const lista = [...porMes.entries()].sort(([a], [b]) => b.localeCompare(a)).map(([mes, m]) => ({
    mes, total: r2([...m.values()].reduce((t, x) => t + x, 0)),
    categorias: [...m.entries()].sort(([, a], [, b]) => b - a).map(([c, t]) => ({ categoria: c, nombre: NOMBRE_CATEGORIA[c as CategoriaSuministro] ?? c, total: r2(t) })),
  }))
  // Las dos últimas compras con precio de cada ítem: si la última salió más cara, sube.
  const ultimas = db.prepare(`SELECT e.suministro_id AS id, s.nombre, e.costo, e.en FROM suministros_entradas e JOIN suministros s ON s.id = e.suministro_id WHERE e.costo IS NOT NULL ORDER BY e.suministro_id, e.id DESC`).all() as { id: number; nombre: string; costo: number; en: number }[]
  const subas: Gasto['subas'] = []
  for (let i = 0; i < ultimas.length; i++) {
    const a = ultimas[i], b = ultimas[i + 1]
    if (i > 0 && ultimas[i - 1].id === a.id) continue // solo la última de cada ítem
    if (b && b.id === a.id && b.costo > 0 && a.costo > b.costo) subas.push({ id: a.id, nombre: a.nombre, antes: b.costo, ahora: a.costo, pct: Math.round((a.costo / b.costo - 1) * 100), en: fechaLocal(a.en) })
  }
  return { meses: lista, subas: subas.sort((x, y) => y.pct - x.pct) }
}

/** Lo que bajó del mínimo va a la lista de compras (una sola lista: Suministros la alimenta; si ya estaba, no se duplica). */
function reponer(db: Db, s: Suministro, ahora: number): boolean {
  if (s.minimo == null || s.cantidad >= s.minimo) return false
  const falta = Math.ceil(s.minimo - s.cantidad)
  try { return anotarCompras(db, [{ item: s.nombre, cantidad: `${falta}${s.unidad ? ` ${s.unidad}` : ''}`, nota: 'Suministros: bajó del mínimo' }], { origen: 'suministros', ahora }).nuevos.length > 0 } catch { return false }
}

const personas = (db: Db) => Math.max(1, Math.round(Number(ajuste(db, 'suministros_personas')) || 1))
export function fijarPersonas(db: Db, n: number) { fijarAjuste(db, 'suministros_personas', String(Math.max(1, Math.min(50, Math.round(n))))) }

export type Panorama = {
  personas: number; autonomia: { dias: number; porComida: number; porAgua: number; limita: 'comida' | 'agua' }
  estratos: { estrato: Estrato; nombre: string; dias: number; cobertura: number; items: number; costo: number; huecos: string[] }[]
  rotar: { id: number; nombre: string; vence: string; vencido: boolean }[]
  sinRedundancia: { categoria: string; depende: string }[]
  bajoMinimo: { id: number; nombre: string; cantidad: number; minimo: number }[]
}

/** Los días que sostiene un conjunto de ítems (lo vencido no cuenta). */
function dias(xs: Suministro[], gente: number, hoy: string) {
  const vale = xs.filter((s) => !s.vence || s.vence >= hoy)
  const kcal = vale.reduce((t, s) => t + s.cantidad * (s.kcal ?? 0), 0)
  const litros = vale.reduce((t, s) => t + s.cantidad * (s.litros ?? 0), 0)
  const porComida = kcal / (gente * KCAL_DIA)
  const porAgua = litros / (gente * LITROS_DIA)
  return { dias: Math.min(porComida, porAgua), porComida, porAgua }
}
const r1 = (n: number) => Math.round(n * 10) / 10

/** El panorama: autonomía, cobertura de cada estrato, qué rotar, qué depende de una sola cosa y qué bajó del mínimo. */
export function panoramaSuministros(db: Db, ahora = Date.now()): Panorama {
  const todos = listarSuministros(db)
  const gente = personas(db)
  const hoy = fechaLocal(ahora)
  const aviso = fechaLocal(ahora + AVISO_ROTACION_DIAS * 86_400_000)
  const d = dias(todos, gente, hoy)
  const estratos = ESTRATOS_SUMINISTRO.map((e, i) => {
    // Cada estrato cuenta con lo suyo y lo de los más cortos (la mochila también está en la casa).
    const xs = todos.filter((s) => ESTRATOS_SUMINISTRO.indexOf(s.estrato) <= i)
    const propios = todos.filter((s) => s.estrato === e)
    const hay = new Set(xs.filter((s) => s.cantidad > 0).map((s) => s.categoria))
    return {
      estrato: e, nombre: NOMBRE_ESTRATO[e], dias: DIAS_ESTRATO[e], cobertura: Math.min(1, r1(dias(xs, gente, hoy).dias) / DIAS_ESTRATO[e]),
      items: propios.length, costo: Math.round(propios.reduce((t, s) => t + s.cantidad * (s.costo ?? 0), 0) * 100) / 100,
      huecos: NECESITA[e].filter((c) => !hay.has(c)).map((c) => NOMBRE_CATEGORIA[c]),
    }
  })
  const sinRedundancia = CRITICAS.flatMap((c) => {
    const xs = todos.filter((s) => s.categoria === c && s.cantidad > 0)
    return xs.length === 1 ? [{ categoria: NOMBRE_CATEGORIA[c], depende: xs[0].nombre }] : []
  })
  return {
    personas: gente,
    autonomia: { dias: r1(d.dias), porComida: r1(d.porComida), porAgua: r1(d.porAgua), limita: d.porAgua < d.porComida ? 'agua' : 'comida' },
    estratos,
    rotar: todos.filter((s) => s.vence && s.vence <= aviso && s.cantidad > 0).sort((a, b) => a.vence!.localeCompare(b.vence!)).map((s) => ({ id: s.id, nombre: s.nombre, vence: s.vence!, vencido: s.vence! < hoy })),
    sinRedundancia,
    bajoMinimo: todos.filter((s) => s.minimo != null && s.cantidad < s.minimo).map((s) => ({ id: s.id, nombre: s.nombre, cantidad: s.cantidad, minimo: s.minimo! })),
  }
}
