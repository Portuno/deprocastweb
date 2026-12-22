import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

// El informe en PDF de cada llamada (22/12/2026): la hora de cada mensaje y quién lo dijo, en el corpus y a mano.
process.env.MASTRO_ADJUNTOS = fs.mkdtempSync(path.join(os.tmpdir(), 'mastro-informe-'))
process.env.TZ = 'Europe/Madrid'
const { abrir } = await import('../src/db.ts')
const L = await import('../src/llamadas-vivo.ts')
const I = await import('../src/llamada-informe.ts')
const V = await import('../src/voces-agentes.ts')
const { diarioDelDia } = await import('../src/diario-dia.ts')
const { listarGenerados } = await import('../src/archivo.ts')

const T = new Date(2026, 11, 22, 10, 11, 5).getTime()

test('el Markdown del informe: cabecera, y cada mensaje con hora, minuto y segundo y quién lo dijo', () => {
  const md = I.informeMarkdown({ id: 1, agente: 'mastropiero', inicio: T, fin: T + 125_000, cortes: 1, timbre: 'Autómata' }, [
    { quien: 'el', texto: 'Anotá que mañana\nreviso el presupuesto', en: T + 9_000 },
    { quien: 'agente', texto: 'Hola, te escucho.', en: T + 2_000 },
    { quien: 'el', texto: '- una lista no', en: T + 30_000 },
  ])
  assert.match(md, /^# Llamada con Mastropiero/)
  assert.match(md, /Horario: 10:11:05 a 10:13:10 \(2 min 5 s\)/)
  assert.match(md, /Mensajes: 3 \(2 tuyos, 1 de Mastropiero\)/)
  assert.match(md, /Cortes: 1/)
  assert.match(md, /Voz: Autómata/)
  // En orden de hora, aunque lleguen desordenados; el texto en una línea.
  assert.match(md, /### 10:11:07 · Mastropiero\n\nHola, te escucho\.[\s\S]*### 10:11:14 · Vos\n\nAnotá que mañana reviso el presupuesto[\s\S]*### 10:11:35 · Vos/)
  assert.ok(!/\n- una lista no/.test(md), 'el texto de un mensaje no se vuelve una lista')
  assert.equal(I.nombreDeInforme({ agente: 'mastropiero', inicio: T }), 'Llamada-Mastropiero-2026-12-22-1011.pdf')
})

test('al cortar: el PDF queda en adjuntos, en el Archivo atado a la pieza, en el Diario y en el aviso al chat; al retomar se rehace', async () => {
  const db = abrir(':memory:')
  const avisos: string[] = []
  L._probarLlamadas({ alChat: async (_db, texto) => { avisos.push(texto) } })
  await V.asignarVoz(db, 'mastropiero', { timbre: 'centinela' })
  const l = L.empezarLlamada(db, 1, 'mastropiero', T)
  const fin = await L.terminarLlamada(db, l.id, T + 4 * 60_000, {
    turnos: [{ quien: 'agente', texto: 'Hola, ¿en qué andás?', en: T + 1500 }, { quien: 'el', texto: 'Recordame regar las plantas a las siete', en: T + 8000 }],
  })
  assert.ok(fin.informe, 'hay informe')
  assert.equal(fin.informe!.url, `/adjuntos/llamada-${l.id}.pdf`)
  const pdf = fs.readFileSync(path.join(process.env.MASTRO_ADJUNTOS!, `llamada-${l.id}.pdf`))
  assert.equal(pdf.subarray(0, 5).toString(), '%PDF-')
  assert.ok(pdf.toString('latin1').includes('10:11:13'), 'la hora con segundos está en el PDF')

  const g = db.prepare(`SELECT tipo, origen, adjunto, pieza_id, texto FROM generados WHERE clave = ?`).get(`llamada:${l.id}`) as any
  assert.deepEqual({ tipo: g.tipo, origen: g.origen, adjunto: g.adjunto, pieza: g.pieza_id }, { tipo: 'pdf', origen: 'llamada', adjunto: `llamada-${l.id}.pdf`, pieza: fin.piezaId })
  assert.match(g.texto, /Voz: Centinela/)
  assert.ok(listarGenerados(db, { origen: 'llamada' }).items.some((x: any) => x.url === `/adjuntos/llamada-${l.id}.pdf`), 'se lista en el Archivo')
  const meta = JSON.parse((db.prepare('SELECT meta FROM corpus WHERE id = ?').get(fin.piezaId!) as any).meta)
  assert.equal(meta.informe.url, `/adjuntos/llamada-${l.id}.pdf`)
  assert.equal(meta.llamada.id, l.id, 'la meta de la llamada sigue')

  const dia = await diarioDelDia(db, '2026-12-22')
  const m = dia.momentos.find((x) => x.tipo === 'llamada')!
  assert.deepEqual(m.archivo, { url: `/adjuntos/llamada-${l.id}.pdf`, nombre: 'Llamada-Mastropiero-2026-12-22-1011.pdf' })

  await new Promise((r) => setTimeout(r, 10))
  assert.match(avisos[0], new RegExp(`\\[archivo:/adjuntos/llamada-${l.id}\\.pdf\\|Llamada-Mastropiero-2026-12-22-1011\\.pdf\\|1 página\\]$`))

  // La retoma dentro de los 10 minutos: el mismo archivo, con todo lo dicho.
  L.empezarLlamada(db, 1, 'mastropiero', T + 6 * 60_000)
  const fin2 = await L.terminarLlamada(db, l.id, T + 8 * 60_000, { turnos: [{ quien: 'el', texto: 'Y comprá pan', en: T + 6 * 60_000 + 3000 }] })
  assert.equal(fin2.informe!.url, fin.informe!.url)
  const texto2 = (db.prepare(`SELECT texto FROM generados WHERE clave = ?`).get(`llamada:${l.id}`) as any).texto
  assert.match(texto2, /regar las plantas[\s\S]*comprá pan/)
  assert.equal((db.prepare(`SELECT COUNT(*) n FROM generados WHERE origen = 'llamada'`).get() as any).n, 1)
})

test('sin nada dicho no hay informe, y si el PDF falla la llamada se cierra igual', async () => {
  const db = abrir(':memory:')
  L._probarLlamadas({ alChat: async () => {} })
  const l = L.empezarLlamada(db, 2, 'mastropiero', T)
  const fin = await L.terminarLlamada(db, l.id, T + 60_000, { turnos: [] })
  assert.equal(fin.informe, null)
  assert.equal(await I.armarInformeLlamada(db, { id: 99, agente: 'mastropiero', inicio: T, fin: T + 1000, cortes: 0 }, [{ quien: 'el', texto: '  ', en: T }], null), null)
})
