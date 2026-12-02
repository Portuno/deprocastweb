import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { abrir } from '../src/db.ts'
import { fijarLargo, largos, reglaDeLargo } from '../src/largo-canal.ts'
import { ESTILO_WHATSAPP } from '../src/whatsapp.ts'

test('Fragua #350: el largo por canal: corto en el teléfono, libre en la pantalla, y él lo cambia', () => {
  const db = abrir(':memory:')
  assert.deepEqual(largos(db), { whatsapp: 'corto', telegram: 'corto', movil: 'corto', pantalla: 'libre' })
  assert.match(reglaDeLargo(db, 'whatsapp', '¿qué tengo hoy?'), /CORTO, de 2 a 3 líneas/)
  assert.equal(reglaDeLargo(db, 'pantalla', '¿qué tengo hoy?'), '', 'libre: sin regla')
  assert.equal(reglaDeLargo(db, 'whatsapp', 'explicame todo en detalle'), '', 'si pide detalle, el tope no corre')
  fijarLargo(db, 'pantalla', 'medio')
  fijarLargo(db, 'whatsapp', 'libre')
  assert.match(reglaDeLargo(db, 'pantalla', 'hola'), /MEDIO/)
  assert.equal(reglaDeLargo(db, 'whatsapp', 'hola'), '')
  assert.equal(largos(db).telegram, 'corto', 'lo que no tocó sigue de fábrica')
  assert.throws(() => fijarLargo(db, 'fax', 'corto'), /El canal va/)
  assert.throws(() => fijarLargo(db, 'whatsapp', 'larguísimo'), /corto, medio o libre/)
})

test('Fragua #350: el largo ya no está escondido en el estilo de WhatsApp, y cada entrada suma la regla de su canal', () => {
  assert.doesNotMatch(ESTILO_WHATSAPP, /líneas/)
  const tg = fs.readFileSync('src/telegram.ts', 'utf8')
  assert.match(tg, /reglaDeLargo\(db, !canal \? 'telegram' : \/whatsapp\/i\.test\(canal\.nombre\) \? 'whatsapp' : 'movil', texto\)/)
  const srv = fs.readFileSync('src/servidor-app.ts', 'utf8')
  assert.match(srv, /reglaDeLargo\(db, 'pantalla', String\(b\.texto\)\)/)
  assert.match(srv, /reglaDeLargo\(db, 'movil', texto\)/)
})
