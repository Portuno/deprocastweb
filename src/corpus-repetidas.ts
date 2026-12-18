/**
 * Fragua #443: el corpus sin el mismo texto varias veces. Él dijo (17/12/2026) que para validar había 55.000 piezas y
 * muchísimas repetidas: la misma nota entrada por dos caminos, un documento re-subido, un chat exportado dos veces. Las
 * cargas ya no duplicaban por origen (origen_id), pero el mismo contenido con otro origen entraba de nuevo.
 *
 * Cada pieza lleva su huella: el SHA-1 del texto normalizado (sin tildes, sin mayúsculas, sin puntuación ni espacios de
 * más). Un texto de menos de 40 letras no tiene huella: «ok», «sí» o un título suelto no son repetidos de nada.
 * - Al entrar (corpus.insertar): si ya hay una viva con la misma huella, la nueva queda guardada pero retirada, con
 *   «repetida de #N». Conserva su origen (la carga no la vuelve a meter) y no se busca, no se criba ni gasta tokens.
 * - Las de antes: juntarRepetidas recorre por tandas (cediendo el turno al servidor) las huellas con más de una viva.
 *   Queda la más trabajada (cribada, destilada, suya, la más vieja); a esa pasan las entidades y el peso que tuvieran
 *   las otras, y las otras se retiran con el rastro. Nada se borra: corregir_pieza o quitar el retiro la devuelve.
 */
import crypto from 'node:crypto'
import type { Db } from './db.ts'

const MINIMO = 40

/** El texto como se compara: sin tildes, minúsculas, solo letras y números separados por un espacio. */
export function normalizarParaHuella(texto: string): string {
  return (texto ?? '').normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()
}

/** La huella de un contenido, o null si es demasiado corto para llamarlo repetido. */
export function huellaDeTexto(texto: string): string | null {
  const n = normalizarParaHuella(texto)
  if (n.replace(/ /g, '').length < MINIMO) return null
  return crypto.createHash('sha1').update(n).digest('hex').slice(0, 24)
}

/** La pieza viva (no retirada) con esa huella, la más vieja; null si no hay. */
export function vivaConHuella(db: Db, huella: string | null): number | null {
  if (!huella) return null
  const r = db.prepare(`SELECT id FROM corpus WHERE huella = ? AND estado != 'retirada' ORDER BY id LIMIT 1`).get(huella) as { id: number } | undefined
  return r?.id ?? null
}

const ceder = () => new Promise<void>((ok) => setImmediate(ok))

/** Pone la huella a las piezas que no la tienen, de a tandas. Devuelve cuántas marcó. */
export async function completarHuellas(db: Db, o: { porTanda?: number; tope?: number } = {}): Promise<number> {
  const porTanda = o.porTanda ?? 400
  const tope = o.tope ?? Infinity
  const leer = db.prepare(`SELECT id, contenido FROM corpus WHERE huella IS NULL AND id > ? ORDER BY id LIMIT ?`)
  const poner = db.prepare(`UPDATE corpus SET huella = ? WHERE id = ?`)
  let desde = 0, hechas = 0
  while (hechas < tope) {
    const filas = leer.all(desde, Math.min(porTanda, tope - hechas)) as { id: number; contenido: string }[]
    if (!filas.length) break
    db.exec('BEGIN')
    try {
      // Sin huella posible (texto corto) queda '' para no volver a leerla en cada pasada.
      for (const f of filas) poner.run(huellaDeTexto(f.contenido) ?? '', f.id)
      db.exec('COMMIT')
    } catch (e) { db.exec('ROLLBACK'); throw e }
    hechas += filas.length
    desde = filas[filas.length - 1].id
    await ceder()
  }
  return hechas
}

type Fila = { id: number; estado: string; nivel: string | null; peso: number | null; entidades: string | null }

/** La que queda de un grupo: la cribada, la destilada, la suya, y entre iguales la más vieja. */
function laQueQueda(filas: Fila[]): Fila {
  const rango = (f: Fila) => [f.peso != null && f.peso > 0 ? 0 : 1, f.estado === 'disponible' ? 0 : f.estado === 'clasificado' ? 1 : 2, f.nivel === 'propia' ? 0 : 1, f.id]
  return [...filas].sort((a, b) => { const ra = rango(a), rb = rango(b); for (let i = 0; i < ra.length; i++) if (ra[i] !== rb[i]) return ra[i] - rb[i]; return 0 })[0]
}

/**
 * Junta las repetidas que ya estaban: por huella, deja una y retira las demás con «repetida de #N». Por tandas de
 * grupos, cediendo el turno entre tanda y tanda. Devuelve cuántos grupos y cuántas piezas retiró.
 */
export async function juntarRepetidas(db: Db, o: { porTanda?: number; tope?: number; ahora?: number } = {}): Promise<{ grupos: number; retiradas: number }> {
  const ahora = o.ahora ?? Date.now()
  const porTanda = o.porTanda ?? 100
  const tope = o.tope ?? Infinity
  const grupos = db.prepare(`SELECT huella FROM corpus WHERE huella IS NOT NULL AND huella != '' AND estado != 'retirada' GROUP BY huella HAVING COUNT(*) > 1 LIMIT ?`)
  const delGrupo = db.prepare(`SELECT id, estado, nivel, peso, entidades FROM corpus WHERE huella = ? AND estado != 'retirada' ORDER BY id`)
  const retirar = db.prepare(`UPDATE corpus SET estado = 'retirada', meta = json_set(json_set(COALESCE(meta, '{}'), '$.retirada', json(?)), '$.repetida_de', ?) WHERE id = ?`)
  const entidadesA = db.prepare(`UPDATE corpus SET entidades = ? WHERE id = ?`)
  const pesoA = db.prepare(`UPDATE corpus SET peso = ? WHERE id = ? AND peso IS NULL`)
  const pasarEntidades = db.prepare(`INSERT OR IGNORE INTO corpus_entidades (pieza_id, entidad_id) SELECT ?, entidad_id FROM corpus_entidades WHERE pieza_id = ?`)
  const sinVectores = db.prepare('DELETE FROM vectores WHERE pieza_id = ?')
  const sinPasajes = db.prepare('DELETE FROM pasajes WHERE pieza_id = ?')
  let nGrupos = 0, retiradas = 0
  while (nGrupos < tope) {
    const tanda = grupos.all(Math.min(porTanda, tope - nGrupos)) as { huella: string }[]
    if (!tanda.length) break
    db.exec('BEGIN')
    try {
      for (const { huella } of tanda) {
        const filas = delGrupo.all(huella) as Fila[]
        if (filas.length < 2) continue
        const queda = laQueQueda(filas)
        const ents = new Set<number>()
        for (const f of filas) for (const e of (JSON.parse(f.entidades ?? '[]') as number[])) ents.add(e)
        if (ents.size) entidadesA.run(JSON.stringify([...ents]), queda.id)
        for (const f of filas) {
          if (f.id === queda.id) continue
          if (f.peso != null) pesoA.run(f.peso, queda.id)
          pasarEntidades.run(queda.id, f.id)
          retirar.run(JSON.stringify({ motivo: `repetida de #${queda.id}`, por: 'sistema', en: ahora, estadoAntes: f.estado }), queda.id, f.id)
          sinVectores.run(f.id)
          sinPasajes.run(f.id)
          retiradas++
        }
        nGrupos++
      }
      db.exec('COMMIT')
    } catch (e) { db.exec('ROLLBACK'); throw e }
    await ceder()
  }
  return { grupos: nGrupos, retiradas }
}

/** El conteo para la pantalla y el chat: piezas vivas únicas, las retiradas por repetidas y lo que falta revisar. */
export function conteoRepetidas(db: Db) {
  const n = (sql: string) => (db.prepare(sql).get() as { n: number }).n
  const vivas = n(`SELECT COUNT(*) AS n FROM corpus WHERE estado != 'retirada'`)
  const sinHuella = n(`SELECT COUNT(*) AS n FROM corpus WHERE huella IS NULL`)
  // Las vivas que sobran: en cada huella con más de una viva, todas menos una.
  const sobran = n(`SELECT COALESCE(SUM(c - 1), 0) AS n FROM (SELECT COUNT(*) AS c FROM corpus WHERE huella IS NOT NULL AND huella != '' AND estado != 'retirada' GROUP BY huella HAVING c > 1)`)
  const retiradas = n(`SELECT COUNT(*) AS n FROM corpus WHERE json_extract(meta, '$.repetida_de') IS NOT NULL`)
  return { vivas, unicas: vivas - sobran, porJuntar: sobran, retiradasPorRepetidas: retiradas, sinHuella }
}

/** La pasada completa: huellas que falten y juntar. Para la rutina de la noche y para pedirla desde el chat. */
export async function pasadaRepetidas(db: Db, o: { tope?: number; ahora?: number } = {}) {
  const marcadas = await completarHuellas(db, { tope: o.tope })
  const j = await juntarRepetidas(db, { ahora: o.ahora })
  return { marcadas, ...j, ...conteoRepetidas(db) }
}
