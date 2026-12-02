/**
 * Métricas de la app del teléfono y exportar a Drive (Mobile 2.16).
 * - El uso: el teléfono manda cuándo abrió la app y cuánto estuvo en cada módulo (tramos desde–hasta). Acá se guarda
 *   (sin repetir si reintenta) y se resume por día: aperturas, minutos, los módulos que más usa y la racha (días
 *   seguidos abriéndola). La racha es un dato, no un juego: no hay puntos ni premios.
 * - Exportar: lo que pide el teléfono va a SU Drive (carpeta Mastropiero), no al compartir del teléfono:
 *   · las métricas, como documento;
 *   · Validar: lo cribado (lo que respondió y lo que decidió el sistema) y lo que falta, en dos CSV;
 *   · el Diario de un día, como documento.
 */
import type { Db } from './db.ts'
import { fechaLocal } from './db.ts'

const DIA = 86_400_000

function asegurar(db: Db) {
  db.exec(`CREATE TABLE IF NOT EXISTS app_uso_movil (dispositivo_id INTEGER NOT NULL, modulo TEXT NOT NULL, desde INTEGER NOT NULL, hasta INTEGER NOT NULL, PRIMARY KEY (dispositivo_id, modulo, desde));
CREATE TABLE IF NOT EXISTS app_aperturas_movil (dispositivo_id INTEGER NOT NULL, en INTEGER NOT NULL, PRIMARY KEY (dispositivo_id, en));`)
}

/** Lo que manda el teléfono. Tramos de más de 3 horas se recortan (la app quedó abierta en un cajón). */
export function recibirUsoApp(db: Db, dispositivoId: number, b: { aperturas?: unknown; tramos?: unknown }): { aperturas: number; tramos: number } {
  asegurar(db)
  const aps = (Array.isArray(b.aperturas) ? b.aperturas : []).map(Number).filter((x) => Number.isFinite(x) && x > 0).slice(0, 2000)
  const trs = (Array.isArray(b.tramos) ? b.tramos : []).map((x: any) => ({ modulo: String(x?.modulo ?? '').slice(0, 30), desde: Number(x?.desde), hasta: Number(x?.hasta) }))
    .filter((x) => x.modulo && Number.isFinite(x.desde) && Number.isFinite(x.hasta) && x.hasta > x.desde).slice(0, 5000)
  const a = db.prepare('INSERT OR IGNORE INTO app_aperturas_movil (dispositivo_id, en) VALUES (?, ?)')
  const t = db.prepare('INSERT OR REPLACE INTO app_uso_movil (dispositivo_id, modulo, desde, hasta) VALUES (?, ?, ?, ?)')
  let na = 0
  for (const x of aps) na += Number(a.run(dispositivoId, x).changes)
  for (const x of trs) t.run(dispositivoId, x.modulo, x.desde, Math.min(x.hasta, x.desde + 3 * 3_600_000))
  return { aperturas: na, tramos: trs.length }
}

export function metricasApp(db: Db, ahora = Date.now(), dias = 30) {
  asegurar(db)
  const desde = new Date(`${fechaLocal(ahora - (dias - 1) * DIA)}T00:00:00`).getTime()
  const porDia = new Map<string, { aperturas: number; minutos: number }>()
  for (let i = dias - 1; i >= 0; i--) porDia.set(fechaLocal(ahora - i * DIA), { aperturas: 0, minutos: 0 })
  for (const r of db.prepare('SELECT en FROM app_aperturas_movil WHERE en >= ?').all(desde) as { en: number }[]) { const d = porDia.get(fechaLocal(r.en)); if (d) d.aperturas++ }
  const tramos = db.prepare('SELECT modulo, desde, hasta FROM app_uso_movil WHERE desde >= ?').all(desde) as { modulo: string; desde: number; hasta: number }[]
  const modulos = new Map<string, { minutos: number; veces: number }>()
  for (const r of tramos) {
    const min = (r.hasta - r.desde) / 60_000
    const d = porDia.get(fechaLocal(r.desde)); if (d) d.minutos += min
    const m = modulos.get(r.modulo) ?? { minutos: 0, veces: 0 }
    m.minutos += min; m.veces++
    modulos.set(r.modulo, m)
  }
  const lista = [...porDia].map(([fecha, x]) => ({ fecha, aperturas: x.aperturas, minutos: Math.round(x.minutos) }))
  // La racha: días seguidos con la app abierta, contando hasta hoy (si hoy todavía no, hasta ayer).
  const usados = new Set((db.prepare('SELECT DISTINCT en FROM app_aperturas_movil').all() as { en: number }[]).map((r) => fechaLocal(r.en)))
  let racha = 0
  for (let i = usados.has(fechaLocal(ahora)) ? 0 : 1; usados.has(fechaLocal(ahora - i * DIA)); i++) racha++
  const ordenados = [...usados].sort()
  let mejor = 0, corrida = 0, previo = ''
  for (const f of ordenados) {
    corrida = previo && new Date(`${f}T12:00:00`).getTime() - new Date(`${previo}T12:00:00`).getTime() <= DIA + 3_600_000 ? corrida + 1 : 1
    mejor = Math.max(mejor, corrida); previo = f
  }
  const hoy = lista.at(-1)!
  const conUso = lista.filter((d) => d.aperturas || d.minutos)
  return {
    hoy, dias: lista, racha, mejorRacha: mejor,
    promedio: { aperturas: conUso.length ? Math.round(conUso.reduce((s, d) => s + d.aperturas, 0) / conUso.length) : 0, minutos: conUso.length ? Math.round(conUso.reduce((s, d) => s + d.minutos, 0) / conUso.length) : 0 },
    modulos: [...modulos].map(([modulo, x]) => ({ modulo, minutos: Math.round(x.minutos), veces: x.veces })).sort((a, b) => b.minutos - a.minutos),
  }
}

const csv = (filas: unknown[][]) => filas.map((f) => f.map((v) => { const s = v == null ? '' : String(v); return /[",\n;]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s }).join(',')).join('\n')
const iso = (ms: number | null | undefined) => (ms ? new Date(ms).toISOString().replace('T', ' ').slice(0, 16) : '')

export type Exportado = { titulo: string; link: string | null }

/** Exporta a su Drive. «que»: metricas | validar | diario (con fecha). Devuelve los archivos con su link. */
export async function exportarADrive(db: Db, que: string, o: { fecha?: string } = {}, ahora = Date.now()): Promise<{ archivos: Exportado[] }> {
  const drive = await import('./google/drive.ts')
  const hoy = fechaLocal(ahora)
  if (que === 'metricas') {
    const m = metricasApp(db, ahora, 30)
    const texto = [
      `Métricas de la app · ${hoy}`, '',
      `Hoy: ${m.hoy.aperturas} aperturas, ${m.hoy.minutos} min.`,
      `Racha: ${m.racha} días (la mejor: ${m.mejorRacha}). Promedio en los días con uso: ${m.promedio.aperturas} aperturas, ${m.promedio.minutos} min.`, '',
      'Módulos (30 días):', ...m.modulos.map((x) => `- ${x.modulo}: ${x.minutos} min, ${x.veces} veces`), '',
      'Por día:', ...m.dias.map((d) => `- ${d.fecha}: ${d.aperturas} aperturas, ${d.minutos} min`),
    ].join('\n')
    const r = await drive.guardarDocumento(db, `Métricas de la app · ${hoy}`, texto, 'Exportaciones')
    return { archivos: [{ titulo: `Métricas de la app · ${hoy}`, link: r.link }] }
  }
  if (que === 'validar') {
    const { exportarValidacion } = await import('./sombra.ts')
    const x = exportarValidacion(db, ahora)
    const cribado = csv([['tipo', 'ref', 'accion', 'texto', 'via', 'en'], ...x.validadas.map((v: any) => [v.tipo, v.ref, v.accion, v.texto, v.via, iso(v.en)]), ...x.cribadas.map((c: any) => [c.tipo, c.ref, c.accion, typeof c.cambios === 'string' ? c.cambios : JSON.stringify(c.cambios), 'sistema', iso(c.en)])])
    const pendiente = csv([['tipo', 'grupo', 'id', 'texto', 'detalle', 'fecha'], ...x.pendientes.map((p) => [p.tipo, p.grupo, p.id, p.texto, p.sub, iso(p.en as number | null)])])
    const archivos: Exportado[] = []
    for (const [titulo, datos] of [[`Validar · cribado · ${hoy}.csv`, cribado], [`Validar · pendiente · ${hoy}.csv`, pendiente]] as const) {
      const r = await drive.subir(db, { datos: Buffer.from('﻿' + datos, 'utf8'), nombre: titulo, mime: 'text/csv', ruta: ['Exportaciones'] })
      archivos.push({ titulo, link: r.link })
    }
    return { archivos }
  }
  if (que === 'diario') {
    const fecha = /^\d{4}-\d{2}-\d{2}$/.test(o.fecha ?? '') ? o.fecha! : hoy
    const { diarioDelDia } = await import('./diario-dia.ts')
    const d = await diarioDelDia(db, fecha)
    const r0 = d.resumen
    const hm = (ms: number) => new Date(ms).toTimeString().slice(0, 5)
    const texto = [
      `Diario del día · ${fecha}`, '',
      [`${r0.pasos} pasos`, `${r0.km} km`, r0.suenoHoras != null ? `${r0.suenoHoras} h de sueño` : null, r0.pantallaMin != null ? `${r0.pantallaMin} min de pantalla` : null, r0.animo != null ? `ánimo ${r0.animo}` : null, `${r0.llamadas} llamadas`, `${r0.fotos} fotos`].filter(Boolean).join(' · '), '',
      ...d.momentos.map((x) => `${hm(x.en)}${x.hasta ? `–${hm(x.hasta)}` : ''} ${x.icono} ${x.titulo}${x.sub ? ` — ${x.sub}` : ''}`),
    ].join('\n')
    const r = await drive.guardarDocumento(db, `Diario del día · ${fecha}`, texto, 'Diario')
    return { archivos: [{ titulo: `Diario del día · ${fecha}`, link: r.link }] }
  }
  throw new Error('Qué exportar: metricas, validar o diario')
}
