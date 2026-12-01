import { test } from 'node:test'
import assert from 'node:assert/strict'
import { abrir } from '../src/db.ts'
import { tableroParaTelefono } from '../src/tablero-telefono.ts'

test('Mobile 2.13 · el tablero del teléfono sale aunque no haya nada conectado', async () => {
  const db = abrir(':memory:')
  const r = await tableroParaTelefono(db, Date.parse('2026-12-01T10:00:00'))
  assert.deepEqual(r.correo, { noLeidos: 0, conectado: false })
  assert.deepEqual(r.agenda.hoy, [])
  assert.equal(r.agenda.proximo, null)
  const google = r.conexiones.find((c) => c.id === 'google')
  assert.equal(google?.ok, false)
  assert.ok(r.conexiones.some((c) => c.id === 'calendario'))
  // Sin Google conectado no aparece Gmail (no hay nada que sincronizar).
  assert.ok(!r.conexiones.some((c) => c.id === 'gmail'))
})
