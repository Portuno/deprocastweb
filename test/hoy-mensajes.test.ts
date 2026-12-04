import { test } from 'node:test'
import assert from 'node:assert/strict'
import { abrir } from '../src/db.ts'

test('Fragua #391 · Hoy manda los mensajes que se pidan y los anteriores por páginas', async () => {
  const db = abrir(':memory:')
  const { conversacionHoy } = await import('../src/chat/index.ts')
  const { paqueteHoy, mensajesAnteriores } = await import('../src/dispositivos.ts')
  const c = conversacionHoy(db)
  const ins = db.prepare(`INSERT INTO mensajes (conversacion_id, rol, texto, en) VALUES (?, ?, ?, ?)`)
  for (let i = 0; i < 80; i++) ins.run(c.id, i % 2 ? 'asistente' : 'operador', `m${i}`, Date.now() + i)
  const corto = await paqueteHoy(db)
  assert.ok(corto.mensajes.length <= 30 && corto.hayMas)
  const largo = await paqueteHoy(db, { mensajes: 200 })
  assert.equal(largo.mensajes.length, 80)
  assert.equal(largo.hayMas, false)
  const antes = await mensajesAnteriores(db, corto.mensajes[0].id, 20)
  assert.ok(antes.mensajes.length > 0 && antes.mensajes.length <= 20)
  assert.ok(antes.mensajes.every((m) => m.id < corto.mensajes[0].id))
})
