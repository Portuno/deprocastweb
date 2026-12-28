import { test } from 'node:test'
import assert from 'node:assert/strict'
import { abrir, type Db } from '../src/db.ts'
import { buscar, insertar } from '../src/corpus.ts'
import { crearConversacion, mensajes, ultimoMensajeId } from '../src/chat/index.ts'
import { _probarResumen, armarHistorial, leerDesde, pesoTotal, TOPE_DURO, TOPE_RESUMEN } from '../src/chat/historial.ts'
import { medirPaso } from '../src/autocritica.ts'
import { esperandoRed } from '../src/espera-red.ts'
import { _probarLectura, leerImagen, lecturaComoTexto } from '../src/lectura-imagen.ts'
import { cortar } from '../src/texto.ts'
import { ABIERTA_MS, _probarLlamadas, empezarLlamada, terminarLlamada } from '../src/llamadas-vivo.ts'
import { informeMarkdown } from '../src/llamada-informe.ts'
import { hacerDestilado, siguienteDestilado } from '../src/reproceso.ts'
import { _probarTakeout } from '../src/takeout/nube.ts'

const dormir = (ms: number) => new Promise<void>((ok) => setTimeout(ok, ms))

// ─── #388: lo que trababa ───────────────────────────────────────────────

test('#388 la búsqueda ordena igual que antes, con el índice que no lee los textos', () => {
  const db = abrir(':memory:')
  for (let i = 0; i < 60; i++) {
    const id = insertar(db, { fuente: 'operador', titulo: i % 5 ? `Nota ${i}` : `Faro ${i}`, nivel: i % 4 ? 'propia' : 'investigacion', origenId: `b:${i}`, contenido: `${'faro '.repeat(1 + (i % 7))} texto ${'relleno '.repeat(i)}` })!
    db.prepare('UPDATE corpus SET estado = ?, peso = ? WHERE id = ?').run(i % 3 ? 'disponible' : 'crudo', i % 9 === 0 ? 0 : i % 6, id)
  }
  const antes = (db.prepare(`SELECT c.* FROM corpus_fts JOIN corpus c ON c.id = corpus_fts.rowid WHERE corpus_fts MATCH ? AND c.estado != 'retirada'
    ORDER BY c.nivel = 'generada', c.peso IS 0, c.estado = 'disponible' DESC, bm25(corpus_fts, 3.0, 1.0, 2.0, 1.0) - COALESCE(c.peso, 0) * 0.15 LIMIT 30`).all('"faro"*') as { id: number }[]).slice(0, 10).map((r) => r.id)
  assert.deepEqual(buscar(db, 'faro', 10).map((p) => p.id), antes)
  const plan = (db.prepare(`EXPLAIN QUERY PLAN SELECT c.id FROM corpus_fts CROSS JOIN corpus c INDEXED BY corpus_orden ON c.id = corpus_fts.rowid WHERE corpus_fts MATCH ? ORDER BY c.nivel, c.peso, c.estado`).all('"faro"*') as { detail: string }[]).map((r) => r.detail).join(' | ')
  assert.match(plan, /COVERING INDEX corpus_orden/)
})

function charlaLarga(db: Db, turnos: number) {
  const c = crearConversacion(db)
  const ins = db.prepare('INSERT INTO mensajes (conversacion_id, rol, texto, en) VALUES (?, ?, ?, ?)')
  db.exec('BEGIN')
  for (let i = 0; i < turnos; i++) { ins.run(c.id, 'operador', `pregunta ${i} ${'a'.repeat(300)}`, i); ins.run(c.id, 'asistente', `respuesta ${i} ${'b'.repeat(500)}`, i) }
  db.exec('COMMIT')
  return c.id
}

test('#388 una charla de miles de mensajes se arma sin trabar, el resumen entra en un pedido y lo resumido no se vuelve a leer', async () => {
  const db = abrir(':memory:')
  const cid = charlaLarga(db, 4000)
  let largo = 0
  _probarResumen(async (_db, _previo, texto) => { largo = texto.length; assert.match(texto, /^\[Lo anterior a esto es más viejo/); return 'Objetivo: seguir' })
  const t0 = performance.now()
  const h = await armarHistorial(db, mensajes(db, cid), { cid, esperarResumen: false })
  assert.ok(performance.now() - t0 < 1000, `tardó ${Math.round(performance.now() - t0)} ms`)
  assert.ok(pesoTotal(h) <= TOPE_DURO)
  assert.match(String(h.at(-1)!.content), /respuesta 3999/)
  await dormir(20)
  assert.ok(largo > 0 && largo <= TOPE_RESUMEN + 200, `${largo}`)
  const desde = leerDesde(db, cid)
  assert.ok(desde > 0)
  const queda = mensajes(db, cid, desde)
  assert.ok(queda.length < 200, `${queda.length} mensajes`)
  const h2 = await armarHistorial(db, queda, { cid, esperarResumen: false })
  assert.match(String(h2[0].content), /Objetivo: seguir/)
  assert.deepEqual(h2, await armarHistorial(db, mensajes(db, cid), { cid, esperarResumen: false }), 'leer solo lo que falta da lo mismo que leer todo')
  assert.equal(ultimoMensajeId(db, cid), mensajes(db, cid).at(-1)!.id)
})

// ─── #499: el destilado ─────────────────────────────────────────────────

test('#499 la parte propia del destilado, con 55.000 piezas en la cola, no llega a 5 s', async () => {
  const db = abrir(':memory:')
  db.exec(`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 55000)
    INSERT INTO corpus (fuente, nivel, titulo, contenido, estado, fecha, origen_id, creado_en) SELECT 'operador', 'propia', 'Pieza ' || i, 'Texto de la pieza ' || i || ' sobre el faro', 'disponible', '2026-0' || (1 + i % 9) || '-10', 'd:' || i, i FROM n`)
  db.exec(`INSERT INTO takeout_destilado (pieza_id, lote, prioridad, estado) SELECT id, 'reproceso', id % 6, 'pendiente' FROM corpus`)
  _probarTakeout({ destilar: async () => ({ titulo: 'x', resumen: 'Un resumen', proyectos: [], personas: [], ideas: [], decisiones: [], abierto: [], temas: [], lugares: [], eventos: [] }) })
  const t0 = performance.now()
  assert.ok(siguienteDestilado(db))
  for (let i = 0; i < 5; i++) assert.equal(await hacerDestilado(db), true)
  const ms = performance.now() - t0
  assert.ok(ms < 5000, `tardó ${Math.round(ms)} ms`)
  assert.equal((db.prepare(`SELECT COUNT(*) AS n FROM takeout_destilado WHERE estado = 'hecho'`).get() as { n: number }).n, 5)
})

test('#499 lo que se espera al modelo no cuenta como lentitud del paso; lo propio, sí', async () => {
  const db = abrir(':memory:')
  const lentos = () => (db.prepare(`SELECT texto FROM errores WHERE origen = 'lento'`).all() as { texto: string }[]).map((r) => r.texto)
  // Dos esperas a la vez: cuentan una sola vez.
  await medirPaso(db, 'reproceso:destilado', async () => { await Promise.all([esperandoRed(() => dormir(150)), esperandoRed(() => dormir(150))]) }, 80)
  assert.deepEqual(lentos(), [])
  await medirPaso(db, 'reproceso:pasajes', async () => { await esperandoRed(() => dormir(20)); await dormir(150) }, 80)
  assert.equal(lentos().length, 1)
  assert.match(lentos()[0], /^paso reproceso:pasajes tardó 1\d\d ms/)
})

// ─── #506: la foto leída hasta el final ─────────────────────────────────

const PESTANAS = Array.from({ length: 40 }, (_, i) => `Pestaña número ${i + 1}`)
test('#506 una captura con mucho texto: si el modelo avisa que no llegó, sigue desde ahí y queda hasta la última pestaña', async () => {
  const db = abrir(':memory:')
  const pedidos: string[] = []
  const parte = (desde: number, hasta: number) => JSON.stringify({ clase: 'lista', titulo: 'Pestañas', descripcion: 'El navegador.', texto: PESTANAS.slice(desde, hasta).join('\n'), grupos: [{ nombre: 'Pestañas', items: PESTANAS.slice(desde, hasta) }], ilegible: [], completa: hasta >= PESTANAS.length })
  _probarLectura(async (_db, _img, _m, pedido) => { pedidos.push(pedido ?? ''); return { texto: pedidos.length === 1 ? parte(0, 15) : pedidos.length === 2 ? parte(14, 30) : parte(30, 40), modelo: 'm', tokens: 1 } })
  const l = await leerImagen(db, { datos: Buffer.from('a'), mime: 'image/png' })
  assert.equal(pedidos.length, 3)
  assert.match(pedidos[1], /Pestaña número 15/, 'se le dice hasta dónde llegó')
  assert.deepEqual(l.grupos, [{ nombre: 'Pestañas', items: PESTANAS }], 'sin repetir el empalme')
  assert.equal(l.texto, PESTANAS.join('\n'))
  assert.match(lecturaComoTexto(l), /Pestaña número 40/)
})

test('#506 una descripción larga queda entera; un JSON a medias no se guarda como si fuera el texto', async () => {
  const db = abrir(':memory:')
  const descripcion = `Un navegador con estas pestañas: ${PESTANAS.join(' · ')}`
  _probarLectura(async () => ({ texto: JSON.stringify({ clase: 'foto', titulo: 'x', descripcion, texto: '', grupos: [], ilegible: [], completa: true }), modelo: 'm', tokens: 1 }))
  assert.equal((await leerImagen(db, { datos: Buffer.from('b'), mime: 'image/png' })).descripcion, descripcion, 'antes se cortaba en 600')
  let n = 0
  _probarLectura(async () => ({ texto: ++n === 1 ? '{"clase": "lista", "titulo": "Pest' : JSON.stringify({ clase: 'lista', titulo: 'Pestañas', texto: PESTANAS.join('\n'), completa: true }), modelo: 'm', tokens: 1 }))
  const l = await leerImagen(db, { datos: Buffer.from('c'), mime: 'image/png' })
  assert.equal(n, 2)
  assert.match(l.texto, /Pestaña número 40$/)
  assert.equal(cortar('Whats · (1) Gmail · Drive', 14), 'Whats · (1) […sigue]')
})

// ─── #493: la llamada ───────────────────────────────────────────────────

test('#493 la llamada guarda cómo anduvo el canal, lo dice en el informe y lo deja entre los errores', async () => {
  const db = abrir(':memory:')
  _probarLlamadas({ alChat: async () => {} })
  const T = Date.UTC(2026, 11, 26, 22, 15)
  const l = empezarLlamada(db, null, 'mastropiero', T)
  await terminarLlamada(db, l.id, T + 300_000, { turnos: [], eventos: [{ en: T + 60_000, que: 'silencio', detalle: 'Gemini no contestó en 7 s' }, { en: T + 70_000, que: 'reconexion', detalle: 'no contestaba' }, { en: T + 72_000, que: 'volvio', detalle: 'la llamada siguió' }, { en: 1, que: 'raro', detalle: 'x' }] })
  const ev = JSON.parse((db.prepare('SELECT eventos FROM llamadas_vivo WHERE id = ?').get(l.id) as { eventos: string }).eventos)
  assert.deepEqual(ev.map((e: any) => e.que), ['silencio', 'reconexion', 'volvio'])
  const f = db.prepare(`SELECT texto, codigo, recuperado FROM errores WHERE origen = 'llamada'`).get() as any
  assert.match(f.texto, /se trabó 2 veces/)
  assert.equal(f.recuperado, 1)
  assert.match(informeMarkdown({ id: 1, agente: 'mastropiero', inicio: T, fin: T + 300_000, cortes: 0, eventos: ev }, []), /- Se trabó: .*no contestaba/)
})

test('#493 una llamada que nunca se cerró no se sigue al otro día', () => {
  const db = abrir(':memory:')
  const T = Date.UTC(2026, 11, 26, 22, 15)
  const a = empezarLlamada(db, null, 'mastropiero', T)
  assert.equal(empezarLlamada(db, null, 'mastropiero', T + 60_000).id, a.id, 'recién abierta: es la misma')
  const b = empezarLlamada(db, null, 'mastropiero', T + ABIERTA_MS + 1)
  assert.notEqual(b.id, a.id)
  assert.equal(b.retomada, false)
})
