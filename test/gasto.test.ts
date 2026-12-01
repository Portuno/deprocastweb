import { test } from 'node:test'
import assert from 'node:assert/strict'
import { abrir } from '../src/db.ts'
import * as g from '../src/gasto.ts'
import { _probar, cadenaPara, M, nanChat } from '../src/nan.ts'
import { frenoDeAuto } from '../src/casa.ts'

process.env.NAN_API_KEY = 'test'

const llamada = (db: any, x: { agente: string; clase?: string; creditos: number; en: number; modelo?: string; cache?: number | null; fondo?: number }) =>
  db.prepare(`INSERT INTO llamadas (motor, modelo, clase, agente_id, tokens_in, tokens_out, latencia_ms, status, en, fondo, tokens_cache, creditos) VALUES ('nan', ?, ?, ?, 1000, 100, 5, 200, ?, ?, ?, ?)`)
    .run(x.modelo ?? M.deepseek, x.clase ?? 'mastropiero', x.agente, x.en, x.fondo ?? 0, x.cache ?? null, x.creditos)

test('gasto · cada llamada en su categoría', () => {
  assert.equal(g.categoriaDe({ clase: 'mastropiero', agenteId: 'mastropiero' }), 'chat')
  assert.equal(g.categoriaDe({ clase: 'mastropiero', agenteId: 'mastropiero', fondo: 1 }), 'fondo', 'una rutina que habla como Mastropiero')
  assert.equal(g.categoriaDe({ clase: 'clasificador', agenteId: 'CLA-0009' }), 'liga')
  assert.equal(g.categoriaDe({ modelo: 'whisper', clase: 'diario', agenteId: 'mastropiero' }), 'directo')
  assert.equal(g.categoriaDe({ clase: 'mastropiero', agenteId: 'lectura-imagen' }), 'directo')
  assert.equal(g.categoriaDe({ clase: 'mastropiero', agenteId: 'taller' }), 'taller')
  assert.equal(g.categoriaDe({ modelo: 'kokoro', agenteId: 'x' }), 'taller')
  assert.equal(g.categoriaDe({ clase: 'mastropiero', agenteId: 'reproceso-rerank' }), 'fondo')
  assert.equal(g.categoriaDe({ clase: 'mastropiero', agenteId: 'escriba' }), 'fondo')
})

test('gasto · la pausa frena antes de gastar; con fecha vence sola; potente pone el modelo más capaz primero; la liga no corre', async () => {
  const db = abrir(':memory:')
  const T = Date.now()
  let pedidos = 0
  _probar(async () => { pedidos++; return { status: 200, body: '', json: { choices: [{ message: { content: 'hola' } }], usage: { prompt_tokens: 10, completion_tokens: 2 } } } })
  g.fijarModo(db, 'chat', 'pausa', { hasta: T + 3_600_000 })
  await assert.rejects(nanChat({ db, clase: 'mastropiero', agenteId: 'mastropiero' }, { mensajes: [{ role: 'user', content: 'hola' }], temperatura: 0, maxTokens: 10, json: false }), (e: any) => e instanceof g.EnPausa && /Chat está en pausa hasta las/.test(e.message))
  assert.equal(pedidos, 0, 'el pedido no salió')
  assert.equal(g.modoDe(db, 'chat', T + 2 * 3_600_000), 'normal', 'con fecha: vence sola')
  g.fijarModo(db, 'chat', 'normal')
  assert.equal((await nanChat({ db, clase: 'mastropiero', agenteId: 'mastropiero' }, { mensajes: [{ role: 'user', content: 'hola' }], temperatura: 0, maxTokens: 10, json: false })).texto, 'hola')

  // «Todo» pausa todo menos el chat.
  const m = g.fijarModo(db, 'todo', 'pausa')
  assert.deepEqual(Object.entries(m).filter(([, x]) => x.modo === 'pausa').map(([c]) => c).sort(), ['directo', 'fondo', 'liga', 'taller'])
  assert.match(frenoDeAuto(db, true) ?? '', /La liga está en pausa/)
  g.fijarModo(db, 'todo', 'normal')

  // Potente: el modelo más capaz primero (y no se repite detrás).
  assert.notEqual(cadenaPara({ db, clase: 'mastropiero', agenteId: 'mastropiero' })[0], M.pro)
  g.fijarModo(db, 'chat', 'potente')
  const c = cadenaPara({ db, clase: 'mastropiero', agenteId: 'mastropiero' })
  assert.equal(c[0], M.pro)
  assert.equal(c.filter((x) => x === M.pro).length, 1)
  assert.equal(cadenaPara({ db, clase: 'clasificador', agenteId: 'CLA-0001' })[0] === M.pro, false, 'solo esa categoría')
})

test('gasto · el saldo del mes, el ritmo, qué día se acaba, los avisos y la autopausa (que el mes siguiente se levanta sola)', () => {
  const db = abrir(':memory:')
  const T = new Date(2026, 11, 10, 12).getTime() // 10/12
  // 300 créditos por día desde el 8: a 7000 de saldo y 2700 gastados, se acaba antes de fin de mes.
  for (let d = 1; d <= 10; d++) llamada(db, { agente: 'CLA-0009', clase: 'clasificador', creditos: d >= 8 ? 300 : 150, en: new Date(2026, 11, d, 10).getTime() })
  assert.equal(g.saldoDelMes(db, T).limite, null, 'sin saldo fijado no hay proyección')
  g.fijarAjustesGasto(db, { limite: 7000, autopausa: 90 })
  const s = g.saldoDelMes(db, T)
  assert.equal(s.gastado, 7 * 150 + 3 * 300)
  assert.equal(s.pct, Math.round((1950 / 7000) * 100))
  assert.equal(s.alcanza, false)
  assert.ok(s.seAcaba! < '2026-12-31', `se acaba el ${s.seAcaba}`)
  assert.throws(() => g.fijarAjustesGasto(db, { autopausa: 50 }), /80, 90 o 95/)

  // Avisa el ritmo (una vez por día); al 50 %, el umbral.
  let r = g.revisarSaldo(db, T)
  assert.ok(r.avisos.some((a) => /a este ritmo .* el saldo se acaba el/.test(a)))
  assert.equal(g.revisarSaldo(db, T + 60_000).avisos.length, 0, 'no se repite el mismo día')
  for (let i = 0; i < 6; i++) llamada(db, { agente: 'EXT-0001', clase: 'extractor', creditos: 1000, en: T + i })
  r = g.revisarSaldo(db, T + 3_600_000)
  assert.ok(r.avisos.some((a) => /Gasto de IA: 1\d\d % del mes|Gasto de IA: 9\d % del mes/.test(a)), r.avisos.join(' | '))
  // Pasó el 90: la autopausa frena todo menos el chat.
  assert.equal(r.pausado, true)
  assert.ok(r.avisos.some((a) => /Llegó al 90 % del saldo: pausé .* El chat sigue/.test(a)))
  assert.equal(g.modoDe(db, 'liga', T + 3_600_000), 'pausa')
  assert.equal(g.modoDe(db, 'chat', T + 3_600_000), 'normal')
  // El mes que viene, se levanta sola.
  assert.equal(g.modoDe(db, 'liga', new Date(2027, 0, 2).getTime()), 'normal')
})

test('gasto · el panel: hoy, por categoría con su modo, las 24 horas, los usos y las últimas llamadas', () => {
  const db = abrir(':memory:')
  const T = Date.now()
  llamada(db, { agente: 'mastropiero', creditos: 2, en: T - 60_000, cache: 900 })
  llamada(db, { agente: 'CLA-0009', clase: 'clasificador', creditos: 5, en: T - 120_000 })
  llamada(db, { agente: 'escriba', creditos: 1, en: T - 3 * 3_600_000, fondo: 1 })
  db.prepare(`INSERT INTO llamadas (motor, modelo, clase, agente_id, tokens_in, tokens_out, latencia_ms, status, en) VALUES ('gemini', 'gemini-2.5-flash', 'mastropiero', 'youtube', 5000, 300, 0, 200, ?)`).run(T)
  g.fijarModo(db, 'liga', 'pausa')
  const p = g.panelDeGasto(db, { ahora: T })
  assert.equal(p.hoy.creditos, 8)
  assert.equal(p.hoy.cachePct, 90, 'la caché, sobre las llamadas que la anotan')
  const cat = (id: string) => p.categorias.find((c) => c.id === id)!
  assert.equal(cat('chat').creditosHoy, 2)
  assert.equal(cat('liga').creditosHoy, 5)
  assert.equal(cat('liga').modo, 'pausa')
  assert.equal(cat('fondo').creditosHoy, 1)
  assert.equal(p.horas.length, 24)
  assert.equal(p.horas.reduce((s, h) => s + h.creditos, 0), 8)
  assert.equal(p.usos[0].uso, 'CLA-0009')
  assert.deepEqual(p.otros, [{ proveedor: 'gemini', usos: 1, tokens: 5300 }])
  assert.equal(p.ultimas[0].motor, 'gemini')
  assert.equal(p.ultimas.length, 4)
  assert.ok(g.panelDeGasto(db, { ahora: T, categoria: 'liga' }).ultimas.every((x) => x.categoria === 'liga'))
})
