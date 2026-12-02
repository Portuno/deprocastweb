/**
 * Los módulos nuevos del teléfono (Mobile 2.14): Calendario, Correo y Música. Envuelven lo que ya hace la web, recortado
 * para una pantalla chica.
 * - Calendario: lo de unos días (Google o los .ics, misiones y la Línea; sin el horario de fondo) y crear un evento rápido.
 * - Correo: la bandeja con lo importante primero (lo que pide respuesta, por urgencia), leer un mail con su hilo, una
 *   respuesta propuesta en su voz y pasarla a borrador (nunca se manda sola), y sacar uno de lo pendiente.
 * - Música: lo que sonó en las últimas 24 horas, la semana (horas, artistas y temas) y el gusto de fondo.
 */
import type { Db } from './db.ts'

const HORA = 3_600_000
const fechaUtc = (ms: number) => new Date(ms).toISOString().slice(0, 16).replace('T', ' ')
const horas = (ms: number) => Math.round((ms / HORA) * 10) / 10

export async function calendarioParaTelefono(db: Db, desde: string, hasta: string) {
  const { itemsDelCalendario } = await import('./agenda.ts')
  const r = await itemsDelCalendario(db, desde, hasta, new Set(['google', 'linea', 'mision']))
  const items = r.items.filter((x) => !x.fondo).map((x) => ({ id: x.id, titulo: x.titulo, fecha: x.fecha, hora: x.todoElDia ? null : x.hora, fin: x.todoElDia ? null : x.fin, lugar: x.lugar, detalle: x.detalle ? x.detalle.slice(0, 600) : null, capa: x.capa, url: x.url }))
    .sort((a, b) => (a.fecha + (a.hora ?? '00:00')).localeCompare(b.fecha + (b.hora ?? '00:00')))
  return { items, aviso: r.aviso, puedeCrear: r.estado.conectado }
}

export async function crearEventoDesdeTelefono(b: { titulo?: unknown; fecha?: unknown; hora?: unknown; duracionMin?: unknown; lugar?: unknown }) {
  const { crearEvento } = await import('./agenda.ts')
  const fecha = String(b.fecha ?? '')
  if (!/^\d{4}-\d{2}-\d{2}$/.test(fecha)) throw new Error('La fecha va como AAAA-MM-DD')
  const hora = b.hora ? String(b.hora) : null
  if (hora && !/^\d{2}:\d{2}$/.test(hora)) throw new Error('La hora va como HH:MM')
  const e = await crearEvento({ titulo: String(b.titulo ?? ''), fecha, hora, duracionMin: b.duracionMin ? Number(b.duracionMin) : 60, lugar: b.lugar ? String(b.lugar) : null })
  return { id: e.id, titulo: e.titulo, url: e.url }
}

export async function correoParaTelefono(db: Db, o: { filtro?: string; q?: string }) {
  const { bandeja } = await import('./google/correo.ts')
  const filtro = o.filtro === 'no_leidos' || o.filtro === 'todo' || o.filtro === 'enviados' ? o.filtro : 'responder'
  const r = await bandeja(db, { filtro, q: o.q, dias: 30, limite: 60 })
  return {
    cuantos: r.cuantos,
    correos: r.correos.map((m: any) => ({ id: m.id, de: String(m.de ?? ''), asunto: String(m.asunto ?? ''), fecha: Number(m.fecha), leido: !!m.leido, extracto: String(m.extracto ?? '').slice(0, 200), urgencia: m.triaje?.urgencia ?? null, resumen: m.triaje?.resumen ?? null, pideRespuesta: !!m.triaje?.pide_respuesta })),
  }
}

export async function mailParaTelefono(db: Db, id: string) {
  const { hiloDe } = await import('./google/correo.ts')
  const h = hiloDe(db, id) as any
  if (!h) return null
  return {
    id: h.id, de: h.de, para: h.para, asunto: h.asunto, fecha: h.fecha, link: h.link, resumen: h.triaje?.resumen ?? null,
    cuerpo: String(h.cuerpo ?? '').slice(0, 20_000),
    hilo: [...h.hilo_previo, ...h.hilo_despues].map((x: any) => ({ id: x.id, de: x.suyo ? 'Vos' : x.de, fecha: x.fecha, texto: String(x.texto).slice(0, 1500) })),
  }
}

export async function musicaParaTelefono(db: Db, ahora = Date.now()) {
  const m = await import('./musica.ts')
  {
    m.asegurarEscuchas(db)
    const d24 = fechaUtc(ahora - 24 * HORA)
    const d7 = fechaUtc(ahora - 7 * 24 * HORA)
    const hoy = (db.prepare('SELECT en, artista, tema, fuente FROM escuchas WHERE en >= ? ORDER BY en DESC LIMIT 40').all(d24) as { en: string; artista: string; tema: string; fuente: string | null }[])
      .map((x) => ({ en: Date.parse(`${x.en.replace(' ', 'T')}:00Z`), artista: x.artista, tema: x.tema, fuente: x.fuente }))
    const total = db.prepare('SELECT SUM(ms) AS ms, COUNT(*) AS n FROM escuchas WHERE en >= ?').get(d7) as { ms: number | null; n: number }
    const artistas = (db.prepare('SELECT artista, SUM(ms) AS ms, COUNT(*) AS veces FROM escuchas WHERE en >= ? GROUP BY artista ORDER BY ms DESC LIMIT 8').all(d7) as { artista: string; ms: number; veces: number }[]).map((x) => ({ nombre: x.artista, horas: horas(x.ms), veces: x.veces }))
    const temas = (db.prepare('SELECT tema, artista, COUNT(*) AS veces FROM escuchas WHERE en >= ? GROUP BY tema, artista ORDER BY veces DESC LIMIT 8').all(d7) as { tema: string; artista: string; veces: number }[]).map((x) => ({ nombre: x.tema, artista: x.artista, veces: x.veces }))
    const g = m.gustoMusical(db) as any
    return {
      hoy,
      semana: { horas: horas(total.ms ?? 0), escuchas: total.n, artistas, temas },
      gusto: g ? { desde: g.desde, horas: g.horas, artistas: (g.artistas ?? []).slice(0, 8), suben: (g.suben ?? []).slice(0, 5) } : null,
    }
  }
}
