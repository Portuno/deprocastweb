import { test } from 'node:test'
import assert from 'node:assert/strict'
import { abrir } from '../src/db.ts'
import { leerForja } from '../src/fragua.ts'
import { avisoDeForja, decidirForja, pareceSugerencia } from '../src/fragua-chat.ts'
import { GRUPOS, gruposDelMensaje, HERRAMIENTAS } from '../src/chat/herramientas.ts'

test('Fragua #351: una sugerencia a la plataforma se reconoce; un pedido de su vida, no', () => {
  assert.ok(pareceSugerencia('La app debería mostrar el saldo arriba'))
  assert.ok(pareceSugerencia('estaría bueno que el chat me avise cuando termina la forja'))
  assert.ok(pareceSugerencia('quiero que tus respuestas sean más cortas en whatsapp'))
  assert.ok(!pareceSugerencia('cambiá la reunión del jueves a las 5'))
  assert.ok(!pareceSugerencia('debería ir al médico esta semana'))
})

test('Fragua #351: la forja lista avisa con lo que cambió y los botones; la rota, sin botones', () => {
  const db = abrir(':memory:')
  const diff = 'diff --git a/src/x.ts b/src/x.ts\n--- a/src/x.ts\n+++ b/src/x.ts\n@@\n+uno\n+dos\n-tres\n'
  const id = Number(db.prepare(`INSERT INTO fragua (pedido, rama, estado, resumen, archivos, diff, creada_en) VALUES ('Que el saldo se vea arriba\ndetalle', 'fragua/1', 'lista', 'Muestra el saldo.', '["src/x.ts"]', ?, 1)`).run(diff).lastInsertRowid)
  const a = avisoDeForja(leerForja(db, id)!)
  assert.match(a.texto, /forja #\d+ \(«Que el saldo se vea arriba»\) pasó/)
  assert.match(a.texto, /src\/x\.ts \(\+2 −1\)/)
  assert.deepEqual(a.botones, [[{ texto: '✓ Aplicar', dato: `fr:a:${id}` }, { texto: '✕ Descartar', dato: `fr:x:${id}` }]])
  const rota = Number(db.prepare(`INSERT INTO fragua (pedido, rama, estado, creada_en) VALUES ('Otra', 'fragua/2', 'rota', 1)`).run().lastInsertRowid)
  const b = avisoDeForja(leerForja(db, rota)!)
  assert.equal(b.botones, undefined)
  assert.match(b.texto, /no pasa los tests/)
})

test('Fragua #351: decidir desde el chat respeta el estado de la forja', async () => {
  const db = abrir(':memory:')
  assert.match(await decidirForja(db, 'aplicar', 99), /No encuentro la forja #99/)
  const ins = (estado: string) => Number(db.prepare(`INSERT INTO fragua (pedido, rama, estado, creada_en) VALUES ('x', 'fragua/x', ?, 1)`).run(estado).lastInsertRowid)
  assert.match(await decidirForja(db, 'aplicar', ins('rota')), /no pasa los tests: no se aplica/)
  assert.match(await decidirForja(db, 'aplicar', ins('aplicada')), /ya estaba aplicada/)
  assert.match(await decidirForja(db, 'descartar', ins('descartada')), /ya estaba descartada/)
})

test('Fragua #351: aplicar y descartar forjas existen como herramientas y entran cuando nombra una forja', () => {
  for (const n of ['aplicar_forja', 'descartar_forja']) {
    assert.ok(HERRAMIENTAS.some((h) => h.nombre === n))
    assert.ok(GRUPOS.liga.includes(n))
  }
  assert.ok(gruposDelMensaje('aplicá la forja 34').includes('liga'))
  const p = HERRAMIENTAS.find((h) => h.nombre === 'proponer_mejora')!
  assert.ok(JSON.stringify(p.parametros).includes('"forjar"'))
})

test('Fragua #369: el mismo aviso no sale dos veces en 10 minutos (por clave o por texto) y la forja fallida dice por qué', async () => {
  const { mensajeDeMastropiero, crearConversacion, alDecirSolo } = await import('../src/chat/index.ts')
  const { motivoDe } = await import('../src/fragua-chat.ts')
  const db = abrir(':memory:')
  const cid = crearConversacion(db).id
  const salidas: string[] = []
  alDecirSolo((t: string) => salidas.push(t))
  const t0 = Date.now()
  assert.equal(mensajeDeMastropiero(db, cid, 'La forja #38 no salió.', {}, t0), true)
  assert.equal(mensajeDeMastropiero(db, cid, 'La forja #38 no salió.', {}, t0 + 60_000), false, 'mismo texto: no se repite')
  assert.equal(mensajeDeMastropiero(db, cid, 'Texto A', { clave: 'forja:40:fallo' }, t0), true)
  assert.equal(mensajeDeMastropiero(db, cid, 'Texto B', { clave: 'forja:40:fallo' }, t0 + 1000), false, 'misma clave: no se repite')
  db.prepare('UPDATE mensajes SET en = en - 11 * 60000').run()
  assert.equal(mensajeDeMastropiero(db, cid, 'La forja #38 no salió.', {}, t0 + 11 * 60_000), true, 'pasados los 10 minutos, sí')
  assert.equal((db.prepare(`SELECT COUNT(*) AS n FROM mensajes WHERE conversacion_id = ?`).get(cid) as any).n, 3)
  assert.equal(salidas.filter((x) => x === 'La forja #38 no salió.').length, 2)
  assert.equal(motivoDe('\n----\nno hay cambio escrito\nmás'), 'no hay cambio escrito')
  const f = Number(db.prepare(`INSERT INTO fragua (pedido, rama, estado, salida, creada_en) VALUES ('Algo', 'fragua/9', 'fallo', 'el modelo no devolvió diff', 1)`).run().lastInsertRowid)
  assert.match(avisoDeForja(leerForja(db, f)!).texto, /no salió: el modelo no devolvió diff/)
})
