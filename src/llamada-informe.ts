/**
 * El informe de una llamada en vivo (pedido del 22/12/2026): al cortar, un PDF con la hora de cada mensaje (hora,
 * minuto y segundo) y quién dijo qué. Queda:
 * - en data/adjuntos como llamada-<id>.pdf (si la retoma, se rehace el mismo con todo);
 * - en el Archivo (tipo PDF, origen Llamada), atado a la pieza del corpus de la llamada; la pieza lo lleva en su meta;
 * - en el Diario del día, al lado de la llamada, y como archivo en el aviso al chat de Hoy (web y teléfono).
 */
import fs from 'node:fs'
import path from 'node:path'
import type { Db } from './db.ts'
import type { EventoCanal, Turno } from './llamadas-vivo.ts'

type Datos = { id: number; agente: string; inicio: number; fin: number; cortes: number; timbre?: string | null; eventos?: EventoCanal[] }

const hms = (ms: number) => new Date(ms).toTimeString().slice(0, 8)
const nombreAgente = (a: string) => (a === 'mastropiero' ? 'Mastropiero' : a)
const duracion = (ms: number) => {
  const s = Math.max(0, Math.round(ms / 1000))
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), r = s % 60
  return h ? `${h} h ${m} min` : m ? `${m} min ${r} s` : `${r} s`
}
/** Una línea suelta para el Markdown del PDF (sin saltos, sin que el texto arranque como título, lista o cita). */
const plano = (t: string) => t.replace(/\s+/g, ' ').trim().replace(/^([#>*•-]|\d+[.)])\s/, '$1\u00a0')

export const archivoDeLlamada = (id: number) => `llamada-${id}.pdf`

/** El nombre con el que se baja: Llamada-Mastropiero-2026-12-22-1011.pdf. */
export function nombreDeInforme(l: Pick<Datos, 'agente' | 'inicio'>): string {
  const d = new Date(l.inicio)
  const p = (n: number) => String(n).padStart(2, '0')
  return `Llamada-${nombreAgente(l.agente).replace(/[^\w-]+/g, '')}-${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}.pdf`
}

/** El Markdown del informe: la cabecera (día, horario, duración, cortes) y cada mensaje con su hora y quién lo dijo. */
export function informeMarkdown(l: Datos, turnos: Turno[]): string {
  const xs = turnos.filter((t) => t.texto?.trim()).sort((a, b) => a.en - b.en)
  const agente = nombreAgente(l.agente)
  const dia = new Date(l.inicio).toLocaleDateString('es-AR', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })
  const tuyos = xs.filter((t) => t.quien === 'el').length
  const cabecera = [
    `# Llamada con ${agente}`,
    '',
    `- Día: ${dia.replace(/^./, (c) => c.toUpperCase())}`,
    `- Horario: ${hms(l.inicio)} a ${hms(l.fin)} (${duracion(l.fin - l.inicio)})`,
    `- Mensajes: ${xs.length} (${tuyos} tuyos, ${xs.length - tuyos} de ${agente})`,
    ...(l.cortes ? [`- Cortes: ${l.cortes} (se retomó dentro de los 10 minutos)`] : []),
    ...(l.eventos?.some((e) => e.que !== 'volvio') ? [`- Se trabó: ${l.eventos.filter((e) => e.que !== 'volvio').slice(0, 8).map((e) => `${hms(e.en)} (${plano(e.detalle)})`).join(', ')}`] : []),
    ...(l.timbre && l.timbre !== 'Natural' ? [`- Voz: ${l.timbre}`] : []),
    '',
    '---',
    '',
  ]
  const cuerpo = xs.flatMap((t) => [`### ${hms(t.en)} · ${t.quien === 'el' ? 'Vos' : agente}`, '', plano(t.texto), ''])
  return [...cabecera, ...(cuerpo.length ? cuerpo : ['No quedó nada transcripto.'])].join('\n')
}

/**
 * Arma (o rehace) el PDF de la llamada y lo deja en el Archivo, atado a su pieza. Devuelve dónde quedó y la marca para
 * el chat, o null si no había nada dicho. Nunca hace fallar el corte de la llamada: el que llama lo envuelve.
 */
export async function armarInformeLlamada(db: Db, l: Datos, turnos: Turno[], piezaId: number | null) {
  const xs = turnos.filter((t) => t.texto?.trim())
  if (!xs.length) return null
  const { pdfDesdeMarkdown } = await import('./pdf.ts')
  const { dirAdjuntos } = await import('./chat/adjuntos.ts')
  const md = informeMarkdown(l, xs)
  const fecha = new Date(l.inicio).toLocaleDateString('es-AR', { day: 'numeric', month: 'long', year: 'numeric' })
  const datos = pdfDesdeMarkdown(md, { pie: `Deprocast · llamada del ${fecha}`, autor: 'Deprocast' })
  const archivo = archivoDeLlamada(l.id)
  fs.mkdirSync(dirAdjuntos(), { recursive: true })
  fs.writeFileSync(path.join(dirAdjuntos(), archivo), datos)
  const paginas = (datos.toString('latin1').match(/\/Type \/Page\b/g) ?? []).length
  const nombre = nombreDeInforme(l)
  const titulo = `Llamada con ${nombreAgente(l.agente)} · ${new Date(l.inicio).toLocaleString('es-AR', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}`
  const url = `/adjuntos/${archivo}`
  const { registrarGenerado } = await import('./archivo.ts')
  registrarGenerado(db, {
    clave: `llamada:${l.id}`, tipo: 'pdf', titulo, nombre, mime: 'application/pdf', origen: 'llamada', origenRef: `llamada:${l.id}`,
    origenTexto: `Llamada en vivo de ${duracion(l.fin - l.inicio)}`, adjunto: archivo, piezaId, texto: md,
    resumen: `${paginas} página${paginas === 1 ? '' : 's'} · ${xs.length} mensajes · ${hms(l.inicio).slice(0, 5)}–${hms(l.fin).slice(0, 5)}`, creadoEn: l.inicio,
  })
  if (piezaId) {
    const r = db.prepare('SELECT meta FROM corpus WHERE id = ?').get(piezaId) as { meta: string | null } | undefined
    if (r) {
      let meta: Record<string, unknown> = {}
      try { meta = r.meta ? JSON.parse(r.meta) : {} } catch { meta = {} }
      db.prepare('UPDATE corpus SET meta = ? WHERE id = ?').run(JSON.stringify({ ...meta, informe: { url, nombre, paginas } }), piezaId)
    }
  }
  return { archivo, url, nombre, paginas, marca: `[archivo:${url}|${nombre}|${paginas} página${paginas === 1 ? '' : 's'}]` }
}
