import { test } from 'node:test'
import assert from 'node:assert/strict'
import { abrir } from '../src/db.ts'
import { rutaDe } from '../src/contrato-dispositivo.ts'
import { correoParaTelefono, mailParaTelefono, musicaParaTelefono } from '../src/modulos-telefono.ts'
import { guardarEscuchas } from '../src/musica.ts'

test('Mobile 2.14 · el contrato atiende los ids de Gmail (texto) en correo/:mail', () => {
  assert.equal(rutaDe('correo/18c2f0a9b7', 'GET')?.ruta, 'correo/:mail')
  assert.equal(rutaDe('correo/18c2f0a9b7/borrador', 'POST')?.ruta, 'correo/:mail/borrador')
  assert.equal(rutaDe('calendario', 'POST')?.ruta, 'calendario')
  assert.equal(rutaDe('musica', 'GET')?.ruta, 'musica')
})

test('Mobile 2.14 · correo: la bandeja con lo que pide respuesta primero y un mail con su hilo', async () => {
  const db = abrir(':memory:')
  const ahora = Date.now()
  const poner = db.prepare(`INSERT INTO correos (id, hilo, de, para, asunto, fecha, etiquetas, extracto, cuerpo, leido, suyo, ruido) VALUES (?, ?, ?, ?, ?, ?, '["INBOX"]', ?, ?, ?, ?, 0)`)
  poner.run('a1', 'h1', 'Ana <ana@x.com>', 'yo@x.com', 'Presupuesto', ahora - 3_600_000, 'Me pasás el presupuesto?', 'Me pasás el presupuesto?', 0, 0)
  poner.run('a2', 'h1', 'yo@x.com', 'ana@x.com', 'Re: Presupuesto', ahora - 1_000_000, 'Va', 'Va mañana', 1, 1)
  db.prepare(`UPDATE correos SET triaje = ? WHERE id = 'a1'`).run(JSON.stringify({ pide_respuesta: true, urgencia: 'alta', resumen: 'Pide el presupuesto', accion: 'responder' }))
  const r = await correoParaTelefono(db, { filtro: 'todo' })
  assert.equal(r.correos[0].id, 'a1')
  assert.equal(r.correos[0].urgencia, 'alta')
  const m = await mailParaTelefono(db, 'a1')
  assert.equal(m?.asunto, 'Presupuesto')
  assert.deepEqual(m?.hilo.map((x) => x.de), ['Vos'])
  assert.equal(await mailParaTelefono(db, 'nada'), null)
})

test('Mobile 2.14 · música: las últimas 24 horas y la semana', async () => {
  const db = abrir(':memory:')
  const hace = (h: number) => new Date(Date.now() - h * 3_600_000).toISOString().slice(0, 16).replace('T', ' ')
  guardarEscuchas(db, [
    { en: hace(1), artista: 'Spinetta', tema: 'Muchacha', album: null, ms: 200_000, fuente: 'telefono' },
    { en: hace(30), artista: 'Spinetta', tema: 'Seguir viviendo sin tu amor', album: null, ms: 180_000, fuente: 'telefono' },
    { en: hace(400), artista: 'Charly', tema: 'Rezo por vos', album: null, ms: 240_000, fuente: 'spotify' },
  ])
  const r = await musicaParaTelefono(db)
  assert.deepEqual(r.hoy.map((x) => x.tema), ['Muchacha'])
  assert.equal(r.semana.escuchas, 2)
  assert.equal(r.semana.artistas[0].nombre, 'Spinetta')
  assert.ok(r.gusto)
})
