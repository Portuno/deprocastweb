import { test } from 'node:test'
import assert from 'node:assert/strict'
import { abrir, ajuste } from '../src/db.ts'
import { cambiarDestino, destinoDe, destinosConCuenta, noSeForjaPropuesta, proponerAMano, repoMovil, repoWeb } from '../src/fragua-destinos.ts'
import { propuestasParaForjar } from '../src/fragua.ts'
import { _probarCommits, revisarCommits } from '../src/fragua-commits.ts'
import { fichaDeMastropiero, seccionesDe } from '../src/mastropiero-ficha.ts'
import { HERRAMIENTAS } from '../src/chat/herramientas.ts'

test('Fragua en tres secciones: el destino dicho manda; si no, el texto (el teléfono primero, el cerebro por su título)', () => {
  assert.equal(destinoDe('movil', 'liga', 'cualquier cosa'), 'movil')
  assert.equal(destinoDe('móvil', null, ''), 'movil')
  assert.equal(destinoDe(null, 'vida', 'Menú del APK\nque se vea todo'), 'movil')
  assert.equal(destinoDe(null, 'chat', 'Arreglar el menú de Fragua Mobile'), 'movil', 'lo del teléfono gana aunque sea del chat')
  assert.equal(destinoDe(null, 'chat', 'Tope de largo por canal'), 'mastropiero', 'la categoría chat es del cerebro')
  assert.equal(destinoDe(null, 'liga', 'Contextualizar el tema antes de buscar\n…'), 'mastropiero')
  assert.equal(destinoDe(null, 'liga', 'La liga falla\nMastropiero lo notó'), 'web', 'que el detalle nombre a Mastropiero no lo vuelve del cerebro')
  assert.equal(destinoDe(null, 'pantalla', 'Botón de archivos\nGALERÍA · CÁMARA apretado'), 'movil')
  assert.equal(destinoDe(null, 'pantalla', 'Botón de archivos en la web'), 'web')
  assert.equal(destinoDe('otra', 'vida', 'La Línea duplica hechos'), 'web')
})

test('Fragua en tres secciones: anotar a mano, pasar de sección con registro y contar por sección', () => {
  const db = abrir(':memory:')
  const a = proponerAMano(db, { titulo: 'Botonera del Hoy en el teléfono', detalle: 'Un botón que abre seis', destino: 'movil' })
  const b = proponerAMano(db, { titulo: 'Que conteste más corto', detalle: '' })
  return Promise.all([a, b]).then(([pa, pb]) => {
    assert.equal(pa.destino, 'movil')
    assert.equal(pb.destino, 'mastropiero')
    assert.equal(pb.area, 'chat')
    assert.throws(() => cambiarDestino(db, pb.id, 'cualquiera', 'a mano'), /uno de estos/)
    assert.deepEqual(cambiarDestino(db, pb.id, 'web', 'a mano'), { id: pb.id, destino: 'web', cambio: true })
    const reg = db.prepare('SELECT de, a, por FROM propuestas_areas WHERE propuesta_id = ?').get(pb.id) as any
    assert.deepEqual({ ...reg }, { de: 'destino:mastropiero', a: 'destino:web', por: 'a mano' })
    const cuenta = Object.fromEntries(destinosConCuenta(db).map((d) => [d.id, d.abiertas]))
    assert.deepEqual(cuenta, { web: 1, movil: 1, desktop: 0, mastropiero: 0, proyectos: 0, humanas: 0, edificios: 0 })
    assert.match(noSeForjaPropuesta(db, pa.id) ?? '', /no se forjan acá/)
    assert.equal(noSeForjaPropuesta(db, pb.id), null)
    // La Fragua de noche se saltea las del teléfono sin gastar el lugar de otra.
    assert.deepEqual(propuestasParaForjar(db, 1).map((p) => p.id), [pb.id])
  })
})

test('Fragua en tres secciones: los repos salen de MASTRO_REPO (o del origin) y el del móvil, del mismo dueño', () => {
  const antes = { w: process.env.MASTRO_REPO, m: process.env.MASTRO_REPO_MOVIL }
  try {
    process.env.MASTRO_REPO = 'alguien/web'
    delete process.env.MASTRO_REPO_MOVIL
    assert.equal(repoWeb(), 'alguien/web')
    assert.equal(repoMovil(), 'alguien/depromobile')
    process.env.MASTRO_REPO_MOVIL = 'otro/app'
    assert.equal(repoMovil(), 'otro/app')
  } finally {
    if (antes.w == null) delete process.env.MASTRO_REPO; else process.env.MASTRO_REPO = antes.w
    if (antes.m == null) delete process.env.MASTRO_REPO_MOVIL; else process.env.MASTRO_REPO_MOVIL = antes.m
  }
})

test('Fragua en tres secciones: un commit del repo del móvil que dice «Fragua #N» la cierra, con su propia marca', async () => {
  const db = abrir(':memory:')
  const { id } = await proponerAMano(db, { titulo: 'Menú del APK', detalle: '', destino: 'movil' })
  const commit = (sha: string, mensaje: string, fecha: string) => ({ sha, url: `https://github.com/x/app/commit/${sha}`, autor: 'yo', fecha, mensaje })
  _probarCommits(async () => [], async () => [commit('abc1234', `Menú con todo a la vista (Fragua #${id})`, '2026-12-02T10:00:00Z')])
  try {
    const r = await revisarCommits(db, Date.parse('2026-12-02T12:00:00Z'))
    assert.deepEqual(r.cerradas, [id])
    assert.equal(r.delMovil, 1)
    assert.equal((db.prepare('SELECT estado, cerrada_por FROM propuestas WHERE id = ?').get(id) as any).cerrada_por, 'commit')
    assert.match(ajuste(db, 'fragua_commits_movil_desde')!, /^2026-12-02T09:59/)
    assert.equal(ajuste(db, 'fragua_commits_desde'), null, 'sin commits de la web, su marca no se mueve')
  } finally { _probarCommits(async () => []) }
})

test('La página de Mastropiero: sale del prompt, la voz, la personalidad, las herramientas y los modelos que corren', async () => {
  const db = abrir(':memory:')
  const { id } = await proponerAMano(db, { titulo: 'Que conteste más corto por WhatsApp', detalle: '', destino: 'mastropiero' })
  await proponerAMano(db, { titulo: 'Menú del APK', detalle: '', destino: 'movil' })
  const f = fichaDeMastropiero(db)
  assert.match(f.retrato, /^Sos Mastropiero\./)
  assert.ok(f.voz.reglas.length >= 8)
  assert.ok(f.voz.ejemplo.pregunta && f.voz.ejemplo.mal && f.voz.ejemplo.bien)
  assert.ok(f.reglas.length >= 20)
  assert.ok(f.reglas.some((r) => r.siempre) && f.reglas.some((r) => !r.siempre), 'unas reglas van siempre y otras con su tema')
  assert.equal(f.herramientas.total, HERRAMIENTAS.length)
  assert.ok(f.herramientas.nucleo.length > 10 && f.herramientas.grupos.length > 5)
  assert.equal(f.modelos.cadenas.length, 5)
  assert.ok(f.modelos.cadenas.every((c) => c.modelos.length >= 1))
  assert.ok(f.contexto.fijo.tokens > 1000, 'lo fijo del prompt es lo largo')
  assert.deepEqual(f.fragua.abiertas.map((p) => p.id), [id], 'su sección: solo lo del cerebro')
  assert.ok(f.prompt.fijo.includes('Cómo trabajás'))
})

test('La página de Mastropiero: el documento de personalidad, en secciones con sus viñetas', () => {
  const s = seccionesDe('Personalidad: el compositor\n\nUsted es alguien.\nCómo es\n- Serio.\n- Orgulloso:\n  - de todo;\nCómo trabaja (esto manda)\n- Lo útil primero.')
  assert.deepEqual(s.map((x) => x.titulo), ['Personalidad: el compositor', 'Cómo es', 'Cómo trabaja (esto manda)'])
  assert.deepEqual(s[0].parrafos, ['Usted es alguien.'])
  assert.deepEqual(s[1].vinetas, ['Serio.', 'Orgulloso: · de todo;'])
})

test('Fragua #465: forjar algo del móvil no es un error: queda abierta para su repo y se dice a quién va', async () => {
  const db = abrir(':memory:')
  const p = await proponerAMano(db, { titulo: 'Llamada en vivo del teléfono', detalle: 'Que se vea el nivel del micrófono', destino: 'movil' })
  const h = HERRAMIENTAS.find((x) => x.nombre === 'forjar_mejora')!
  const r: any = await h.ejecutar({ propuesta: p.id }, { db } as any)
  assert.equal(r.error, undefined, 'no cuenta como fallo de la herramienta')
  assert.equal(r.otro_repo, true)
  assert.equal(r.estado, 'abierta')
  assert.match(r.aviso, /no se forja/)
  assert.match(h.resumen!({ propuesta: p.id }, r), /para su repo/)
})

test('Desktop (22/12/2026): su propia sección y módulo; no se forja acá, va a Cursor', async () => {
  const db = abrir(':memory:')
  const { moduloDeFila, cambiarModulo, noSeForjaPorModulo } = await import('../src/fragua-modulos.ts')
  // El título manda: el detalle de Desktop nombra al móvil al pasar y no la lleva al móvil.
  assert.equal(destinoDe(null, 'pantalla', 'Edificios interactivos en Deprocast Desktop\nEspacios: Deprocast Web, Deprocast Mobile, Deprorust'), 'desktop')
  assert.equal(destinoDe('movil', null, 'Algo en Deprocast Desktop'), 'movil', 'lo elegido a mano se respeta')
  assert.equal(moduloDeFila({ titulo: 'Tareas por rubro, manejado desde Deprocast Desktop' }), 'deprocastdesktop')
  assert.equal(moduloDeFila({ destino: 'desktop', titulo: 'Un panel nuevo' }), 'deprocastdesktop')

  const r = db.prepare(`INSERT INTO propuestas (titulo, detalle, area, destino, modulo, estado, creada_en) VALUES ('Edificios en Desktop', 'x', 'pantalla', 'movil', 'deprocastweb', 'abierta', 1)`).run()
  const id = Number(r.lastInsertRowid)
  assert.equal(cambiarDestino(db, id, 'desktop', 'a mano').destino, 'desktop')
  assert.equal(cambiarModulo(db, id, 'deprocastdesktop', 'a mano').modulo, 'deprocastdesktop')
  assert.match(noSeForjaPropuesta(db, id)!, /Desktop no se forjan acá[\s\S]*Cursor/)
  assert.match(noSeForjaPorModulo(db, id)!, /Cursor/)
  const d = destinosConCuenta(db).find((x) => x.id === 'desktop')!
  assert.equal(d.abiertas, 1)
  assert.equal(d.nombre, 'Desktop')
  const h = HERRAMIENTAS.find((x) => x.nombre === 'proponer_mejora')!
  assert.ok(JSON.stringify(h.parametros).includes('desktop'))
})
