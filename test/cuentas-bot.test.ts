import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { after, describe, it } from 'node:test'
import { abrirCuentas, altaBot, entrar, listarBots, MAX_BOTS, TOPE_BOT_DEFECTO } from '../src/cuentas-usuarios/cuentas.ts'
import { APP_BOT, crearPuerta } from '../src/cuentas-usuarios/index.ts'
import { abrir } from '../src/db.ts'
import { autenticarApp, crearApp, PERMISOS } from '../src/apps.ts'
import { gastoDeLaCuenta } from '../src/nan.ts'

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'cuentas-bot-'))

describe('cuentas de Bot (alta automática)', () => {
  it('se crean por ref, se actualizan sin duplicar, nunca entran con contraseña ni pisan una persona', async () => {
    const db = abrirCuentas(path.join(tmp(), 'cuentas.db'))
    const a = await altaBot(db, { ref: 'joaquin_galturn', nombre: 'Joaquín' })
    assert.equal(a.creada, true)
    assert.equal(a.usuario.tipo, 'bot')
    assert.equal(a.usuario.topeDia, TOPE_BOT_DEFECTO)
    const b = await altaBot(db, { ref: 'joaquin_galturn', nombre: 'Joaquín M.', topeDia: 50_000 })
    assert.equal(b.creada, false)
    assert.equal(b.usuario.id, a.usuario.id)
    assert.equal(b.usuario.nombre, 'Joaquín M.')
    assert.equal(b.usuario.topeDia, 50_000)
    assert.equal((await altaBot(db, { ref: 'joaquin_galturn', nombre: 'Joaquín M.' })).usuario.topeDia, 50_000, 'sin tope, no lo toca')
    assert.equal(listarBots(db).length, 1)
    assert.equal(await entrar(db, a.usuario.email, ''), null, 'un Bot no entra por /entrar')
    await assert.rejects(altaBot(db, { ref: 'Con Espacios', nombre: 'x' }), /minúsculas/)
    await assert.rejects(altaBot(db, { ref: 'sin-nombre', nombre: '' }), /nombre/)
    assert.ok(MAX_BOTS >= 10)
    // Una base de cuentas de antes (sin las columnas) las gana al abrir.
    const ruta = path.join(tmp(), 'vieja.db')
    const { DatabaseSync } = await import('node:sqlite')
    const v = new DatabaseSync(ruta)
    v.exec(`CREATE TABLE usuarios (id INTEGER PRIMARY KEY AUTOINCREMENT, email TEXT NOT NULL UNIQUE COLLATE NOCASE, nombre TEXT NOT NULL, clave TEXT NOT NULL, estado TEXT NOT NULL DEFAULT 'activo', tope_dia INTEGER NOT NULL DEFAULT 300000, creado INTEGER NOT NULL, ultimo INTEGER); INSERT INTO usuarios (email, nombre, clave, creado) VALUES ('ana@ejemplo.com', 'Ana', 'x', 1)`)
    v.close()
    const nueva = abrirCuentas(ruta)
    assert.equal(listarBots(nueva).length, 0)
    await assert.rejects(altaBot(nueva, { ref: 'ana', nombre: 'Ana' }).then(() => { nueva.prepare(`UPDATE usuarios SET ref = 'ana2' WHERE email = 'ana@ejemplo.com'`).run(); return altaBot(nueva, { ref: 'ana2', nombre: 'Ana' }) }), /no es de un Bot/)
  })

  it('el permiso «cuentas» existe y «yo» dice el gasto contra el tope', () => {
    assert.ok(PERMISOS.includes('cuentas'))
    const db = abrir(':memory:')
    db.prepare(`INSERT INTO llamadas (motor, modelo, clase, agente_id, en, tokens_in, tokens_out, creditos, status) VALUES ('nan', 'deepseek-v4-flash', 'mastropiero', 'mastropiero', ?, 1000, 500, 0.25, 200)`).run(Date.now())
    const antes = process.env.MASTRO_TOPE_DIA
    process.env.MASTRO_TOPE_DIA = '10000'
    try {
      const g = gastoDeLaCuenta(db)
      assert.equal(g.tokens_hoy, 1500)
      assert.equal(g.tope_dia, 10000)
      assert.equal(g.restan, 8500)
      assert.equal(g.creditos_hoy, 0.25)
      assert.equal(g.creditos_mes, 0.25)
    } finally { if (antes === undefined) delete process.env.MASTRO_TOPE_DIA; else process.env.MASTRO_TOPE_DIA = antes }
  })
})

describe('/api/apps/cuentas, de punta a punta (con el Deprocast del Bot de verdad)', () => {
  const datos = tmp()
  const dueno = abrir(':memory:')
  const conCuentas = crearApp(dueno, 'Ludus', ['cuentas']).token
  const sinCuentas = crearApp(dueno, 'Otra', ['leer']).token
  const puerta = crearPuerta({ datos, autenticarCuentas: (a) => { const r = autenticarApp(dueno, a, 'cuentas'); return r.app ? null : r.motivo === 'sin_permiso' ? 403 : 401 } })
  const srv = http.createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost')
    if (await puerta.atender(req, res, url)) return
    res.writeHead(200, { 'content-type': 'text/plain' }).end('DUENO')
  })
  after(async () => {
    await puerta.hub.pararTodos()
    srv.close()
    puerta.cuentas().close()
    try { fs.rmSync(datos, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 }) } catch { /* queda en temp */ }
  })
  const pedir = (ruta: string, o: { metodo?: string; token?: string; json?: unknown } = {}) => new Promise<{ status: number; body: any }>((ok, mal) => {
    const { port } = srv.address() as { port: number }
    const cuerpo = o.json === undefined ? undefined : JSON.stringify(o.json)
    const r = http.request({ host: '127.0.0.1', port, path: ruta, method: o.metodo ?? 'GET', headers: { ...(o.token ? { authorization: `Bearer ${o.token}` } : {}), ...(cuerpo ? { 'content-type': 'application/json' } : {}) } }, (x) => {
      let b = ''
      x.on('data', (c) => (b += c))
      x.on('end', () => { let j: any = b; try { j = JSON.parse(b) } catch { /* texto */ } ok({ status: x.statusCode ?? 0, body: j }) })
    })
    r.on('error', mal)
    r.end(cuerpo)
  })

  it('alta, token que anda en su cuenta, rotación, tope y suspensión', { timeout: 180_000 }, async () => {
    await new Promise<void>((ok) => srv.listen(0, '127.0.0.1', ok))
    assert.equal((await pedir('/api/apps/cuentas')).status, 401)
    assert.equal((await pedir('/api/apps/cuentas', { token: sinCuentas })).status, 403)
    assert.equal((await pedir('/api/apps/cuentas', { metodo: 'POST', token: conCuentas, json: { ref: 'bot-a', nombre: 'A', permisos: ['cuentas'] } })).status, 400, 'un Bot no recibe «cuentas»')

    const a = await pedir('/api/apps/cuentas', { metodo: 'POST', token: conCuentas, json: { ref: 'bot-a', nombre: 'Bot A', tope_dia: 40_000 } })
    assert.equal(a.status, 201, JSON.stringify(a.body))
    assert.equal(a.body.creada, true)
    assert.match(a.body.token, /^dpc_/)
    assert.match(a.body.base, /\/u\/\d+$/)
    assert.deepEqual(a.body.permisos, ['leer', 'cargar', 'mensaje', 'memoria'])
    const id = a.body.cuenta.id
    const ruta = new URL(a.body.base).pathname

    // Con su token, su propio Deprocast le contesta, con su gasto contra su tope.
    const yo = await pedir(`${ruta}/api/apps/yo`, { token: a.body.token })
    assert.equal(yo.status, 200, JSON.stringify(yo.body))
    assert.equal(yo.body.app, APP_BOT)
    assert.equal(yo.body.gasto.tope_dia, 40_000)
    assert.equal(yo.body.gasto.tokens_hoy, 0)
    // El token del Bot no sirve en la puerta de cuentas (es de su cuenta, no del dueño).
    assert.equal((await pedir('/api/apps/cuentas', { token: a.body.token })).status, 401)

    // Pedirla de nuevo no duplica y rota el token: el anterior deja de valer.
    const b = await pedir('/api/apps/cuentas', { metodo: 'POST', token: conCuentas, json: { ref: 'bot-a', nombre: 'Bot A' } })
    assert.equal(b.status, 200)
    assert.equal(b.body.cuenta.id, id)
    assert.notEqual(b.body.token, a.body.token)
    assert.equal((await pedir(`${ruta}/api/apps/yo`, { token: a.body.token })).status, 401, 'el viejo ya no vale')
    assert.equal((await pedir(`${ruta}/api/apps/yo`, { token: b.body.token })).status, 200)

    const lista = await pedir('/api/apps/cuentas', { token: conCuentas })
    assert.equal(lista.body.cuentas.length, 1)
    assert.equal(lista.body.cuentas[0].ref, 'bot-a')

    // Tope y suspensión; solo de Bots.
    const t = await pedir(`/api/apps/cuentas/${id}`, { metodo: 'POST', token: conCuentas, json: { tope_dia: 90_000 } })
    assert.equal(t.body.cuenta.tope_dia, 90_000)
    const s = await pedir(`/api/apps/cuentas/${id}`, { metodo: 'POST', token: conCuentas, json: { estado: 'suspendido' } })
    assert.equal(s.body.cuenta.estado, 'suspendido')
    assert.equal((await pedir(`${ruta}/api/apps/yo`, { token: b.body.token })).status, 404, 'suspendida, no contesta')
    assert.equal((await pedir('/api/apps/cuentas', { metodo: 'POST', token: conCuentas, json: { ref: 'bot-a', nombre: 'Bot A' } })).status, 409)
    assert.equal((await pedir('/api/apps/cuentas/999', { metodo: 'POST', token: conCuentas, json: { estado: 'activo' } })).status, 404)
  })
})
