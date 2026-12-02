import { test } from 'node:test'
import assert from 'node:assert/strict'
import { abrir } from '../src/db.ts'
import { cambiarPrivacidad, notaEnLugar, notasCerca, privacidadParaTelefono } from '../src/notas-lugar.ts'
import { buscarPorLugar } from '../src/territorio.ts'
import { guardarLugar } from '../src/territorio.ts'
import { rutaDe } from '../src/contrato-dispositivo.ts'

test('Mobile 2.19 · una nota atada a un lugar sale por el punto y por el nombre del lugar', async () => {
  const db = abrir(':memory:')
  const en = new Date('2026-12-02T12:00:00').getTime()
  await guardarLugar(db, { nombre: 'Xàtiva', lat: 38.99, lon: -0.52 })
  const n = notaEnLugar(db, { texto: 'El castillo cierra a las 18', lat: 38.9905, lon: -0.5203, en, lugar: 'Xàtiva' }, en + 1000)
  assert.match(n.titulo, /^Nota en Xàtiva · El castillo/)
  assert.throws(() => notaEnLugar(db, { texto: '', lat: 1, lon: 1 }), /vacía/)
  assert.throws(() => notaEnLugar(db, { texto: 'x' }), /lugar/)
  const cerca = notasCerca(db, 38.99, -0.52)
  assert.equal(cerca.length, 1)
  assert.equal(cerca[0].texto, 'El castillo cierra a las 18')
  assert.equal(notasCerca(db, 39.5, -0.4).length, 0)
  const r = await buscarPorLugar(db, 'xativa')
  assert.equal(r.piezas[0]?.id, n.id)
})

test('Mobile 2.19 · las zonas privadas se ven, se suman y se sacan', () => {
  const db = abrir(':memory:')
  assert.deepEqual(privacidadParaTelefono(db).zonas, [])
  cambiarPrivacidad(db, { que: 'zona', nombre: 'Casa', lat: 39.4, lon: -0.4, radio: 150 })
  assert.deepEqual(privacidadParaTelefono(db).zonas, [{ nombre: 'Casa', lat: 39.4, lon: -0.4, radio: 150 }])
  assert.equal(cambiarPrivacidad(db, { que: 'quitar_zona', nombre: 'casa' }).zonas.length, 0)
  assert.throws(() => cambiarPrivacidad(db, { que: 'otra' }))
  for (const [r, m] of [['nota', 'POST'], ['notas', 'GET'], ['privacidad', 'GET'], ['privacidad', 'POST']]) assert.equal(rutaDe(r, m)?.ruta, r)
})
