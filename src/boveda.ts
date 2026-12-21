/**
 * La bóveda del Logos Laboral (Fragua #383): los nombres de personas y los montos (salarios, indemnizaciones) de lo que
 * entra a sus fuentes no quedan en claro en la base. Antes de guardar la pieza se cambian por una marca —«⟦persona 3⟧»,
 * «⟦salario 7⟧»— y el original va cifrado (AES-256-GCM) con una clave propia del agente, derivada de la del servidor,
 * que vive fuera de la base (MASTRO_CLAVE_TOKENS o el archivo junto a ella). Una copia de la base sola no los muestra.
 * - El resto del texto sigue en claro: se busca, se vectoriza y se cita como siempre. El mismo nombre da siempre la misma
 *   marca, así que dos piezas que hablan de la misma persona siguen juntas.
 * - El modelo trabaja con las marcas (no le llegan los nombres); se descifra al leer: la respuesta del Logos, la pieza en
 *   pantalla o en el chat. Cada descifrado queda registrado: quién, para qué, cuántos datos y cuándo.
 * - Lo ya cargado se protege con protegerExistentes (al arrancar y al cambiar las fuentes del Logos): se reescribe la
 *   pieza con secure_delete, y sus vectores y pasajes se rehacen desde el texto con marcas.
 * Qué detecta como nombre: lo que sigue a un tratamiento (D., Dña., Don, Sr., Sra.…), lo que sigue a una etiqueta de
 * persona (Nombre:, Trabajador:, Empleada:, Demandante:…), las personas del grafo vinculadas a la pieza y los nombres
 * que ya están en la bóveda. Montos: toda cifra con moneda (€, euros, EUR, $). Su propio nombre (el jugador) no se cifra.
 */
import { json, type Db } from './db.ts'
import { abrirTexto, huellaSecreta, sellarTexto } from './secretos.ts'

/** Los rubros de Los Logos cuyas fuentes se protegen. */
export const RUBROS_PROTEGIDOS = ['Laboral']
export type TipoDato = 'persona' | 'salario'
const MARCA = /⟦(persona|salario) (\d+)⟧/g

function asegurar(db: Db) {
  db.exec(`CREATE TABLE IF NOT EXISTS boveda (
    id INTEGER PRIMARY KEY AUTOINCREMENT, agente_id TEXT NOT NULL, tipo TEXT NOT NULL, huella TEXT NOT NULL, sellado TEXT NOT NULL, en INTEGER NOT NULL,
    UNIQUE (agente_id, huella));
  CREATE TABLE IF NOT EXISTS boveda_accesos (id INTEGER PRIMARY KEY AUTOINCREMENT, agente_id TEXT NOT NULL, quien TEXT NOT NULL, para TEXT, datos INTEGER NOT NULL, en INTEGER NOT NULL);`)
}

// ─── qué se protege ─────────────────────────────────────────────────────

type Protegidas = { fuentes: Map<string, string>; dominios: Map<string, string> }
const cache = new WeakMap<Db, { en: number; p: Protegidas }>()
export function olvidarProtegidas(db: Db) { cache.delete(db) }

/** Las fuentes y dominios de los Logos protegidos, con de qué agente son. */
export function protegidas(db: Db): Protegidas {
  const ya = cache.get(db)
  if (ya && Date.now() - ya.en < 60_000) return ya.p
  const p: Protegidas = { fuentes: new Map(), dominios: new Map() }
  try {
    const filas = db.prepare(`SELECT agente_id, fuentes FROM agente_rubros WHERE familia = 'logos' AND rubro IN (${RUBROS_PROTEGIDOS.map(() => '?').join(',')})`).all(...RUBROS_PROTEGIDOS) as { agente_id: string; fuentes: string | null }[]
    for (const f of filas) for (const v of json<{ tipo: string; id: string }[]>(f.fuentes, [])) (v.tipo === 'dominio' ? p.dominios : p.fuentes).set(v.id, f.agente_id)
  } catch { /* sin la tabla (una base vieja): nada protegido */ }
  cache.set(db, { en: Date.now(), p })
  return p
}
/** De qué agente protegido es una pieza (por su fuente o un dominio en sus etiquetas), o null. */
export function agenteProtector(db: Db, fuente: string, etiquetas?: string[] | null): string | null {
  const p = protegidas(db)
  if (!p.fuentes.size && !p.dominios.size) return null
  return p.fuentes.get(fuente) ?? (etiquetas ?? []).map((e) => p.dominios.get(e)).find(Boolean) ?? null
}

// ─── detectar ───────────────────────────────────────────────────────────

const MAY = '[A-ZÁÉÍÓÚÑÜ][a-záéíóúñü]+'
const NOMBRE = `${MAY}(?:[ \\t]+(?:(?:de|del|de la|de los|y)[ \\t]+)?${MAY}){1,3}`
const TRATAMIENTO = new RegExp(`(?:^|[^\\p{L}])(?:D\\.ª|Dña\\.|D\\.|Don|Doña|Sr\\.|Sra\\.|Señor|Señora)[ \\t]+(${NOMBRE})`, 'gu')
const ETIQUETA = new RegExp(`(?:[Nn]ombre(?: y apellidos)?|NOMBRE|[Tt]rabajador(?:a)?|[Ee]mplead[oa]|[Dd]emandante|[Dd]emandad[oa]|[Ss]olicitante|[Aa]filiad[oa]|[Cc]ontratad[oa])[ \\t]*:[ \\t]*(${NOMBRE})`, 'gu')
const MONTO = /(?:(?:€|EUR|US\$|\$)[ \t]?\d[\d.,]*\d|\d(?:[\d.,]*\d)?[ \t]?(?:€|euros?(?![\p{L}])|EUR(?![\p{L}])))/gu

const conocidos = new WeakMap<Db, Map<string, string[]>>() // base → agente → los nombres de la bóveda, abiertos (solo en memoria)
const conocidosDe = (db: Db) => { let m = conocidos.get(db); if (!m) conocidos.set(db, (m = new Map())); return m }
function nombresDeLaBoveda(db: Db, agente: string): string[] {
  const ya = conocidosDe(db).get(agente)
  if (ya) return ya
  asegurar(db)
  const xs = (db.prepare(`SELECT sellado FROM boveda WHERE agente_id = ? AND tipo = 'persona'`).all(agente) as { sellado: string }[]).map((r) => abrirTexto(`boveda:${agente}`, r.sellado)).filter((x): x is string => !!x)
  conocidosDe(db).set(agente, xs)
  return xs
}

function nombresDelGrafo(db: Db, entidades: number[]): string[] {
  if (!entidades.length) return []
  const filas = db.prepare(`SELECT nombre, alias, meta FROM entidades WHERE tipo = 'persona' AND id IN (${entidades.map(() => '?').join(',')})`).all(...entidades) as { nombre: string; alias: string | null; meta: string | null }[]
  return filas.filter((f) => !json<{ operador?: boolean }>(f.meta, {}).operador).flatMap((f) => [f.nombre, ...json<string[]>(f.alias, [])]).filter((n) => n.trim().split(/\s+/).length >= 2)
}
function elJugador(db: Db): string[] {
  try {
    const f = db.prepare(`SELECT nombre, alias FROM entidades WHERE json_extract(meta, '$.operador') = 1`).get() as { nombre: string; alias: string | null } | undefined
    return f ? [f.nombre, ...json<string[]>(f.alias, [])].map((x) => x.toLowerCase()) : []
  } catch { return [] }
}
const escapar = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** Guarda un valor en la bóveda del agente (el mismo valor, la misma fila) y devuelve su marca. */
function guardar(db: Db, agente: string, tipo: TipoDato, valor: string, ahora: number): string {
  const huella = huellaSecreta(`boveda:${agente}`, `${tipo}:${valor.trim().toLowerCase()}`)
  const ya = db.prepare('SELECT id FROM boveda WHERE agente_id = ? AND huella = ?').get(agente, huella) as { id: number } | undefined
  const id = ya?.id ?? Number(db.prepare('INSERT INTO boveda (agente_id, tipo, huella, sellado, en) VALUES (?, ?, ?, ?, ?)').run(agente, tipo, huella, sellarTexto(`boveda:${agente}`, valor.trim()), ahora).lastInsertRowid)
  if (!ya && tipo === 'persona') conocidosDe(db).get(agente)?.push(valor.trim())
  return `⟦${tipo} ${id}⟧`
}

/** Cambia nombres y montos de un texto por sus marcas, guardando los originales cifrados. */
export function protegerTexto(db: Db, agente: string, texto: string, o: { entidades?: number[]; ahora?: number } = {}): { texto: string; datos: number } {
  if (!texto) return { texto, datos: 0 }
  asegurar(db)
  const ahora = o.ahora ?? Date.now()
  const yo = new Set(elJugador(db))
  const nombres = new Set<string>()
  for (const re of [TRATAMIENTO, ETIQUETA]) for (const m of texto.matchAll(re)) nombres.add(m[1].trim())
  for (const n of [...nombresDelGrafo(db, o.entidades ?? []), ...nombresDeLaBoveda(db, agente)]) if (new RegExp(`(?<![\\p{L}])${escapar(n)}(?![\\p{L}])`, 'u').test(texto)) nombres.add(n)
  let datos = 0
  let out = texto
  // Los nombres largos primero (que «Ana Pérez García» no quede partido por «Ana Pérez»).
  for (const n of [...nombres].filter((n) => !yo.has(n.toLowerCase())).sort((a, b) => b.length - a.length)) {
    const marca = guardar(db, agente, 'persona', n, ahora)
    out = out.replace(new RegExp(`(?<![\\p{L}])${escapar(n)}(?![\\p{L}])`, 'gu'), () => { datos++; return marca })
  }
  out = out.replace(MONTO, (m) => { datos++; return guardar(db, agente, 'salario', m, ahora) })
  return { texto: out, datos }
}

// ─── descifrar al leer ──────────────────────────────────────────────────

/** Vuelve a poner los originales en un texto con marcas, y lo deja registrado (quién y para qué). */
export function descifrar(db: Db, texto: string, quien: string, para: string | null = null, ahora = Date.now()): string {
  if (!texto || !texto.includes('⟦')) return texto
  asegurar(db)
  const porAgente = new Map<string, number>()
  const out = texto.replace(MARCA, (m, tipo, id) => {
    const r = db.prepare('SELECT agente_id, sellado FROM boveda WHERE id = ? AND tipo = ?').get(Number(id), tipo) as { agente_id: string; sellado: string } | undefined
    const v = r ? abrirTexto(`boveda:${r.agente_id}`, r.sellado) : null
    if (!v) return m // sin la clave (otra compu) queda la marca
    porAgente.set(r!.agente_id, (porAgente.get(r!.agente_id) ?? 0) + 1)
    return v
  })
  const p = para?.slice(0, 200) ?? null
  for (const [agente, n] of porAgente) {
    const ya = db.prepare('SELECT 1 FROM boveda_accesos WHERE agente_id = ? AND quien = ? AND para IS ? AND datos = ? AND en > ?').get(agente, quien, p, n, ahora - 3_600_000)
    if (!ya) db.prepare('INSERT INTO boveda_accesos (agente_id, quien, para, datos, en) VALUES (?, ?, ?, ?, ?)').run(agente, quien, p, n, ahora)
  }
  return out
}

/** Quién descifró qué y cuándo (lo último primero). */
export function accesos(db: Db, limite = 50) {
  asegurar(db)
  return db.prepare('SELECT agente_id AS agente, quien, para, datos, en FROM boveda_accesos ORDER BY id DESC LIMIT ?').all(limite) as { agente: string; quien: string; para: string | null; datos: number; en: number }[]
}

// ─── lo ya cargado ──────────────────────────────────────────────────────

/** Protege las piezas de las fuentes protegidas que todavía están en claro. Devuelve cuántas reescribió. */
export function protegerExistentes(db: Db, ahora = Date.now()): number {
  const p = protegidas(db)
  if (!p.fuentes.size && !p.dominios.size) return 0
  asegurar(db)
  const filas = db.prepare(`SELECT id, fuente, titulo, contenido, etiquetas, entidades, meta FROM corpus WHERE (fuente IN (${[...p.fuentes.keys()].map(() => '?').join(',') || "''"})${p.dominios.size ? ` OR EXISTS (SELECT 1 FROM json_each(COALESCE(corpus.etiquetas, '[]')) WHERE value IN (${[...p.dominios.keys()].map(() => '?').join(',')}))` : ''}) AND json_extract(COALESCE(meta, '{}'), '$.protegida') IS NULL`)
    .all(...p.fuentes.keys(), ...p.dominios.keys()) as { id: number; fuente: string; titulo: string; contenido: string; etiquetas: string | null; entidades: string | null; meta: string | null }[]
  if (!filas.length) return 0
  const antes = (db.prepare('PRAGMA secure_delete').get() as { secure_delete: number }).secure_delete
  db.exec('PRAGMA secure_delete = ON') // lo que se pisa se borra de verdad del archivo, no queda en páginas libres
  try {
    for (const f of filas) {
      const agente = agenteProtector(db, f.fuente, json<string[]>(f.etiquetas, []))!
      const entidades = json<number[]>(f.entidades, [])
      const c = protegerTexto(db, agente, f.contenido, { entidades, ahora })
      const t = protegerTexto(db, agente, f.titulo, { entidades, ahora })
      const meta = { ...json<Record<string, unknown>>(f.meta, {}), protegida: { agente, datos: t.datos + c.datos, en: ahora } }
      db.prepare('UPDATE corpus SET titulo = ?, contenido = ?, meta = ? WHERE id = ?').run(t.texto, c.texto, JSON.stringify(meta), f.id)
      // Sus vectores y pasajes salieron del texto en claro: se rehacen desde el texto con marcas.
      for (const tabla of ['vectores', 'pasajes']) { try { db.prepare(`DELETE FROM ${tabla} WHERE pieza_id = ?`).run(f.id) } catch { /* sin la tabla */ } }
    }
  } finally {
    db.exec(`PRAGMA secure_delete = ${antes ? 'ON' : 'OFF'}`)
  }
  try { db.exec('PRAGMA wal_checkpoint(TRUNCATE)') } catch { /* en memoria */ }
  return filas.length
}
