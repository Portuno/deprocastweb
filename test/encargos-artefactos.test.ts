import { test } from 'node:test'
import assert from 'node:assert/strict'

process.env.TZ = 'Europe/Madrid'
process.env.NAN_API_KEY = 'test'

const { abrir } = await import('../src/db.ts')
const { crearApp, PERMISOS } = await import('../src/apps.ts')
const e = await import('../src/encargos-artefactos.ts')
const { HERRAMIENTAS, ejecutarHerramienta, NUCLEO } = await import('../src/chat/herramientas.ts')
const { conversacionHoy, crearConversacion } = await import('../src/chat/index.ts')
const { superficies } = await import('../src/superficies.ts')

test('Fragua #416: Mastropiero le manda una orden a un artefacto, la app la toma y su respuesta vuelve a la charla', async () => {
  const db = abrir(':memory:')
  assert.ok(PERMISOS.includes('encargos'))
  assert.ok(NUCLEO.includes('encargar_a_artefacto'), 'a mano en cada vuelta')
  const cid = crearConversacion(db).id
  db.prepare(`INSERT INTO mensajes (conversacion_id, rol, texto, via, en) VALUES (?, 'operador', 'pedile a chwit que publique esto', 'telegram', 1)`).run(cid)
  const ctx = { db, conversacionId: cid } as any

  // Sin app conectada: queda en cola y lo dice.
  const r: any = (await ejecutarHerramienta(HERRAMIENTAS, 'encargar_a_artefacto', JSON.stringify({ artefacto: 'Chwit', orden: 'Publicá el hilo sobre los 72 vectores', contexto: 'pieza #12' }), ctx)).resultado
  assert.equal(r.artefacto, 'Chwit')
  assert.equal(r.estado, 'pendiente')
  assert.equal(r.conectada, false)
  assert.match(r.aviso, /queda en cola hasta que se conecte \(Apps conectadas, permiso «encargos»\)/)
  const fila = db.prepare('SELECT destino, origen, conversacion_id FROM artefacto_encargos WHERE id = ?').get(r.encargo) as any
  assert.deepEqual({ ...fila }, { destino: 'chwit', origen: 'telegram', conversacion_id: cid }, 'viaja con su origen y su destino')
  assert.equal(superficies(db, 'artefactos').superficies[0].estado, 'sin conectar')

  // Por nombre o por id, y lo que no existe se dice con la lista.
  assert.equal(e.destinoDe(db, 'Slop or Not').destino, 'slopornot')
  assert.equal(e.destinoDe(db, 'morpheon').destino, 'morpheon')
  assert.throws(() => e.destinoDe(db, 'Netflix'), /No conozco el artefacto «Netflix»\. Los que hay: Chwit, Slop or Not, Morpheon/)

  // La app de Chwit se conecta con «encargos»: ve lo suyo, no lo de otro.
  const { app } = crearApp(db, 'Chwit', ['encargos'])
  const { app: otra } = crearApp(db, 'Morpheon', ['encargos'])
  e.encargar(db, { artefacto: 'morpheon', orden: 'Contame el sueño de anoche' })
  assert.deepEqual(e.encargosDeApp(db, app).map((x) => x.id), [r.encargo])
  assert.equal(e.encargosDeApp(db, otra).length, 1)
  assert.throws(() => e.tomarEncargo(db, otra, r.encargo), /No hay un encargo \d+ para Morpheon/)
  const s = superficies(db, 'artefactos').superficies[0]
  assert.equal(s.estado, 'conectada')
  assert.match(String(s.detalle), /Leen encargos: Chwit, Morpheon · 2 encargos sin cerrar/)

  // La toma y la cierra: la respuesta vuelve a la charla de donde salió.
  assert.equal(e.tomarEncargo(db, app, r.encargo).estado, 'tomado')
  const hecho = await e.cerrarEncargo(db, app, r.encargo, { estado: 'hecho', respuesta: 'Publicado: https://chwit.ejemplo/h/9' })
  assert.equal(hecho.estado, 'hecho')
  assert.equal(hecho.app, 'Chwit')
  const ultimo = db.prepare(`SELECT texto FROM mensajes WHERE conversacion_id = ? AND rol = 'asistente' ORDER BY id DESC LIMIT 1`).get(cid) as any
  assert.match(ultimo.texto, /^✅ Chwit hizo el encargo #\d+ \(«Publicá el hilo sobre los 72 vectores»\):\n\nPublicado: https:\/\/chwit\.ejemplo\/h\/9$/)
  await assert.rejects(e.cerrarEncargo(db, app, r.encargo, { estado: 'fallido' }), /ya está hecho/)
  assert.equal(e.encargosDeApp(db, app).length, 0)

  // Uno sin charla de origen vuelve a la de Hoy; uno fallido lo dice; se ven y se cancelan desde el chat.
  const sueno = e.encargosDeApp(db, otra)[0]
  await e.cerrarEncargo(db, otra, sueno.id, { estado: 'fallido', respuesta: 'No hay sueño cargado anoche' })
  assert.match((db.prepare(`SELECT texto FROM mensajes WHERE conversacion_id = ? AND rol = 'asistente' ORDER BY id DESC LIMIT 1`).get(conversacionHoy(db).id) as any).texto, /^⚠️ Morpheon no pudo con el encargo/)
  const tercero = e.encargar(db, { artefacto: 'chwit', orden: 'Borrá el borrador viejo' }).encargo
  const v: any = (await ejecutarHerramienta(HERRAMIENTAS, 'ver_encargos_artefactos', JSON.stringify({ artefacto: 'chwit' }), ctx)).resultado
  assert.deepEqual(v.encargos.map((x: any) => x.estado), ['pendiente', 'hecho'])
  const c: any = (await ejecutarHerramienta(HERRAMIENTAS, 'ver_encargos_artefactos', JSON.stringify({ cancelar: tercero.id }), ctx)).resultado
  assert.equal(c.cancelado.estado, 'cancelado')
  assert.throws(() => e.tomarEncargo(db, app, tercero.id), /ya está cancelado/)
})

test('Fragua #416: los destinos de una app salen de su nombre, sin que un nombre corto se lleve otro', () => {
  assert.deepEqual(e.destinosDeApp({ nombre: 'Slop or Not' }), ['slopornot'])
  assert.ok(e.destinosDeApp({ nombre: 'Terreta Hub' }).includes('terreta'))
  assert.deepEqual(e.destinosDeApp({ nombre: 'Mesa' }), ['mesa'])
  assert.deepEqual(e.destinosDeApp({ nombre: 'C' }), ['c'])
})
