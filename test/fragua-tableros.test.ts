import { test } from 'node:test'
import assert from 'node:assert/strict'
import { abrir } from '../src/db.ts'
import { anotarEnTablero, cambiarDestino, destinosConCuenta, noSeForjaPropuesta, proponerAMano, sobreDe } from '../src/fragua-destinos.ts'
import { propuestasParaForjar } from '../src/fragua.ts'
import { ejecutarHerramienta, HERRAMIENTAS, NUCLEO } from '../src/chat/herramientas.ts'
import { deshacerAcciones } from '../src/chat/deshacer.ts'

const conProyectos = () => {
  const db = abrir(':memory:')
  for (const [id, nombre] of [['p1', 'Corruptópolis'], ['p2', 'Studianta']]) db.prepare('INSERT INTO proyectos (id, nombre, creado_en) VALUES (?, ?, 1)').run(id, nombre)
  return db
}

test('Tableros de La Fragua: cada nota sabe de qué proyecto o edificio es', () => {
  const db = conProyectos()
  assert.equal(sobreDe(db, 'proyectos', 'corruptopolis'), 'Corruptópolis', 'el nombre como está guardado, sin importar tildes ni mayúsculas')
  assert.equal(sobreDe(db, 'proyectos', null, 'Para Studianta: un modo examen'), 'Studianta', 'sin decirlo, el que nombra el texto')
  assert.equal(sobreDe(db, 'proyectos', 'Huerta comunitaria'), 'Huerta comunitaria', 'un proyecto nuevo entra con su nombre')
  assert.equal(sobreDe(db, 'humanas', null, 'Mandarle el correo a la imprenta'), null)
  assert.equal(sobreDe(db, 'edificios', 'panteon'), 'El Panteón')
  assert.equal(sobreDe(db, 'edificios', null, 'Que la fragua muestre lo de cada proyecto'), 'La Fragua')
  assert.equal(sobreDe(db, 'edificios', 'Ludus'), 'Ludus')
  assert.equal(sobreDe(db, 'web', 'Corruptópolis'), null, 'lo de código no lleva')
})

test('Tableros de La Fragua: anotar, sumar lo repetido, contar por nombre y no forjarse nunca', async () => {
  const db = conProyectos()
  const a = anotarEnTablero(db, { destino: 'proyectos', titulo: 'Mapa de barrios', detalle: 'Que cada barrio tenga su ficha', sobre: 'corruptópolis' })
  assert.equal(a.sobre, 'Corruptópolis')
  const b = anotarEnTablero(db, { destino: 'proyectos', titulo: 'mapa de  barrios', detalle: 'Con los votos de 2023', sobre: 'Corruptópolis' })
  assert.deepEqual([b.id, b.sumada], [a.id, true], 'el mismo título sobre lo mismo se suma')
  assert.match((db.prepare('SELECT detalle FROM propuestas WHERE id = ?').get(a.id) as any).detalle, /ficha[\s\S]*votos de 2023/)
  anotarEnTablero(db, { destino: 'proyectos', titulo: 'Mapa de barrios', sobre: 'Studianta' })
  const h = anotarEnTablero(db, { destino: 'humanas', titulo: 'Revisar el contrato del local' })
  const e = await proponerAMano(db, { titulo: 'Torneos semanales', detalle: '', destino: 'edificios', sobre: 'ludus' })
  assert.equal(e.destino, 'edificios')
  assert.throws(() => anotarEnTablero(db, { destino: 'web', titulo: 'x' }), /tablero/)

  const ds = destinosConCuenta(db)
  assert.deepEqual(ds.map((d) => d.id), ['web', 'movil', 'desktop', 'mastropiero', 'proyectos', 'humanas', 'edificios'])
  const pr = ds.find((d) => d.id === 'proyectos')!
  assert.equal(pr.abiertas, 2)
  assert.deepEqual(pr.porSobre, [{ nombre: 'Corruptópolis', n: 1 }, { nombre: 'Studianta', n: 1 }])
  assert.equal(ds.find((d) => d.id === 'humanas')!.abiertas, 1)
  assert.equal(ds.find((d) => d.id === 'web')!.porSobre, undefined)

  // Ni la noche ni el botón las forjan: son para que él las evalúe.
  assert.deepEqual(propuestasParaForjar(db, 10), [])
  assert.match(noSeForjaPropuesta(db, h.id)!, /evalúes vos/)
  // Si la pasa a la web, sí; y al pasarla a un tablero toma su nombre.
  const w = await proponerAMano(db, { titulo: 'El botón de exportar en Studianta', detalle: 'que baje un csv', destino: 'web' })
  assert.deepEqual(propuestasParaForjar(db, 10).map((p) => p.id), [w.id])
  cambiarDestino(db, w.id, 'proyectos', 'a mano')
  assert.equal((db.prepare('SELECT sobre FROM propuestas WHERE id = ?').get(w.id) as any).sobre, 'Studianta')
  cambiarDestino(db, w.id, 'web', 'a mano')
  assert.equal((db.prepare('SELECT sobre FROM propuestas WHERE id = ?').get(w.id) as any).sobre, null)
})

test('Tableros de La Fragua: Mastropiero anota desde el chat con anotar_en_fragua, y se puede deshacer', async () => {
  const db = conProyectos()
  assert.ok(NUCLEO.includes('anotar_en_fragua'), 'viaja en cada vuelta: puede surgir en cualquier charla')
  const cid = Number(db.prepare(`INSERT INTO conversaciones (con, creada_en, actualizada_en) VALUES ('mastropiero', 1, 1)`).run().lastInsertRowid)
  const r = await ejecutarHerramienta(HERRAMIENTAS, 'anotar_en_fragua', JSON.stringify({ tablero: 'humanas', titulo: 'Mandar el correo a la imprenta', detalle: 'Pedir el presupuesto de los afiches de Corruptópolis' }), { db, conversacionId: cid } as any)
  assert.ok(r.ok, JSON.stringify(r.resultado))
  const nota = (r.resultado as any).nota
  const fila = db.prepare('SELECT destino, sobre, origen, conversacion_id, estado FROM propuestas WHERE id = ?').get(nota) as any
  assert.deepEqual({ ...fila }, { destino: 'humanas', sobre: 'Corruptópolis', origen: 'chat', conversacion_id: cid, estado: 'abierta' })
  assert.match(r.resumen, /anotó en La Fragua \(humanas · Corruptópolis\) #\d+/)
  // Deshacer: queda descartada (el número ya se le dijo, no se borra).
  const m = Number(db.prepare(`INSERT INTO mensajes (conversacion_id, rol, texto, herramienta, resumen, deshacer, en) VALUES (?, 'herramienta', '', 'anotar_en_fragua', ?, ?, 2)`).run(cid, r.resumen, JSON.stringify(r.inversa)).lastInsertRowid)
  deshacerAcciones(db, [m])
  assert.equal((db.prepare('SELECT estado FROM propuestas WHERE id = ?').get(nota) as any).estado, 'descartada')
})
