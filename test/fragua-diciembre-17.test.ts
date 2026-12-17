import { test } from 'node:test'
import assert from 'node:assert/strict'

process.env.TZ = 'Europe/Madrid'
process.env.NAN_API_KEY = 'test'
const { abrir } = await import('../src/db.ts')

test('Fragua: «mandar a La Fragua» una propuesta ya cerrada por commit no la reabre; las que quedaron así se cierran solas', async () => {
  const { resolverPropuesta } = await import('../src/chat/index.ts')
  const { ejecutarHerramienta, HERRAMIENTAS } = await import('../src/chat/herramientas.ts')
  const { aplicarCommits, repararReabiertas, reabrirPropuesta } = await import('../src/fragua-commits.ts')
  const db = abrir(':memory:')
  const alta = db.prepare(`INSERT INTO propuestas (titulo, detalle, estado, prioridad, creada_en) VALUES (?, 'x', 'abierta', 'media', 1)`)
  const a = Number(alta.run('Rutas de la Academia').lastInsertRowid)
  const commit = { sha: 'fb10fd9aaaaaaa', url: null, autor: 'Portuno', fecha: '2026-12-15T07:44:43Z', mensaje: `Fragua #${a}: rutas que la pantalla pide` }
  aplicarCommits(db, [commit])
  assert.equal((db.prepare('SELECT estado FROM propuestas WHERE id = ?').get(a) as any).estado, 'aceptada')

  // El modelo la ve «hecha» (no «aceptada», que leía como «aceptada para forjar»)…
  const lista: any = (await ejecutarHerramienta(HERRAMIENTAS, 'listar_propuestas', '{}', { db, conversacionId: null } as any)).resultado
  assert.equal(lista.find((p: any) => p.id === a).estado, 'hecha')
  // …y si igual la manda a forjar, no se reabre: vuelve un error que dice por qué.
  assert.throws(() => resolverPropuesta(db, a, 'aceptada'), /ya está cerrada \(por el commit fb10fd9\)/)
  const r: any = (await ejecutarHerramienta(HERRAMIENTAS, 'resolver_propuestas', JSON.stringify({ ids: [a], estado: 'fragua' }), { db, conversacionId: null } as any)).resultado
  assert.deepEqual(r.propuestas, [])
  assert.equal(r.errores.length, 1)
  assert.equal((db.prepare('SELECT estado FROM propuestas WHERE id = ?').get(a) as any).estado, 'aceptada')

  // Las que el arreglo llega tarde: abiertas con su cierre por commit puesto. Se cierran como las había cerrado el commit.
  db.prepare(`UPDATE propuestas SET estado = 'abierta', prioridad = 'alta', resuelta_en = NULL WHERE id = ?`).run(a)
  const b = Number(alta.run('Reabierta a mano').lastInsertRowid)
  aplicarCommits(db, [{ ...commit, sha: 'ccccccc1', mensaje: `Fragua #${b}` }])
  reabrirPropuesta(db, b) // Reabrir: eso sí queda abierta
  assert.deepEqual(repararReabiertas(db), [a])
  const fa = db.prepare('SELECT estado, resuelta_en FROM propuestas WHERE id = ?').get(a) as any
  assert.equal(fa.estado, 'aceptada')
  assert.equal(fa.resuelta_en, Date.parse(commit.fecha))
  assert.equal((db.prepare('SELECT estado FROM propuestas WHERE id = ?').get(b) as any).estado, 'abierta')
  // Una abierta de verdad sigue mandándose a forjar.
  const c = Number(alta.run('Nueva').lastInsertRowid)
  resolverPropuesta(db, c, 'aceptada')
  assert.deepEqual({ ...(db.prepare('SELECT estado, prioridad FROM propuestas WHERE id = ?').get(c) as object) }, { estado: 'abierta', prioridad: 'alta' })
})

test('Fragua #441: lo que no existe no se vuelve a pedir (misma herramienta, mismos datos, misma conversación)', async () => {
  const { ejecutarHerramienta, HERRAMIENTAS, _olvidarNoExiste } = await import('../src/chat/herramientas.ts')
  _olvidarNoExiste()
  const db = abrir(':memory:')
  const ctx = { db, conversacionId: 7 } as any
  const veces = () => (db.prepare(`SELECT COALESCE(SUM(veces), 0) AS n FROM errores WHERE origen = 'herramienta:leer_pieza'`).get() as any).n
  const prep = db.prepare.bind(db)
  let consultas = 0
  ;(db as any).prepare = (sql: string) => { if (/FROM corpus/i.test(sql)) consultas++; return prep(sql) }
  const r1: any = await ejecutarHerramienta(HERRAMIENTAS, 'leer_pieza', JSON.stringify({ id: 53335 }), ctx)
  assert.equal(r1.ok, false)
  assert.match(r1.resultado.error, /No existe la pieza 53335/)
  const despues1 = consultas
  assert.ok(despues1 > 0)
  assert.equal(veces(), 1)
  const r2: any = await ejecutarHerramienta(HERRAMIENTAS, 'leer_pieza', JSON.stringify({ id: 53335 }), ctx)
  assert.equal(r2.ok, false)
  assert.equal(r2.resultado.repetido, true)
  assert.match(r2.resultado.error, /No existe la pieza 53335/)
  assert.match(r2.resultado.aviso, /no lo pidas de nuevo/)
  assert.equal(consultas, despues1, 'la segunda vez no se buscó')
  assert.equal(veces(), 1, 'ni se anotó otro fallo')
  // Otra conversación, u otro id: se busca de nuevo.
  await ejecutarHerramienta(HERRAMIENTAS, 'leer_pieza', JSON.stringify({ id: 53335 }), { db, conversacionId: 8 } as any)
  assert.ok(consultas > despues1)
  _olvidarNoExiste()
})

test('Fragua #439: si un buscador dice «demasiados pedidos», va el siguiente; si todos, reintenta con espera y lo dice', async () => {
  const ex = await import('../src/explorar/index.ts')
  const { ErrorExplorar } = await import('../src/explorar/tipos.ts')
  const db = abrir(':memory:')
  const esperas: number[] = []
  ex._probarEsperas([2000, 5000], async (ms) => { esperas.push(ms) })
  const pedidos: string[] = []
  const limite = () => { throw new ErrorExplorar('LIMITE', 'Exa: demasiados pedidos por ahora') }
  const item = (via: string) => [{ titulo: via, url: `https://${via}.ejemplo.com/` }]
  // 1) Exa limita y el siguiente contesta: sin esperar.
  ex.registrar({ id: 'prueba439', nombre: 'Prueba', puede: 'x', buscar: [
    { id: 'exa', nombre: 'Exa', correr: async () => { pedidos.push('exa'); return limite() } },
    { id: 'otro', nombre: 'Otro', correr: async () => { pedidos.push('otro'); return item('otro') } },
  ] })
  const r = await ex.buscar(db, 'prueba439', 'algo', { ahora: 1 })
  assert.equal(r.via, 'Otro')
  assert.deepEqual(esperas, [])
  // 2) Todos limitan, Exa se libera al segundo intento: espera y trae lo de Exa.
  let n = 0
  ex.registrar({ id: 'prueba439b', nombre: 'Prueba B', puede: 'x', buscar: [
    { id: 'exa', nombre: 'Exa', correr: async () => (++n < 3 ? limite() : item('exa')) },
    { id: 'otro', nombre: 'Otro', correr: async () => limite() },
  ] })
  const r2 = await ex.buscar(db, 'prueba439b', 'algo', { ahora: 1 })
  assert.equal(r2.items[0].titulo, 'exa')
  assert.match(r2.via, /al reintentar/)
  assert.deepEqual(esperas, [2000, 5000])
  // 3) Siempre limitados: se rinde con LIMITE, diciendo que es un límite (no que está roto).
  esperas.length = 0
  ex.registrar({ id: 'prueba439c', nombre: 'Prueba C', puede: 'x', buscar: [{ id: 'exa', nombre: 'Exa', correr: async () => limite() }] })
  await assert.rejects(ex.buscar(db, 'prueba439c', 'algo', { ahora: 1 }), (e: any) => e.codigo === 'LIMITE' && /demasiados pedidos.*Probá de nuevo/.test(e.message))
  assert.deepEqual(esperas, [2000, 5000])
  ex._probarEsperas([2000, 5000], (ms) => new Promise((ok) => setTimeout(ok, ms)))
})

test('Fragua #440: un 403 dice qué hacer según quién lo dio (Google, GitHub, una clave, un sitio ajeno)', async () => {
  const { registrarFallo, bloqueFallo, accionPorPermiso } = await import('../src/fallos.ts')
  const db = abrir(':memory:')
  const g = registrarFallo(db, { origen: 'herramienta:leer_hoja', mensaje: 'Google 403: Request had insufficient authentication scopes.', donde: 'leer_hoja:abc' })
  assert.equal(g.codigo, 'sin_permiso')
  assert.equal(g.proveedor, 'Google')
  assert.match(g.accion, /Perfil → Google/)
  assert.equal(bloqueFallo(g).proveedor, 'Google')
  assert.match(accionPorPermiso('Google 403: Google Sheets API has not been used in project 123 before or it is disabled', 'herramienta:leer_hoja')!.accion, /Google Cloud Console/)
  assert.match(accionPorPermiso('GitHub 403 en /pulls', 'fragua')!.accion, /GITHUB_FRAGUA_TOKEN/)
  assert.match(accionPorPermiso('Brave 403', 'herramienta:buscar_web')!.accion, /BRAVE_API_KEY.*Afuera → Cuentas/)
  const sitio = registrarFallo(db, { origen: 'herramienta:leer_pagina', mensaje: 'respondió 403', donde: 'https://www.ejemplo.org/libro' })
  assert.equal(sitio.proveedor, 'www.ejemplo.org')
  assert.match(sitio.accion, /no es un error de Deprocast/)
  // Queda guardado con su acción (la pantalla de errores la muestra).
  assert.match((db.prepare('SELECT accion FROM errores WHERE huella = ?').get(sitio.huella) as any).accion, /otra vía/)
  // Una acción dada a mano gana; lo que no es permiso no cambia.
  assert.equal(registrarFallo(db, { origen: 'x', mensaje: 'Google 403', accion: 'la mía' }).accion, 'la mía')
  assert.equal('proveedor' in registrarFallo(db, { origen: 'x', mensaje: 'respondió 404 not found' }), false)
})

test('Fragua #417 (sumado): antes de subir a la Libroteca, Google confirma el permiso; si no está, no se toca Drive', async () => {
  const { _probarGoogle, confirmarDriveCompleto, DRIVE_COMPLETO } = await import('../src/google/oauth.ts')
  const { fijarAjuste, ajuste } = await import('../src/db.ts')
  const { conseguirLibros } = await import('../src/libroteca.ts')
  process.env.GOOGLE_OAUTH_ID = 'prueba.apps.googleusercontent.com'
  process.env.GOOGLE_OAUTH_SECRETO = 'secreto-de-prueba'
  const db = abrir(':memory:')
  fijarAjuste(db, 'google_refresh', 'r')
  fijarAjuste(db, 'google_alcances', 'https://www.googleapis.com/auth/drive.file')
  let alcanceReal = 'openid https://www.googleapis.com/auth/drive.file'
  const pedidos: string[] = []
  _probarGoogle((async (u: string) => {
    pedidos.push(String(u))
    if (String(u).includes('oauth2.googleapis.com/token')) return new Response(JSON.stringify({ access_token: 'a', expires_in: 3600, scope: alcanceReal }), { headers: { 'content-type': 'application/json' } })
    return new Response('{}', { status: 500 })
  }) as typeof fetch)
  // Sin el permiso: corta antes de leer la planilla o la carpeta, con el paso a seguir.
  await assert.rejects(conseguirLibros(db, { planilla: 'p', carpeta: 'c' }), /Perfil → Google → «Drive completo».*Google confirma/)
  assert.deepEqual(pedidos.filter((u) => !u.includes('oauth2')), [], 'ni un pedido a Drive ni a Sheets')
  // Lo dio después de lo anotado: la renovación lo trae y se anota.
  alcanceReal = `openid https://www.googleapis.com/auth/drive.file ${DRIVE_COMPLETO}`
  assert.deepEqual(await confirmarDriveCompleto(db), { ok: true })
  assert.match(ajuste(db, 'google_alcances') ?? '', /auth\/drive(\s|$)/)
})
