import { test } from 'node:test'
import assert from 'node:assert/strict'
import { abrir } from '../src/db.ts'
import { cambiarModulo, modulosConCuenta, moduloDeFila, noSeForjaPorModulo, porQueNoSeForjaModulo } from '../src/fragua-modulos.ts'

const prop = (db: ReturnType<typeof abrir>, titulo: string, destino: string | null = null) =>
  Number(db.prepare(`INSERT INTO propuestas (titulo, detalle, area, destino, prioridad, estado, creada_en) VALUES (?, '', NULL, ?, 'media', 'abierta', 1)`).run(titulo, destino).lastInsertRowid)

test('Fragua #366: cada propuesta dice su módulo; los de otro repo no se forjan acá; cambiarlo deja registro', () => {
  const db = abrir(':memory:')
  assert.equal(moduloDeFila({ titulo: 'Que Chwit muestre el ranking', detalle: 'algo de Terreta Hub' }), 'chwit')
  assert.equal(moduloDeFila({ titulo: 'El botón de la Academia', detalle: '' }), 'academia')
  assert.equal(moduloDeFila({ titulo: 'Arreglar el APK', detalle: '' }), 'deprocastmobile')
  assert.equal(moduloDeFila({ titulo: 'La pantalla de Hoy', detalle: 'menciona a Corruptopolis' }), 'deprocastweb', 'el detalle no decide')
  assert.equal(porQueNoSeForjaModulo(db, 'deprocastweb'), null)
  assert.match(porQueNoSeForjaModulo(db, 'corruptopolis')!, /propio repo/)
  db.prepare(`INSERT INTO ajustes (clave, valor) VALUES ('fragua_repos', '{"terreta":"dueno/terreta-hub"}')`).run()
  assert.match(porQueNoSeForjaModulo(db, 'terreta')!, /dueno\/terreta-hub/)

  const a = prop(db, 'Mejorar la Línea')
  assert.equal(noSeForjaPorModulo(db, a), null)
  cambiarModulo(db, a, 'deprocastrust', 'a mano')
  assert.match(noSeForjaPorModulo(db, a)!, /Rust/)
  assert.ok(db.prepare(`SELECT 1 FROM propuestas_areas WHERE propuesta_id = ? AND a = 'modulo:deprocastrust'`).get(a))
  assert.throws(() => cambiarModulo(db, a, 'cualquiera', 'a mano'), /El módulo/)
  const m = modulosConCuenta(db)
  assert.equal(m.find((x) => x.id === 'deprocastrust')!.abiertas, 1)
  assert.equal(m.length, 11) // + Slop or Not y Morpheon (Fragua #415), + Deprocast Desktop (22/12)
})
