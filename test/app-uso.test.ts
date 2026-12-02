import { test } from 'node:test'
import assert from 'node:assert/strict'
import { abrir } from '../src/db.ts'
import { metricasApp, recibirUsoApp } from '../src/app-uso.ts'
import { rutaDe } from '../src/contrato-dispositivo.ts'

const DIA = 86_400_000

test('Mobile 2.16 · métricas de la app: aperturas, minutos por módulo y la racha', () => {
  const db = abrir(':memory:')
  const ahora = new Date('2026-12-02T20:00:00').getTime()
  const a = (dias: number, h: number) => new Date('2026-12-02T00:00:00').getTime() - dias * DIA + h * 3_600_000
  // Hoy, ayer y anteayer (racha 3); el 25/11 suelto.
  const r = recibirUsoApp(db, 1, {
    aperturas: [a(0, 9), a(0, 13), a(1, 10), a(2, 11), ahora - 7 * DIA],
    tramos: [{ modulo: 'hoy', desde: a(0, 9), hasta: a(0, 9) + 10 * 60_000 }, { modulo: 'validar', desde: a(0, 13), hasta: a(0, 13) + 5 * 60_000 }, { modulo: 'mapa', desde: a(1, 10), hasta: a(1, 10) + 12 * 60 * 60_000 }],
  })
  assert.deepEqual(r, { aperturas: 5, tramos: 3 })
  // Reintentar lo mismo no suma.
  assert.equal(recibirUsoApp(db, 1, { aperturas: [a(0, 9)] }).aperturas, 0)
  const m = metricasApp(db, ahora, 30)
  assert.deepEqual(m.hoy, { fecha: '2026-12-02', aperturas: 2, minutos: 15 })
  assert.equal(m.racha, 3)
  assert.equal(m.mejorRacha, 3)
  // Un tramo de 12 h se recorta a 3 h (la app quedó abierta).
  assert.deepEqual(m.modulos[0], { modulo: 'mapa', minutos: 180, veces: 1 })
  assert.equal(m.dias.length, 30)
})

test('Mobile 2.16 · las rutas nuevas están en el contrato', () => {
  assert.equal(rutaDe('app/uso', 'POST')?.ruta, 'app/uso')
  assert.equal(rutaDe('app/metricas', 'GET')?.ruta, 'app/metricas')
  assert.equal(rutaDe('exportar', 'POST')?.ruta, 'exportar')
})
