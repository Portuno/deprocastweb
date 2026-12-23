/**
 * Lo que mandás con «Compartir → Deprocast» desde cualquier app del teléfono cuando es texto o links (un posteo de
 * Instagram, un artículo, un mensaje). Las fotos, videos, audios y documentos entran por archivos-movil.ts.
 * Antes iba solo como mensaje a la charla; ahora primero queda en el corpus y se procesa, y después se charla en Hoy:
 * - cada link se lee y se guarda una sola vez (como los que mandás por Telegram);
 * - un texto sin links queda como pieza de fuente primaria: compartido no quiere decir escrito por vos.
 * Si un link no se puede guardar, queda el texto tal cual: nada de lo compartido se pierde.
 */
import crypto from 'node:crypto'
import type { Db } from './db.ts'

/** Para las pruebas: la charla. */
let charlar = async (db: Db, texto: string) => {
  const c = await import('./chat/index.ts')
  const { reglaDeLargo } = await import('./largo-canal.ts')
  await c.enviar(db, c.conversacionHoy(db).id, texto, { canal: reglaDeLargo(db, 'movil', texto) || null })
}
export function _probarCompartido(f: typeof charlar) { charlar = f }

const MAX_LINKS = 10

/** Los links de un texto, sin repetir y sin la puntuación que quedó pegada al final. */
export function linksDe(texto: string): string[] {
  const xs = (texto.match(/https?:\/\/[^\s<>"«»]+/gi) ?? []).map((u) => {
    let x = u.replace(/[.,;:!?'*]+$/, '')
    // Un paréntesis final es del texto, salvo que se abra dentro del link (Wikipedia).
    while (x.endsWith(')') && x.split(')').length > x.split('(').length) x = x.slice(0, -1).replace(/[.,;:!?'*]+$/, '')
    return x
  })
  return [...new Set(xs)]
}

export type Guardada = { id: number; titulo: string; nueva: boolean }

async function guardarTexto(db: Db, texto: string, dispositivo: string, url: string | null): Promise<Guardada> {
  const origen = `compartido:${crypto.createHash('sha1').update(texto).digest('hex')}`
  const ya = db.prepare('SELECT id, titulo FROM corpus WHERE origen_id = ?').get(origen) as { id: number; titulo: string } | undefined
  if (ya) return { ...ya, nueva: false }
  const { ingerir } = await import('./mastropiero.ts')
  const titulo = `Compartido · ${texto.replace(/\s+/g, ' ').slice(0, 80)}`
  const { corpusId } = ingerir(db, { fuente: 'web', nivel: 'primaria', titulo, contenido: texto, url, dominio: 'compartido', origenId: origen, meta: { canal: dispositivo } })
  return { id: corpusId, titulo, nueva: true }
}

/** Guarda lo compartido en el corpus (con su ingesta) y lo lleva a la charla de hoy. Devuelve las piezas. */
export async function recibirCompartido(db: Db, texto: string, dispositivo: string): Promise<Guardada[]> {
  const t = texto.trim()
  if (!t) throw new Error('No vino nada para guardar')
  const links = linksDe(t)
  const piezas: Guardada[] = []
  if (links.length) {
    const { procesarLink } = await import('./lector/index.ts')
    const nota = links.reduce((x, l) => x.split(l).join(' '), t).replace(/\s+/g, ' ').trim()
    let falto: string | null = null
    for (const l of links.slice(0, MAX_LINKS)) {
      try {
        const g = await procesarLink(db, l, { nota: nota || null })
        const titulo = (db.prepare('SELECT titulo FROM corpus WHERE id = ?').get(g.piezaId) as { titulo: string } | undefined)?.titulo ?? l
        piezas.push({ id: g.piezaId, titulo, nueva: g.nueva })
      } catch (e) {
        console.error('  compartido:', e instanceof Error ? e.message : e)
        falto ??= l
      }
    }
    if (falto || links.length > MAX_LINKS) piezas.push(await guardarTexto(db, t, dispositivo, falto))
  } else piezas.push(await guardarTexto(db, t, dispositivo, null))
  const donde = piezas.map((p) => `#${p.id} «${p.titulo}»${p.nueva ? '' : ' (ya estaba)'}`).join(', ')
  await charlar(db, `Te comparto esto desde ${dispositivo}:\n${t.slice(0, 12_000)}\n(Ya quedó en el corpus: ${donde}.)`)
  return piezas
}
