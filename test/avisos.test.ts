import { test } from 'node:test'
import assert from 'node:assert/strict'
import { abrir } from '../src/db.ts'
import { alertaCallada, estadoAvisos, fijarAviso, rutinaCallada } from '../src/avisos.ts'
import { anotarCuotas, asegurarMercado, cerrarSinMovimiento, listarMercados } from '../src/mercados.ts'
import { correrRutinas } from '../src/rutinas.ts'
import { HERRAMIENTAS, NUCLEO } from '../src/chat/herramientas.ts'

const DIA = 86_400_000

test('Fragua #364: apagar un tipo de aviso calla sus rutinas y alertas; prenderlo los devuelve', () => {
  const db = abrir(':memory:')
  assert.ok(estadoAvisos(db).every((x) => !x.apagado))
  fijarAviso(db, 'mercados', true)
  assert.ok(rutinaCallada(db, 'mercados'))
  assert.ok(alertaCallada(db, 'mercado:3:Casa:sí:2026-12-02'))
  assert.ok(!rutinaCallada(db, 'jornada'))
  assert.equal(estadoAvisos(db).find((x) => x.id === 'mercados')!.apagado, true)
  fijarAviso(db, 'mercados', false)
  assert.ok(!rutinaCallada(db, 'mercados'))
  assert.throws(() => fijarAviso(db, 'cualquiera', true), /No conozco el aviso/)
  assert.ok(NUCLEO.includes('silenciar_aviso') && HERRAMIENTAS.some((h) => h.nombre === 'silenciar_aviso'))
})

test('Fragua #364: la rutina apagada corre pero no deja mensaje', async () => {
  const db = abrir(':memory:')
  db.prepare(`UPDATE rutinas SET activa = 0`).run()
  db.prepare(`UPDATE rutinas SET activa = 1, hora = '00:00', ultima_fecha = NULL WHERE id = 'mercados'`).run()
  let corrio = 0
  fijarAviso(db, 'mercados', true)
  const r = await correrRutinas(db, Date.now(), { mercados: async () => { corrio++; return '📊 informe' } })
  assert.equal(corrio, 1)
  assert.equal(r[0].mensaje, null)
  assert.equal((db.prepare(`SELECT COUNT(*) AS n FROM mensajes WHERE texto = '📊 informe'`).get() as any).n, 0)
})

test('Fragua #365: un mercado sin cuotas nuevas en 4 días se cierra solo el día de su última cuota', () => {
  const db = abrir(':memory:')
  const ahora = Date.parse('2026-12-02T12:00:00Z')
  const viejo = asegurarMercado(db, { evento: 'Elección', nombre: 'Gana A' }, ahora - 10 * DIA)
  anotarCuotas(db, { mercado: viejo.id, casa: 'Casa1', cuotas: [{ resultado: 'sí', cuota: 1.5 }] }, ahora - 6 * DIA)
  const vivo = asegurarMercado(db, { evento: 'Final', nombre: 'Gana B' }, ahora - 10 * DIA)
  anotarCuotas(db, { mercado: vivo.id, casa: 'Casa1', cuotas: [{ resultado: 'sí', cuota: 2 }] }, ahora - DIA)
  assert.equal(cerrarSinMovimiento(db, ahora), 1)
  const ms = listarMercados(db)
  assert.ok(ms.find((m) => m.id === viejo.id)!.cierra! < '2026-11-30')
  assert.equal(ms.find((m) => m.id === vivo.id)!.cierra, null)
})

test('Fragua #362: una side quest de un evento que ya pasó no se avisa', async () => {
  const { anotarSideQuest, sideQuestsRelevantes, fechasDelTexto } = await import('../src/misiones.ts')
  const db = abrir(':memory:')
  const ahora = Date.parse('2026-12-02T12:00:00Z')
  anotarSideQuest(db, { titulo: 'Ir a la Build Night del 19/11', disparador: { lugar: 'Barraca' } }, ahora)
  anotarSideQuest(db, { titulo: 'Pasar por la ferretería', disparador: { lugar: 'Barraca' } }, ahora)
  anotarSideQuest(db, { titulo: 'Charla en el auditorio', disparador: { lugar: 'Barraca' }, vence: '2026-11-30' }, ahora)
  const xs = sideQuestsRelevantes(db, 'mañana paso por Barraca', ahora)
  assert.deepEqual(xs.map((m) => m.titulo), ['Pasar por la ferretería'])
  assert.deepEqual(fechasDelTexto('el 19 de noviembre y el 2026-12-13, o 5/1/2027', ahora), ['2026-12-13', '2027-01-05', '2026-11-19'])
})
