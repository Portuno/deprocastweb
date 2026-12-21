import assert from 'node:assert/strict'
import { test } from 'node:test'
import { abrir } from '../src/db.ts'
import { _probarFeed, cribarItem, devolverCuenta, feedDe, recolectar, silenciadas, sumarFuente, tramoDe } from '../src/feed.ts'
import { esPerfilPersonal, guardiaCuentaAgente, guardiaHerramienta, personaAdmitida, rolPublico } from '../src/cumplimiento.ts'
import { anotarPersona } from '../src/fichas.ts'

const T = new Date('2026-12-21T10:00:00').getTime()

test('Fragua #449: el feed se criba del 1 al 12 y cada tramo hace lo suyo', async () => {
  const db = abrir(':memory:')
  assert.deepEqual([1, 3, 4, 6, 7, 9, 10, 12].map(tramoDe), ['slop', 'slop', 'ok', 'ok', 'audio', 'audio', 'accion', 'accion'])
  const r = sumarFuente(db, 'r/typescript')
  const x = sumarFuente(db, '@ruidoso')
  const proyecto = Number(db.prepare(`INSERT INTO entidades (tipo, nombre, creada_en) VALUES ('proyecto', 'Balcón verde', ?)`).run(T).lastInsertRowid)
  _probarFeed(async (_db, f) => f.plataforma === 'x'
    ? [{ url: 'https://x.com/ruidoso/status/1', titulo: 'Hilo de humo', autor: '@ruidoso' }]
    : Array.from({ length: 4 }, (_, i) => ({ url: `https://reddit.com/r/typescript/${i}`, titulo: `post ${i}`, autor: `u/autor${i}` })))
  await recolectar(db, T)
  const idDe = (url: string) => (db.prepare('SELECT id FROM feed_items WHERE url = ?').get(url) as { id: number }).id

  // 1–3: silencia la cuenta; si la fuente es esa cuenta, además se deja de seguir. Se puede devolver.
  const slop = await cribarItem(db, idDe('https://x.com/ruidoso/status/1'), { valor: 2 }, T)
  assert.equal(slop.tramo, 'slop')
  assert.match(slop.hecho[0], /silencié a @ruidoso \(y dejé de seguirla\)/)
  assert.equal((db.prepare('SELECT activa FROM feed_fuentes WHERE id = ?').get(x.id) as any).activa, 0)
  assert.deepEqual(silenciadas(db).map((s) => s.cuenta), ['ruidoso'])
  // Un autor de Reddit se silencia sin dejar el subreddit, y no vuelve a entrar.
  await cribarItem(db, idDe('https://reddit.com/r/typescript/0'), { valor: 1 }, T)
  assert.equal((db.prepare('SELECT activa FROM feed_fuentes WHERE id = ?').get(r.id) as any).activa, 1)
  _probarFeed(async () => [{ url: 'https://reddit.com/r/typescript/9', titulo: 'otra vez él', autor: 'u/autor0' }])
  assert.equal((await recolectar(db, T + 1)).nuevos, 0, 'lo de una cuenta silenciada no entra')
  assert.equal(devolverCuenta(db, 'x', '@ruidoso').ok, true)
  assert.equal((db.prepare('SELECT activa FROM feed_fuentes WHERE id = ?').get(x.id) as any).activa, 1, 'devolverla vuelve a seguirla')

  // 4–6: se guarda; los tags que son proyectos quedan vinculados a la pieza.
  const ok = await cribarItem(db, idDe('https://reddit.com/r/typescript/1'), { valor: 5, comentario: 'sirve para el riego', tags: '#Balcón verde' }, T)
  assert.equal(ok.tramo, 'ok')
  assert.ok(ok.piezaId)
  assert.deepEqual(ok.item.tags, ['Balcón verde'])
  const ok2 = await cribarItem(db, idDe('https://reddit.com/r/typescript/1'), { valor: 5, tags: '#Balcón verde #riego' }, T)
  assert.deepEqual(ok2.item.tags, ['Balcón verde', 'riego'])
  assert.deepEqual(ok2.hecho, ['anotado'], 'volver a cribar en el mismo tramo no repite el efecto')
  assert.deepEqual(JSON.parse((db.prepare('SELECT entidades FROM corpus WHERE id = ?').get(ok.piezaId) as any).entidades), [proyecto])
  assert.equal(ok.item.puntaje, 3, 'el 1–6 sigue lleno (la mitad, para arriba) para el ranking')

  // 7–9 sin audio (Reddit): se guarda y lo dice.
  const audio = await cribarItem(db, idDe('https://reddit.com/r/typescript/2'), { valor: 8 }, T)
  assert.match(audio.hecho[0], /no trae audio/)

  // 10–12: queda en Tareas humanas, con lo que se puede hacer; nada se publica solo.
  const accion = await cribarItem(db, idDe('https://reddit.com/r/typescript/3'), { valor: 12, signo: -1, comentario: 'esto está mal', agente: 'La Jardinera' }, T)
  assert.equal(accion.signo, -1)
  const tarea = db.prepare(`SELECT titulo, detalle, destino, prioridad FROM propuestas WHERE origen = 'feed'`).get() as any
  assert.equal(tarea.destino, 'humanas')
  assert.equal(tarea.prioridad, 'alta')
  assert.match(tarea.titulo, /^Feed 12\/12: post 3/)
  assert.match(tarea.detalle, /negativo.*comentar o derivar.*La Jardinera/s)
  const again = await cribarItem(db, idDe('https://reddit.com/r/typescript/3'), { valor: 11, signo: -1 }, T)
  assert.deepEqual(again.hecho, ['anotado'])
  assert.equal((db.prepare(`SELECT COUNT(*) AS n FROM propuestas WHERE origen = 'feed'`).get() as any).n, 1, 'sin tareas duplicadas')

  await assert.rejects(cribarItem(db, idDe('https://reddit.com/r/typescript/3'), { valor: 13 }, T), /del 1 al 12/)
  assert.ok(feedDe(db).length >= 1)
})

test('Fragua #454: compliance — roles públicos, sin rastrear personas, cuentas de agentes identificadas y sin masa', () => {
  const db = abrir(':memory:')
  // Roles públicos de empresa sí; empleados no.
  assert.ok(['CEO', 'Cofundadora', 'Administrador único', 'Directora general', 'Presidente del consejo', 'Founder & CTO'].every(rolPublico))
  assert.ok(!['Desarrollador', 'Recepcionista', 'Analista de datos', 'empleado', ''].some(rolPublico))
  const ent = Number(db.prepare(`INSERT INTO entidades (tipo, nombre, creada_en) VALUES ('empresa', 'Acme', ?)`).run(T).lastInsertRowid)
  assert.ok(anotarPersona(db, ent, { nombre: 'Ana Pérez', rol: 'CEO', fuente: 'https://acme.example/equipo' }, T))
  assert.equal(anotarPersona(db, ent, { nombre: 'Juan Gómez', rol: 'Analista junior', fuente: 'https://acme.example/equipo' }, T), null, 'nada de fichas de empleados')
  assert.ok(anotarPersona(db, ent, { nombre: 'Juan Gómez', rol: 'Analista junior', fuente: 'a mano' }, T), 'lo que él anota a mano entra')
  assert.ok(personaAdmitida(db, { nombre: 'X', rol: 'socio fundador' }))

  // Los perfiles personales en redes: un agente no los lee ni busca personas.
  assert.ok(esPerfilPersonal('https://www.linkedin.com/in/alguien/'))
  assert.ok(esPerfilPersonal('https://instagram.com/alguien'))
  assert.ok(!esPerfilPersonal('https://www.linkedin.com/company/acme/'))
  assert.ok(!esPerfilPersonal('https://instagram.com/p/abc123'))
  assert.ok(!esPerfilPersonal('https://x.com/alguien/status/1'))
  const agente = { db, mision: { agenteId: 'ag1' }, lecturaMax: 8 }
  assert.match(guardiaHerramienta('leer_pagina', { url: 'https://www.linkedin.com/in/alguien/' }, agente)!, /Compliance/)
  assert.match(guardiaHerramienta('buscar_en', { plataforma: 'linkedin', consulta: 'personas: Juan Gómez Acme' }, agente)!, /no busca personas/)
  assert.equal(guardiaHerramienta('buscar_en', { plataforma: 'linkedin', consulta: 'personas: CEO de Acme' }, agente), null, 'un rol público, sí')
  assert.equal(guardiaHerramienta('leer_pagina', { url: 'https://www.linkedin.com/company/acme/' }, agente), null)
  assert.equal(guardiaHerramienta('leer_pagina', { url: 'https://www.linkedin.com/in/alguien/' }, { db }), null, 'a él (su charla) no se lo frena')
  assert.equal((db.prepare('SELECT COUNT(*) AS n FROM cumplimiento_bloqueos').get() as any).n, 3, 'lo frenado queda registrado')

  // Cuentas de agentes: una por agente y red, un tope por red, y en libre solo identificada y por API.
  const api = { mastodon: {} }
  const ins = db.prepare(`INSERT INTO cuentas (red, usuario, modo, reglas, activa, creada_en, agente_id) VALUES ('mastodon', ?, 'redacta', '{}', 1, ?, ?)`)
  ins.run('@a', T, 'ag1')
  assert.match(guardiaCuentaAgente(db, { red: 'mastodon', agenteId: 'ag1', modo: 'redacta', conector: 'manual' }, api)!, /ya tiene una cuenta/)
  ins.run('@b', T, 'ag2'); ins.run('@c', T, 'ag3')
  assert.match(guardiaCuentaAgente(db, { red: 'mastodon', agenteId: 'ag4', modo: 'redacta', conector: 'manual' }, api)!, /tope es 3/)
  assert.match(guardiaCuentaAgente(db, { red: 'bluesky', agenteId: 'ag1', modo: 'libre', conector: 'mastodon' }, api)!, /dice que es un agente/)
  assert.match(guardiaCuentaAgente(db, { red: 'bluesky', agenteId: 'ag1', modo: 'libre', conector: 'manual', identificada: true }, api)!, /API oficial/)
  assert.equal(guardiaCuentaAgente(db, { red: 'bluesky', agenteId: 'ag1', modo: 'libre', conector: 'mastodon', identificada: true }, api), null)
  assert.equal(guardiaCuentaAgente(db, { red: 'mastodon', agenteId: null, modo: 'libre', conector: 'manual' }, api), null, 'sus cuentas, como siempre')
})
