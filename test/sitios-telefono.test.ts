import { test } from 'node:test'
import assert from 'node:assert/strict'
import { abrir } from '../src/db.ts'
import { limpiarUrl, recibirSitios, sitiosDelDia } from '../src/sitios-telefono.ts'
import { estadoDesdeServidor } from '../src/movil.ts'
import { rutaDe } from '../src/contrato-dispositivo.ts'

const MIN = 60_000

test('Mobile 2.17 · la barra de direcciones como dirección limpia', () => {
  assert.deepEqual(limpiarUrl('www.lanacion.com.ar/politica/nota-123?utm_source=x&fbclid=y'), { url: 'https://www.lanacion.com.ar/politica/nota-123', dominio: 'lanacion.com.ar' })
  assert.deepEqual(limpiarUrl('https://m.youtube.com/watch?v=abc&pp=zz'), { url: 'https://m.youtube.com/watch?v=abc', dominio: 'youtube.com' })
  assert.deepEqual(limpiarUrl('google.com/search?q=deprocast&sca_esv=1'), { url: 'https://google.com/search?q=deprocast', dominio: 'google.com' })
  // Lo que escribe en la barra (una búsqueda suelta), un archivo local o una IP no son sitios.
  assert.equal(limpiarUrl('cómo hacer pan'), null)
  assert.equal(limpiarUrl('file:///sdcard/x.pdf'), null)
  assert.equal(limpiarUrl('192.168.0.1'), null)
  assert.equal(limpiarUrl('chrome://flags'), null)
})

test('Mobile 2.17 · los sitios llegan, no se repiten y salen por día', () => {
  const db = abrir(':memory:')
  const t = new Date('2026-12-02T10:00:00').getTime()
  const sitios = [
    { url: 'youtube.com/watch?v=abc', desde: t, hasta: t + 20 * MIN, navegador: 'Chrome' },
    { url: 'https://www.lanacion.com.ar/nota', desde: t + 21 * MIN, hasta: t + 25 * MIN, navegador: 'Chrome' },
    { url: 'youtube.com/watch?v=def', desde: t + 26 * MIN, hasta: t + 26 * MIN, navegador: 'Chrome' },
    { url: 'buscar algo', desde: t + 27 * MIN, hasta: t + 27 * MIN },
  ]
  assert.equal(recibirSitios(db, 'disp:1', sitios, t + 30 * MIN), 3)
  // El reintento con la visita estirada no suma, pero alarga el «hasta».
  assert.equal(recibirSitios(db, 'disp:1', [{ ...sitios[2], hasta: t + 29 * MIN }], t + 30 * MIN), 0)
  const d = sitiosDelDia(db, '2026-12-02')
  assert.equal(d.visitas, 3)
  assert.equal(d.minutos, 27)
  assert.deepEqual(d.dominios[0], { dominio: 'youtube.com', veces: 2, minutos: 23 })
  assert.equal(d.ultimas[0].url, 'https://youtube.com/watch?v=def')
  assert.equal(estadoDesdeServidor(db, 1).sitios, t + 30 * MIN)
})

test('Mobile 2.17 · las rutas de sitios están en el contrato', () => {
  assert.equal(rutaDe('sitios', 'POST')?.ruta, 'sitios')
  assert.equal(rutaDe('sitios', 'GET')?.ruta, 'sitios')
})
