import { test, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { abrir, fijarAjuste } from '../src/db.ts'
import { rafagas, rondaCentinela, silencios } from '../src/centinela.ts'
import { pulso, registrarFallo } from '../src/fallos.ts'
import { anotarError } from '../src/movil.ts'

const MIN = 60_000
const AHORA = new Date(2026, 11, 28, 15, 0).getTime()
delete process.env.MASTRO_SIN_RUTINAS
beforeEach(() => { pulso.length = 0 })
const nueva = () => { const db = abrir(':memory:'); db.exec('UPDATE rutinas SET activa = 0'); return db }
const charla = (db: any, con = 'mastropiero') => Number(db.prepare('INSERT INTO conversaciones (con, creada_en, actualizada_en) VALUES (?, ?, ?)').run(con, AHORA, AHORA).lastInsertRowid)
const decir = (db: any, cid: number, rol: string, texto: string, en: number, o: { modelo?: string; via?: string } = {}) => db.prepare('INSERT INTO mensajes (conversacion_id, rol, texto, modelo, via, en) VALUES (?, ?, ?, ?, ?, ?)').run(cid, rol, texto, o.modelo ?? null, o.via ?? null, en)

test('centinela · un mensaje sin respuesta se nota; el que se está pensando, el contestado y el encargo, no', () => {
  const db = nueva()
  const c = charla(db)
  decir(db, c, 'operador', 'hola', AHORA - 8 * MIN)
  assert.match(silencios(db, { ahora: AHORA })[0].texto, /tu mensaje de las 14:52 quedó sin respuesta/)
  assert.equal(silencios(db, { ahora: AHORA, estaPensando: () => true }).length, 0, 'lo está pensando: todavía no')
  assert.equal(silencios(db, { ahora: AHORA + 20 * MIN, estaPensando: () => true }).length, 1, 'lleva casi media hora pensando')
  // Un aviso de rutina o un error no son una respuesta.
  decir(db, c, 'asistente', 'El parte de la tarde', AHORA - 7 * MIN, { modelo: 'rutina' })
  decir(db, c, 'error', 'se cortó', AHORA - 7 * MIN)
  assert.equal(silencios(db, { ahora: AHORA }).length, 1)
  decir(db, c, 'asistente', 'hola, acá estoy', AHORA - 6 * MIN)
  assert.equal(silencios(db, { ahora: AHORA }).length, 0)
  decir(db, c, 'operador', 'el encargo de las 14', AHORA - 30 * MIN, { via: 'encargo' })
  decir(db, charla(db, 'diario'), 'operador', 'querido diario', AHORA - 30 * MIN)
  assert.equal(silencios(db, { ahora: AHORA }).length, 0)
})

test('centinela · una tarea que no termina, y lo que tenía hora y no corrió', () => {
  const db = nueva()
  const marca = (nombre: string, min: number, hasta: number | null = null) => ({ nombre, desde: AHORA - min * MIN, hasta })
  const s = silencios(db, { ahora: AHORA, enMarcha: [marca('telegram', 40), marca('telegram', 35), marca('ocr', 40, AHORA), marca('reproceso', 100), marca('GET /api/eventos', 600)] })
  assert.deepEqual(s.map((x) => x.clave), ['silencio:tarea:telegram'])
  assert.match(s[0].texto, /«telegram» empezó a las 14:20 y no terminó/)
  // Las rutinas: la de las 9 que no corrió hoy; recién arrancado, o con lo de fondo en pausa, no.
  db.exec(`UPDATE rutinas SET activa = 1, hora = '09:00', dias = '0123456', ultima_fecha = '2026-12-27' WHERE id = (SELECT MIN(id) FROM rutinas)`)
  db.prepare('INSERT INTO programados (titulo, pedido, cuando, proximo, creado) VALUES (?, ?, ?, ?, ?)').run('El resumen', 'x', 'diario', AHORA - 3 * 60 * MIN, AHORA)
  const t = silencios(db, { ahora: AHORA })
  assert.equal(t.length, 2)
  assert.match(t[0].texto, /no corrió a su hora: «.+» \(09:00\)/)
  assert.match(t[1].texto, /un encargo no salió a su hora: «El resumen»/)
  assert.equal(silencios(db, { ahora: AHORA, arranco: AHORA - 5 * MIN }).length, 0)
  fijarAjuste(db, 'gasto_modos', JSON.stringify({ fondo: { modo: 'pausa', desde: AHORA } }))
  assert.equal(silencios(db, { ahora: AHORA }).length, 0)
})

test('centinela · el error que se repite avisa en el minuto, una vez; el ajeno y el que se recuperó, no', async () => {
  const db = nueva()
  const falla = (en: number, o = {}) => registrarFallo(db, { origen: 'servidor', mensaje: "Cannot read properties of undefined (reading 'x')", ...o }, en)
  falla(AHORA - 30 * MIN); falla(AHORA - 2 * MIN); falla(AHORA - MIN)
  assert.equal(rafagas(AHORA).length, 0, 'dos en diez minutos todavía no')
  falla(AHORA)
  const dichos: string[] = []
  const decirlo = async (t: string) => { dichos.push(t); return true }
  const r = await rondaCentinela(db, { ahora: AHORA, decir: decirlo })
  assert.equal(r.mandado, true)
  assert.match(dichos[0], /falló 3 veces en los últimos 10 minutos \(servidor\): Cannot read/)
  assert.equal((await rondaCentinela(db, { ahora: AHORA + MIN, decir: decirlo })).avisados.length, 0, 'el mismo, una vez')
  // El vigía de los 15 minutos tampoco lo repite: es la misma clave.
  assert.equal((await (await import('../src/vigia.ts')).vigilar(db, { ahora: AHORA + 2 * MIN, decir: decirlo })).avisados.length, 0)
  // Sin WhatsApp, lo urgente queda dicho en la charla (y sale por Telegram).
  const otra = nueva()
  assert.equal((await rondaCentinela(otra, { ahora: AHORA })).mandado, true)
  assert.match((otra.prepare(`SELECT texto FROM mensajes WHERE rol = 'asistente'`).get() as any).texto, /Ojo, algo en Deprocast no anda:[\s\S]*falló 3 veces/)
  pulso.length = 0
  for (let i = 0; i < 4; i++) { falla(AHORA, { origen: 'a', recuperado: true }); falla(AHORA, { origen: 'b', ajeno: true, codigo: 'sin_red' }) }
  assert.equal(rafagas(AHORA).length, 0)
  // Una llamada que se cayó avisa a la primera; si volvió sola, no.
  registrarFallo(db, { origen: 'llamada', donde: 'silencio', mensaje: 'La llamada 7 se trabó una vez', recuperado: true }, AHORA)
  assert.equal(rafagas(AHORA).length, 0)
  registrarFallo(db, { origen: 'llamada', donde: 'error', mensaje: 'La llamada 8 se trabó una vez', codigo: 'sin_red' }, AHORA)
  assert.equal(rafagas(AHORA).length, 1)
})

test('centinela · los errores del teléfono y los de la pantalla entran con los demás', () => {
  const db = nueva()
  const d = Number(db.prepare(`SELECT 1 AS n`).get()!.n)
  assert.equal(anotarError(db, d, { mensaje: 'x is not a function', donde: 'Hoy' }, AHORA), true)
  assert.equal(pulso.at(-1)!.origen, 'telefono')
  assert.equal((db.prepare(`SELECT COUNT(*) AS n FROM errores WHERE origen = 'telefono'`).get() as any).n, 1)
})
