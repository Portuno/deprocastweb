/**
 * Cuadernos → NotebookLM (Fragua #410). Google no deja crear notebooks ni cargarles fuentes desde afuera, así que
 * Deprocast hace lo pesado: arma en su Drive una carpeta por cuaderno («Mastropiero/NotebookLM/<título>») con un Google
 * Doc por fuente (nombres predecibles, «01 · título»), más un índice, y él la sube a NotebookLM a mano (Agregar fuente →
 * Drive). Se guarda qué notebook corresponde a cada cuaderno (su link), para no perder el mapeo cuando se rehagan.
 * Tope: NotebookLM admite hasta 300 fuentes por notebook (50 en la cuenta gratis); lo que pasa de ahí se junta en el
 * último documento y se avisa. Subir muchas fuentes no gasta tokens de Deprocast: los gasta NotebookLM al leerlas.
 */
import type { Db } from './db.ts'
import { leerCuaderno, listarCuadernos } from './cuadernos.ts'

export const TOPE_FUENTES = 300
const RAIZ = 'NotebookLM'

const ESQUEMA = `CREATE TABLE IF NOT EXISTS cuadernos_notebooklm (
  cuaderno_id INTEGER PRIMARY KEY,
  carpeta_id TEXT,
  carpeta_link TEXT,
  notebook_url TEXT,
  fuentes INTEGER,
  exportado_en INTEGER
)`
const listos = new WeakSet<Db>()
function asegurar(db: Db) { if (!listos.has(db)) { db.exec(ESQUEMA); listos.add(db) } }

export type Vinculo = { cuadernoId: number; titulo: string; carpetaLink: string | null; notebookUrl: string | null; fuentes: number | null; exportadoEn: number | null }

const limpio = (s: string) => s.replace(/[\\/:*?"<>|]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 90) || 'Sin título'
const dos = (n: number) => String(n).padStart(String(TOPE_FUENTES).length, '0')

/** Por id o por título (sin mayúsculas ni tildes). */
export function cuadernoPor(db: Db, x: number | string) {
  if (typeof x === 'number' || /^\d+$/.test(String(x))) return leerCuaderno(db, Number(x))
  const n = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim()
  const q = n(String(x))
  const c = listarCuadernos(db).find((c) => n(c.titulo) === q) ?? listarCuadernos(db).find((c) => n(c.titulo).includes(q))
  return c ? leerCuaderno(db, c.id) : null
}

/** Arma (o rearma) la carpeta del cuaderno en su Drive, lista para subir a NotebookLM. */
export async function exportarANotebookLM(db: Db, x: number | string, ahora = Date.now()) {
  asegurar(db)
  const c = cuadernoPor(db, x)
  if (!c) throw new Error(`No encuentro el cuaderno «${x}»`)
  if (!c.fuentes.length) throw new Error(`El cuaderno «${c.titulo}» no tiene fuentes todavía`)
  const { guardarEnRuta, linkDeCarpeta } = await import('./google/drive.ts')
  const ruta = [RAIZ, limpio(c.titulo)]
  const leer = db.prepare('SELECT titulo, contenido, fuente, fecha, url FROM corpus WHERE id = ?')
  const piezas = c.fuentes.map((f) => ({ id: f.id, ...(leer.get(f.id) as { titulo: string | null; contenido: string; fuente: string | null; fecha: string | null; url: string | null } | undefined) })).filter((p) => p.contenido?.trim())
  const cuerpo = (p: (typeof piezas)[number]) => [`# ${p.titulo ?? `Pieza ${p.id}`}`, [p.fuente && `Fuente: ${p.fuente}`, p.fecha && `Fecha: ${p.fecha}`, p.url && `Link: ${p.url}`, `Pieza #${p.id} de Deprocast`].filter(Boolean).join(' · '), '', p.contenido].join('\n')
  // Hasta el tope, una por documento; lo que sobra va junto en el último (con su separación).
  const grupos = piezas.length <= TOPE_FUENTES - 1 ? piezas.map((p) => [p]) : [...piezas.slice(0, TOPE_FUENTES - 2).map((p) => [p]), piezas.slice(TOPE_FUENTES - 2)]
  const docs: { nombre: string; link: string | null }[] = []
  for (const [i, g] of grupos.entries()) {
    const nombre = `${dos(i + 1)} · ${limpio(g.length > 1 ? `Resto (${g.length} piezas)` : g[0].titulo ?? `Pieza ${g[0].id}`)}`
    const r = await guardarEnRuta(db, ruta, nombre, g.map(cuerpo).join('\n\n---\n\n'))
    docs.push({ nombre, link: r.link ?? null })
  }
  const indice = [`# ${c.titulo}`, c.descripcion ?? '', '', `Fuentes para NotebookLM armadas por Deprocast. Subilas en NotebookLM con «Agregar fuente → Drive» eligiendo esta carpeta.`, '', ...docs.map((d) => `- ${d.nombre}`)].join('\n')
  await guardarEnRuta(db, ruta, `${dos(0)} · Índice`, indice)
  const carpeta = await linkDeCarpeta(db, ruta)
  db.prepare(`INSERT INTO cuadernos_notebooklm (cuaderno_id, carpeta_id, carpeta_link, fuentes, exportado_en) VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(cuaderno_id) DO UPDATE SET carpeta_id = excluded.carpeta_id, carpeta_link = excluded.carpeta_link, fuentes = excluded.fuentes, exportado_en = excluded.exportado_en`)
    .run(c.id, carpeta.id, carpeta.link, piezas.length, ahora)
  return {
    cuaderno: c.titulo, carpeta: carpeta.link, documentos: docs.length + 1, fuentes: piezas.length,
    aviso: piezas.length > 50 ? `Son ${piezas.length} fuentes: la cuenta gratis de NotebookLM admite 50 por notebook (Plus, 300).` : null,
    juntadas: piezas.length > TOPE_FUENTES - 1 ? piezas.length - (TOPE_FUENTES - 2) : 0,
  }
}

/** Guarda el link del notebook de NotebookLM que corresponde a un cuaderno. */
export function vincularNotebook(db: Db, x: number | string, url: string) {
  asegurar(db)
  const c = cuadernoPor(db, x)
  if (!c) throw new Error(`No encuentro el cuaderno «${x}»`)
  if (!/^https:\/\/notebooklm\.google\.com\//.test(url.trim())) throw new Error('El link tiene que ser de notebooklm.google.com')
  db.prepare(`INSERT INTO cuadernos_notebooklm (cuaderno_id, notebook_url) VALUES (?, ?) ON CONFLICT(cuaderno_id) DO UPDATE SET notebook_url = excluded.notebook_url`).run(c.id, url.trim())
  return vinculos(db).find((v) => v.cuadernoId === c.id)!
}

/** Cada cuaderno con su carpeta en Drive y su notebook, si los tiene. */
export function vinculos(db: Db): Vinculo[] {
  asegurar(db)
  const v = new Map((db.prepare('SELECT * FROM cuadernos_notebooklm').all() as any[]).map((r) => [r.cuaderno_id, r]))
  return listarCuadernos(db).map((c) => { const r = v.get(c.id); return { cuadernoId: c.id, titulo: c.titulo, carpetaLink: r?.carpeta_link ?? null, notebookUrl: r?.notebook_url ?? null, fuentes: r?.fuentes ?? null, exportadoEn: r?.exportado_en ?? null } })
}
