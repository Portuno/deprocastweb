import { test } from 'node:test'
import assert from 'node:assert/strict'
import { abrir } from '../src/db.ts'
import { _probarModelo } from '../src/modelo.ts'
import { _probarEscriba, conversacionHoy, mensajes } from '../src/chat/index.ts'
import { cambiarProgramado, correrProgramado, crearProgramado, latidoProgramados, leerProgramado, llenarMarcadores, marcadoresDe } from '../src/programados.ts'
import { resolverEncargoSugerido, sugerirEncargo } from '../src/delegar.ts'

_probarEscriba(async () => [])
const enHoy = (db: any) => mensajes(db, conversacionHoy(db).id).map((m) => m.texto)
const LISTA = 'Agrega a Libroteca las obras aprobadas con estos metadatos: [lista].'

test('Fragua #507: qué es un marcador sin llenar y qué no', () => {
  assert.deepEqual(marcadoresDe(LISTA), ['lista'])
  assert.deepEqual(marcadoresDe('Buscá las piezas de [nombre de colección] y de [nombre de colección] en [lugar]'), ['nombre de colección', 'lugar'])
  for (const t of ['Seguí lo de [#123]', 'Mirá [el informe](https://x.com)', '- [x] hecho\n- [ ] no', 'Los mails con «[Urgente]» en el asunto', 'Lista [1] y [2]']) assert.deepEqual(marcadoresDe(t), [], t)
  assert.equal(llenarMarcadores(LISTA, { Lista: 'Rayuela [ed. nueva], ver [#12]' }), 'Agrega a Libroteca las obras aprobadas con estos metadatos: Rayuela (ed. nueva), ver [#12].')
})

test('Fragua #507: con un marcador nace en pausa; al llenarlo arranca, y sin llenarlo no se puede prender ni correr', async () => {
  const db = abrir(':memory:')
  const p = crearProgramado(db, { pedido: `${LISTA} Usá el formato de [plantilla].`, cuando: 'los lunes a las 9' })
  assert.deepEqual([p.activo, p.proximo, p.faltan], [false, null, ['lista', 'plantilla']])
  assert.throws(() => cambiarProgramado(db, p.id, { activo: true }), /Falta llenar \[lista\], \[plantilla\]/)
  await assert.rejects(correrProgramado(db, p.id), /no lo corrí/)
  const medio = cambiarProgramado(db, p.id, { llenar: { lista: 'Rayuela, Ficciones' } })
  assert.deepEqual([medio.activo, medio.faltan], [false, ['plantilla']])
  const x = cambiarProgramado(db, p.id, { llenar: { plantilla: 'autor y año' } })
  assert.ok(x.activo && x.proximo! > Date.now() && /Rayuela, Ficciones\. Usá el formato de autor y año/.test(x.pedido))
  // Uno pausado a mano y completo sigue en pausa al cambiarle otra cosa.
  cambiarProgramado(db, p.id, { activo: false })
  assert.equal(cambiarProgramado(db, p.id, { titulo: 'Otro' }).activo, false)
})

test('Fragua #507: los de antes no corren vacíos: van a pausa con un solo aviso, sin gastar el modelo', async () => {
  const db = abrir(':memory:')
  let llamadas = 0
  _probarModelo(async () => { llamadas++; return { texto: 'x', llamadas: [], razonamiento: null, modelo: 'falso', tokens: 1 } })
  for (const pedido of [LISTA, 'Busca en el corpus todas las piezas relacionadas con [nombre de colección]'])
    db.prepare(`INSERT INTO programados (titulo, pedido, cuando, drive, activo, proximo, creado) VALUES ('Viejo', ?, '{"tipo":"semanal","dias":[1],"hora":"09:00"}', 0, 1, 1, 1)`).run(pedido)
  assert.equal(await latidoProgramados(db), 0)
  assert.equal(await latidoProgramados(db), 0)
  assert.equal(llamadas, 0)
  assert.equal(enHoy(db).length, 1)
  assert.match(enHoy(db)[0]!, /2 encargos quedaron en pausa[\s\S]*\[lista\][\s\S]*\[nombre de colección\]/)
  assert.equal(leerProgramado(db, 1)!.activo, false)
})

test('Fragua #507: aceptar un encargo sugerido con un marcador le pide el dato', async () => {
  const db = abrir(':memory:')
  const e = (await sugerirEncargo(db, { titulo: 'Catalogar', pedido: LISTA, origen: 'proceso:1' }))!
  const p = await resolverEncargoSugerido(db, e.id, 'aceptar') as any
  assert.equal(p.activo, false)
  assert.match(enHoy(db)[0]!, /Un encargo quedó en pausa[\s\S]*\[lista\]/)
})
