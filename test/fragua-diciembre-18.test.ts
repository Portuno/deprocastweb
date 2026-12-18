import { test } from 'node:test'
import assert from 'node:assert/strict'

process.env.TZ = 'Europe/Madrid'
process.env.NAN_API_KEY = 'test'
process.env.MASTRO_SIN_FIRECRAWL = '1'

const { abrir } = await import('../src/db.ts')
const { _probarLector } = await import('../src/lector/index.ts')
const { _probarExplorar } = await import('../src/explorar/index.ts')
const { HERRAMIENTAS, ejecutarHerramienta, normalizarArgumentos, _olvidarNoExiste } = await import('../src/chat/herramientas.ts')
const { consultaMalArmada, clasificar } = await import('../src/fallos.ts')

test('Fragua #446: leer_pieza sin id o con un id en texto no llega a SQLite; con un link, lee el link', async () => {
  _olvidarNoExiste()
  const db = abrir(':memory:')
  const ctx = { db, conversacionId: 3 } as any
  const id = Number(db.prepare(`INSERT INTO corpus (fuente, titulo, contenido, estado, creado_en) VALUES ('nota', 'La pieza', 'contenido de prueba', 'disponible', 1)`).run().lastInsertRowid)

  // «#id» y «"id"» se leen como el número.
  for (const crudo of [`"#${id}"`, `"${id}"`, `[${id}]`, `"pieza ${id}"`]) {
    const r: any = await ejecutarHerramienta(HERRAMIENTAS, 'leer_pieza', `{"id": ${crudo}}`, ctx)
    assert.equal(r.ok, true, crudo)
    assert.equal(r.resultado.id, id)
  }
  // Sin id: un error que dice cuál falta, no «cannot be bound to SQLite parameter 1».
  const sin: any = await ejecutarHerramienta(HERRAMIENTAS, 'leer_pieza', '{"pieza": "x"}', ctx)
  assert.equal(sin.ok, false)
  assert.match(sin.resultado.error, /le falta «id» \(llegó «pieza», que no es suyo\)/)
  assert.doesNotMatch(sin.resultado.error, /SQLite/)
  const raro: any = await ejecutarHerramienta(HERRAMIENTAS, 'leer_pieza', '{"id": {"n": 4}}', ctx)
  assert.match(raro.resultado.error, /«id» tiene que ser un número/)

  // Con {url} (lo que mostró el registro): si la lista tiene leer_pagina, lee el link.
  _probarLector(async () => new Response('{"ok":true,"libros":["uno"]}', { status: 200, headers: { 'content-type': 'application/json' } }))
  const conUrl: any = await ejecutarHerramienta(HERRAMIENTAS, 'leer_pieza', JSON.stringify({ url: 'https://archive.org/advancedsearch.php?q=x&output=json' }), ctx)
  assert.equal(conUrl.ok, true)
  assert.match(conUrl.resultado.texto ?? JSON.stringify(conUrl.resultado), /libros/)
  // Sin leer_pagina en la lista (un agente de solo lectura): el error lo dice.
  const soloLeer = HERRAMIENTAS.filter((h) => h.nombre === 'leer_pieza')
  const r2: any = await ejecutarHerramienta(soloLeer, 'leer_pieza', JSON.stringify({ url: 'https://x.org' }), ctx)
  assert.match(r2.resultado.error, /para un link es leer_pagina/)
  assert.equal((db.prepare(`SELECT COUNT(*) AS n FROM errores WHERE codigo = 'base_de_datos'`).get() as any).n, 0)

  // El normalizador solo: booleanos en texto, vacíos y opcionales.
  const h = { nombre: 'x', parametros: { type: 'object', properties: { n: { type: 'integer' }, b: { type: 'boolean' } }, required: [] } } as any
  assert.deepEqual(normalizarArgumentos(h, { n: '12.7', b: 'true' }), { args: { n: 12, b: true } })
  assert.deepEqual(normalizarArgumentos(h, { n: '', b: null }), { args: {} })
})

test('Fragua #447: el 400 de una API (un parámetro que no vale) no lo tapa el error de otro lector; la consulta mal armada se explica', async () => {
  _olvidarNoExiste()
  // Jina y Exa devuelven lo que el registro mostró: el link re-codificado rompe la consulta de archive.org.
  _probarExplorar(async () => new Response('{"error":"a structure was opened but not closed (group open at position 1)"}', { status: 200, headers: { 'content-type': 'application/json' } }))
  const pedidas: string[] = []
  _probarLector(async (url) => {
    pedidas.push(url)
    const u = new URL(url)
    if (u.searchParams.has('outs')) return new Response('{"error":"[UNSUPPORTED_VALUE] A requested parameter has an inappropriate value 5 for request parameter outs"}', { status: 400, headers: { 'content-type': 'application/json' } })
    return new Response('{"response":{"numFound":1,"docs":[{"identifier":"chiron-healing","title":"Chiron and the Healing Journey"}]}}', { status: 200, headers: { 'content-type': 'application/json' } })
  })
  const url = 'https://archive.org/advancedsearch.php?q=%22Chiron+and+the+Healing+Journey%22&fl%5B%5D=identifier&outs=5&output=json'
  const r: any = (await ejecutarHerramienta(HERRAMIENTAS, 'leer_pagina', JSON.stringify({ url }), { db: abrir(':memory:'), conversacionId: null } as any)).resultado
  assert.equal(r.error, undefined, JSON.stringify(r))
  assert.match(r.texto ?? JSON.stringify(r), /chiron-healing/)
  assert.match(r.aviso, /rechazaba el parámetro «outs»/)
  assert.ok(pedidas.every((p) => p.includes('%22Chiron') || p.includes('Chiron')))

  // Si lo que vuelve es un error de sintaxis de la consulta, se dice qué hacer y sin repetir el mensaje.
  _probarLector(async () => new Response('{"error":"a structure was opened but not closed (group open at position 1)"}', { status: 200, headers: { 'content-type': 'application/json' } }))
  _olvidarNoExiste()
  const r2: any = (await ejecutarHerramienta(HERRAMIENTAS, 'leer_pagina', JSON.stringify({ url: 'https://archive.org/advancedsearch.php?q=%22x&output=json' }), { db: abrir(':memory:'), conversacionId: null } as any)).resultado
  assert.match(r2.error, /no entendió la consulta/)
  assert.doesNotMatch(r2.error, /\(a structure was opened.*\): a structure/)
  assert.match(consultaMalArmada('Unclosed group near index 1')!, /sin comillas ni paréntesis/)
  assert.equal(consultaMalArmada('La página respondió 500'), null)
  assert.equal(clasificar('a structure was opened but not closed (group open at position 1)').codigo, 'entrada_mala')
})

test('Fragua #443: el mismo texto no cuenta dos veces: al entrar queda retirado y lo de antes se junta por tandas', async () => {
  const { insertar, leerPieza } = await import('../src/corpus.ts')
  const rep = await import('../src/corpus-repetidas.ts')
  const db = abrir(':memory:')
  const texto = 'Hoy pensé que el proyecto del fotógrafo necesita un guion corto, de tres escenas, antes del estreno.'
  // La normalización ignora tildes, mayúsculas y puntuación; lo corto no tiene huella.
  assert.equal(rep.huellaDeTexto(texto), rep.huellaDeTexto('HOY pense que el proyecto del fotografo necesita un guion corto de tres escenas antes del estreno'))
  assert.equal(rep.huellaDeTexto('ok, dale'), null)

  const a = insertar(db, { fuente: 'operador', titulo: 'Nota', contenido: texto, origenId: 'wa:1' })!
  const b = insertar(db, { fuente: 'operador', titulo: 'La misma, por Drive', contenido: texto.toUpperCase(), origenId: 'drive:9' })!
  assert.equal(leerPieza(db, a)!.estado, 'crudo')
  const pb = leerPieza(db, b)!
  assert.equal(pb.estado, 'retirada')
  assert.equal((pb.meta as any).repetida_de, a)
  // La carga se puede repetir: el origen ya está y no entra otra.
  assert.equal(insertar(db, { fuente: 'operador', titulo: 'x', contenido: texto, origenId: 'drive:9' }), null)
  // Lo corto no se toma por repetido.
  const c1 = insertar(db, { fuente: 'operador', titulo: 'x', contenido: 'ok', origenId: 'wa:2' })!
  const c2 = insertar(db, { fuente: 'operador', titulo: 'x', contenido: 'ok', origenId: 'wa:3' })!
  assert.notEqual(leerPieza(db, c2)!.estado, 'retirada')
  assert.ok(c1)

  // Si al repetido le cambia el texto (llegó la transcripción que faltaba), vuelve: ya no es el mismo.
  db.prepare('UPDATE corpus SET contenido = ? WHERE id = ?').run('Ahora es otra cosa, con otra transcripción entera y distinta de la primera nota.', b)
  const vuelta = leerPieza(db, b)!
  assert.equal(vuelta.estado, 'crudo')
  assert.equal((vuelta.meta as any)?.repetida_de, undefined)
  assert.equal((db.prepare('SELECT huella FROM corpus WHERE id = ?').get(b) as any).huella, null)

  // Lo de antes (sin huella, entrado por otro camino): la pasada pone huellas y junta. Queda la cribada; pasa el peso y las entidades.
  const viejo = db.prepare(`INSERT INTO corpus (fuente, titulo, contenido, estado, creado_en, entidades) VALUES ('nota', ?, ?, ?, 1, ?)`)
  const otro = 'Una idea vieja sobre la liga de agentes que se repitió tres veces por exportaciones distintas del chat.'
  const v1 = Number(viejo.run('v1', otro, 'crudo', '[11]').lastInsertRowid)
  const v2 = Number(viejo.run('v2', otro + ' ', 'disponible', '[12]').lastInsertRowid)
  const v3 = Number(viejo.run('v3', otro.toLowerCase(), 'crudo', null).lastInsertRowid)
  db.prepare('UPDATE corpus SET peso = 5 WHERE id = ?').run(v3)
  const antes = rep.conteoRepetidas(db)
  assert.ok(antes.sinHuella >= 3)
  const r = await rep.pasadaRepetidas(db, { ahora: 5 })
  assert.equal(r.grupos, 1)
  assert.equal(r.retiradas, 2)
  assert.equal(r.porJuntar, 0)
  assert.equal(r.sinHuella, 0)
  assert.equal(leerPieza(db, v3)!.estado, 'crudo') // la cribada queda
  for (const id of [v1, v2]) {
    const p = leerPieza(db, id)!
    assert.equal(p.estado, 'retirada')
    assert.equal((p.meta as any).repetida_de, v3)
    assert.match((p.meta as any).retirada.motivo, new RegExp(`repetida de #${v3}`))
  }
  assert.deepEqual([...leerPieza(db, v3)!.entidades].sort(), [11, 12])
  const { marcador } = await import('../src/criba.ts')
  assert.equal(marcador(db).repetidas, 2)
  // Desde el chat: el conteo y juntar.
  const t: any = (await ejecutarHerramienta(HERRAMIENTAS, 'piezas_repetidas', '{}', { db, conversacionId: null } as any)).resultado
  assert.equal(t.retiradasPorRepetidas, 2)
  assert.equal(t.porJuntar, 0)
})

test('Fragua #453: 72 arquetipos = 72 dominios de la Academia, uno a uno, y se ven los que quedan sin pareja', async () => {
  const a = await import('../src/arquetipos.ts')
  const db = abrir(':memory:')
  a._probarDominios(Array.from({ length: 72 }, (_, i) => ({ id: `d${i + 1}`, nombre: i === 0 ? 'Economía doméstica' : `Dominio ${i + 1}` })))
  try {
    let p = a.parejasDominios(db)
    assert.equal(p.parejas, 0)
    assert.equal(p.sinDominio.length, 72)
    assert.equal(p.dominiosLibres.length, 72)
    // Por nombre (sin tildes) o por id.
    assert.equal(a.fijarFicha(db, 5, { dominio: 'economia domestica' }).dominio, 'd1')
    a.fijarFicha(db, 6, { dominio: 'd2' })
    assert.throws(() => a.fijarFicha(db, 7, { dominio: 'd1' }), /ya es del arquetipo 5/)
    assert.throws(() => a.fijarFicha(db, 7, { dominio: 'Astrología de bolsillo' }), /no es un dominio de la Academia/)
    // Re-guardar la propia ficha con su dominio no choca consigo misma; otros campos no lo borran.
    assert.equal(a.fijarFicha(db, 5, { dominio: 'd1', maneja: 'la casa' }).dominio, 'd1')
    assert.equal(a.fijarFicha(db, 5, { ejemplo: 'x' }).dominio, 'd1')
    p = a.parejasDominios(db)
    assert.equal(p.parejas, 2)
    assert.ok(!p.sinDominio.includes(5) && p.sinDominio.includes(7))
    assert.ok(!p.dominiosLibres.some((d) => d.id === 'd1'))
    assert.equal(p.completo, false)
    // Una ficha vieja con un dominio que la Academia ya no tiene: queda para corregir.
    db.prepare('UPDATE arquetipo_fichas SET dominio = ? WHERE n = 6').run('viejo')
    assert.ok(a.revisarPlantel(db).some((x) => x.n === 6 && /no está en la Academia/.test(x.problema)))
    for (let i = 1; i <= 72; i++) db.prepare(`INSERT INTO arquetipo_fichas (n, dominio, actualizada_en) VALUES (?, ?, 1) ON CONFLICT (n) DO UPDATE SET dominio = excluded.dominio`).run(i, `d${i}`)
    assert.equal(a.parejasDominios(db).completo, true)
    const v: any = (await ejecutarHerramienta(HERRAMIENTAS, 'ver_plantel', '{}', { db, conversacionId: null } as any)).resultado
    assert.equal(v.dominios.parejas, 72)
  } finally { a._probarDominios(undefined) }
})

test('Fragua #388: el caché de vectores de los quántomos se llena una sola vez aunque lo pidan dos a la vez', async () => {
  const { crearQuantomo, cercanosAVector } = await import('../src/quantomos.ts')
  const db = abrir(':memory:')
  const vec = (v: number[]) => { const n = Math.hypot(...v); return Buffer.from(new Float32Array(v.map((x) => x / n)).buffer) }
  // Más de una tanda (200), para que el llenado suelte el turno en el medio.
  for (let i = 0; i < 450; i++) {
    const id = crearQuantomo(db, { texto: `Idea número ${i}`, origenId: `t:${i}` }, 1)!
    db.prepare(`INSERT INTO vec_items (tipo, id, modelo, vec, en) VALUES ('quantomo', ?, 'juguete', ?, 1)`).run(id, vec([1, i / 450, 0, 0]))
  }
  const v = new Float32Array([1, 0, 0, 0])
  const [a, b] = await Promise.all([cercanosAVector(db, v, 1000), cercanosAVector(db, v, 1000)])
  assert.equal(a.length, 450)
  assert.equal(new Set(a.map((x) => x.id)).size, 450, 'sin vectores repetidos')
  assert.deepEqual(a, b)
})

test('Fragua #388: la traba se atribuye a lo que corrió en el hueco del bloqueo, no al tramo ocupado más largo', async () => {
  const { trabasDe } = await import('../src/trabas.ts')
  const marco = (id: number, functionName: string, url: string, children: number[] = [], lineNumber = 9) => ({ id, callFrame: { functionName, url, lineNumber }, children })
  // Un índice que cede cada 10 ms (nunca idle, 12 s ocupado) y, en el medio, 1,5 s de otra función que no suelta.
  const secuencia = [...Array(600).fill(4), ...Array(150).fill(5), ...Array(600).fill(4)]
  const p = {
    nodes: [marco(1, '(root)', '', [2, 3]), marco(2, '(idle)', ''), marco(3, 'tic', 'file:///app/src/servidor-app.ts', [4, 5], 99),
      marco(4, 'indice', 'file:///app/src/semantica.ts', [], 198), marco(5, 'seccionesDe', 'file:///app/src/informe.ts', [], 39)],
    samples: secuencia, timeDeltas: secuencia.map(() => 10_000), startTime: 1_000_000,
  }
  // Sin intervalo: como antes, el tramo más largo (todo) y la culpa al índice.
  assert.match(trabasDe(p as any, 1000)[0].codigo[0].donde, /indice/)
  // Con el hueco del bloqueo (de 6 s a 7,5 s): la culpa es de seccionesDe.
  const desde = 1_000_000 + 600 * 10_000, hasta = desde + 150 * 10_000
  const [t] = trabasDe(p as any, 1000, [{ desde, hasta }])
  assert.equal(t.ms, 1500)
  assert.equal(t.codigo[0].donde, 'src/informe.ts:40 seccionesDe')
  assert.ok(t.codigo[0].pct >= 99) // la muestra del borde puede ser del índice
  // Un intervalo sin muestras (otro reloj): vuelve a lo de antes.
  assert.match(trabasDe(p as any, 1000, [{ desde: 1, hasta: 5 }])[0].codigo[0].donde, /indice/)
})

test('Fragua #388: los conteos de todo el corpus ajustan su tramo al tiempo que tardan', async () => {
  const { sumarPorTramos } = await import('../src/reproceso.ts')
  const pasos: number[] = []
  // Cada id «cuesta» 0,1 ms: 2000 ids son 200 ms, así que el tramo se achica hasta quedar por debajo de 40 ms.
  const total = await sumarPorTramos(20_000, 2000, (d, h) => {
    pasos.push(h - d)
    const fin = performance.now() + (h - d) * 0.1
    while (performance.now() < fin) { /* trabajo */ }
    return h - d
  })
  assert.ok(total >= 20_000)
  assert.ok(pasos.at(-1)! <= 500, `el tramo se achicó: ${pasos.slice(0, 6).join(', ')}…`)
  // Lo barato crece.
  const rapidos: number[] = []
  await sumarPorTramos(100_000, 500, (d, h) => { rapidos.push(h - d); return 0 })
  assert.ok(Math.max(...rapidos) === 8000)
})

test('Fragua #388: el precalentado deja listos los vectores de los recuerdos y el índice de pasajes', async () => {
  const sem = await import('../src/semantica.ts')
  const db = abrir(':memory:')
  const vec = (v: number[]) => Buffer.from(new Float32Array(v).buffer)
  for (let i = 1; i <= 1200; i++) db.prepare(`INSERT INTO vec_items (tipo, id, modelo, vec, en) VALUES ('memoria', ?, 'juguete', ?, 1)`).run(i, vec([1, i, 0, 0]))
  await sem.calentarSemantica(db)
  const prep = db.prepare.bind(db)
  let lecturas = 0
  ;(db as any).prepare = (sql: string) => { if (/SELECT id, vec FROM vec_items/.test(sql)) lecturas++; return prep(sql) }
  assert.equal(sem.vectoresDe(db, 'memoria').size, 1200)
  assert.equal(lecturas, 0, 'ya estaba en memoria: no relee la tabla')
  // Uno nuevo después: se lee solo ese.
  ;(db as any).prepare = prep
  db.prepare(`INSERT INTO vec_items (tipo, id, modelo, vec, en) VALUES ('memoria', 5000, 'juguete', ?, 1)`).run(vec([0, 1, 0, 0]))
  assert.equal(sem.vectoresDe(db, 'memoria').size, 1201)
})
