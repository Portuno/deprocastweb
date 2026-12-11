import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

process.env.TZ = 'Europe/Madrid'

const { abrir } = await import('../src/db.ts')
const ac = await import('../src/edificios/academia.ts')
const { listarEdificios } = await import('../src/edificios/index.ts')

const T = new Date(2026, 11, 11, 10).getTime()
const DIA = 86_400_000

/** Un corpus Gnosis de juguete: dos dominios neutros con sus niveles, temas, quántomos y biblioteca. */
const nivel = (dom: string, n: number, temas: string[]) => ({ nivel: n, examen: `Examen ${n}`, temas: temas.map((t, i) => ({ id: `${dom}.${n}.${i + 1}`, texto: t })) })
const CORPUS = {
  formato: 'gnosis', version: '0.3.0', escala: [1, 2, 3, 4, 5, 6].map((n) => ({ nivel: n, nombre: `N${n}` })),
  casas: [{ id: 'tierra', nombre: 'Tierra', dominios: ['huerta', 'electro'] }],
  dominios: [
    {
      id: 'huerta', nombre: 'Huerta de balcón', casa: 'tierra', nombres_academia: [],
      panorama: { que: 'Cultivar verduras en macetas: sustrato, riego, semillas y plagas.', ideas: ['El sustrato manda', 'Regar poco y seguido'] },
      niveles: [
        nivel('huerta', 1, ['qué es una semilla y cómo germina', 'macetas y sustrato']),
        nivel('huerta', 2, ['riego por goteo casero', 'plagas comunes del tomate y el pulgón']),
        ...[3, 4, 5, 6].map((n) => nivel('huerta', n, [`tema avanzado ${n} de compost`])),
      ],
      profundidad: {
        quantomos: [{ id: 'huerta.2.2.1', tema: 'huerta.2.2', nivel: 2, texto: 'El pulgón se controla con jabón potásico y con mariquitas que se lo comen.', fuentes: ['f1'], estado: 'propuesto' }],
        microtareas: [{ nivel: 2, min25: 'Revisar el envés de las hojas del tomate y anotar plagas' }],
      },
    },
    {
      id: 'electro', nombre: 'Electrónica', casa: 'tierra', nombres_academia: [],
      panorama: { que: 'Circuitos, resistencias, voltaje, corriente y microcontroladores.', ideas: ['La ley de Ohm'] },
      niveles: [
        nivel('electro', 1, ['voltaje, corriente y resistencia', 'la ley de Ohm con un LED']),
        nivel('electro', 2, ['soldar componentes en una placa', 'microcontrolador y sensores']),
        ...[3, 4, 5, 6].map((n) => nivel('electro', n, [`osciloscopio y señales ${n}`])),
      ],
      profundidad: { quantomos: [] },
    },
  ],
  biblioteca: {
    huerta: { obras: [{ tipo: 'libro', titulo: 'El huerto en casa', autor: 'Autora Ejemplo', url: '', nivel: 1, porque: 'Base' }, { tipo: 'ver', titulo: 'Canal de huerta', autor: 'Canal', url: 'https://ejemplo.org/huerta', nivel: 2, porque: 'Ver' }] },
    electro: { obras: [{ tipo: 'libro', titulo: 'Electrónica práctica', autor: 'Autor Ejemplo', url: '', nivel: 2, porque: 'Clásico' }] },
  },
}

function preparar() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'academia-'))
  ac._probarDirAcademia(dir)
  fs.writeFileSync(path.join(dir, 'corpus.json'), JSON.stringify(CORPUS))
  const avisos: string[] = []
  ac._probarAvisoAcademia(async (_db, t) => { avisos.push(t) })
  return { db: abrir(':memory:'), dir, avisos }
}

test('el clasificador ubica un texto en su dominio y tema, y no clasifica lo que no es', () => {
  preparar()
  const [x] = ac.clasificar('Me apareció pulgón en las plantas de tomate del balcón, ¿qué hago?')
  assert.equal(x.dominio, 'huerta')
  assert.equal(x.tema, 'huerta.2.2')
  assert.equal(ac.clasificar('Soldé la placa del microcontrolador y conecté los sensores')[0].dominio, 'electro')
  assert.deepEqual(ac.clasificar('Mañana tengo turno con el dentista a las diez'), [])
})

test('la página guarda y lee sus documentos por ruta (colecciones de hijos directos)', () => {
  const { db } = preparar()
  ac.escribirDoc(db, 'curaduria/dist-huerta', { dist: { 'huerta.p1': { c: 1 } } }, T)
  ac.escribirDoc(db, 'curaduria/nuevas', { preguntas: [] }, T)
  ac.escribirDoc(db, 'data/users/yo/repaso-huerta', { tarjetas: {} }, T)
  assert.deepEqual(ac.leerColeccion(db, 'curaduria').map((d) => d.id), ['dist-huerta', 'nuevas'])
  assert.deepEqual(ac.leerColeccion(db, 'data/users/yo').map((d) => d.id), ['repaso-huerta'])
  assert.throws(() => ac.escribirDoc(db, '../afuera', {}), /Ruta inválida/)
})

test('lo que hace en la Academia sale: examen aprobado y nivel a la memoria, lectura a la Librería, notas al corpus', async () => {
  const { db, avisos } = preparar()
  ac.escribirDoc(db, ac.RUTA_PERFIL, { dominios: {}, examenes: {} }, T)
  const ob = CORPUS.biblioteca.huerta.obras[0]
  const clave = `huerta:${ac.hash32(ob.titulo + ob.autor).toString(36)}`
  ac.escribirDoc(db, ac.RUTA_PERFIL, {
    dominios: { huerta: { declarado: 1 } }, examenes: { 'huerta.1': { fecha: '2026-12-11', ok: 10, tot: 12 }, 'electro.1': { fecha: '2026-12-11', ok: 5, tot: 12 } },
    lecturas: { [clave]: { e: 'hecho', fecha: '2026-12-11' } }, notas: { 'huerta.1.1': 'La semilla necesita humedad y temperatura para germinar.' },
  }, T)
  await new Promise((ok) => setTimeout(ok, 50))
  const ev = ac.listarEventos(db, { origen: 'academia' })
  assert.ok(ev.some((e) => e.tipo === 'examen' && e.dominio === 'huerta' && e.datos.aprobo))
  assert.ok(ev.some((e) => e.tipo === 'examen' && e.dominio === 'electro' && !e.datos.aprobo))
  assert.ok(ev.some((e) => e.tipo === 'nivel' && e.nivel === 1))
  assert.equal(avisos.length, 2, 'aprobó una y subió un nivel; la desaprobada no se avisa')
  assert.match(avisos.join(' '), /Huerta de balcón, nivel 1 \(10\/12\)/)
  const obra = db.prepare(`SELECT titulo, estado FROM obras`).get() as any
  assert.deepEqual({ ...obra }, { titulo: 'El huerto en casa', estado: 'terminado' })
  const nota = db.prepare(`SELECT nivel, contenido FROM corpus WHERE origen_id = 'academia-nota:huerta.1.1'`).get() as any
  assert.equal(nota.nivel, 'propia')
  // Guardar el mismo perfil otra vez no repite nada.
  const n = ac.listarEventos(db).length
  ac.escribirDoc(db, ac.RUTA_PERFIL, ac.leerDoc(db, ac.RUTA_PERFIL), T + 1000)
  assert.equal(ac.listarEventos(db).length, n)
})

test('lo que hace afuera entra: misiones, obras terminadas y piezas del corpus se reconocen; nada se repite', () => {
  const { db } = preparar()
  const proyecto = Number(db.prepare(`INSERT INTO entidades (tipo, nombre, creada_en) VALUES ('proyecto', 'Balcón verde', ?)`).run(T - 40 * DIA).lastInsertRowid)
  const mision = (titulo: string, estado: string, cerrada: number | null, nivel = 'secundaria') => db.prepare(`INSERT INTO misiones (personaje, asignada_por, nivel, titulo, entidad_id, estado, creada_por, creada_en, cerrada_en) VALUES ('jugador', 'jugador', ?, ?, ?, ?, 'jugador', ?, ?)`).run(nivel, titulo, proyecto, estado, T - 15 * DIA, cerrada)
  mision('Armar el riego por goteo casero con botellas', 'hecha', T - 2 * DIA, 'primaria')
  mision('Pagar la luz', 'hecha', T - 2 * DIA)
  db.prepare(`INSERT INTO obras (tipo, titulo, autor, estado, origen, revisada, huella, creada_en, editada_en) VALUES ('libro', 'El huerto en casa', 'Autora Ejemplo', 'terminado', 'operador', 1, 'h1', ?, ?)`).run(T - DIA, T - DIA)
  db.prepare(`INSERT OR IGNORE INTO fuentes (id, nombre, nivel, sistema, creada_en) VALUES ('web', 'Web', 'investigacion', 0, ?)`).run(T)
  const largo = 'El pulgón ataca las plantas de tomate en macetas; se controla con jabón potásico, mariquitas y revisando el envés de las hojas. '.repeat(4)
  db.prepare(`INSERT INTO corpus (fuente, nivel, titulo, contenido, estado, url, creado_en) VALUES ('web', 'investigacion', 'Cómo combatir el pulgón en la huerta', ?, 'crudo', 'https://ejemplo.org/pulgon', ?)`).run(largo, T)
  db.prepare(`INSERT INTO corpus (fuente, nivel, titulo, contenido, estado, creado_en) VALUES ('web', 'investigacion', 'Receta de lentejas', ?, 'crudo', ?)`).run('Lentejas con chorizo, cebolla y pimentón. '.repeat(8), T)

  const n = ac.absorber(db, T)
  assert.deepEqual(n, { sesiones: 1, obras: 1, fuentes: 1, proyectos: 1 })
  const ev = ac.listarEventos(db)
  assert.equal(ev.find((e) => e.tipo === 'sesion')?.dominio, 'huerta')
  assert.equal(ev.find((e) => e.tipo === 'obra_terminada')?.datos.enBiblioteca, true)
  const fuente = ev.find((e) => e.tipo === 'fuente')!
  assert.equal(fuente.datos.url, 'https://ejemplo.org/pulgon')
  assert.deepEqual(ac.absorber(db, T + 1000), { sesiones: 0, obras: 0, fuentes: 0, proyectos: 0 })

  // Aceptar la fuente la pone en la biblioteca del dominio, como propuesta.
  ac.decidirEvento(db, fuente.id, { estado: 'aplicado', nivel: 2 }, T)
  const ov = ac.leerDoc<{ obras: any[] }>(db, 'curaduria/fuentes-deprocast')!
  assert.equal(ov.obras[0].dominio, 'huerta')
  assert.equal(ov.obras[0].nivel, 2)
  assert.ok(ac.contexto(db, T).pendientes.every((e) => e.id !== fuente.id))

  // La página marca leída la obra que vino de la Librería: no vuelve como obra nueva (sin eco).
  const ob = CORPUS.biblioteca.huerta.obras[0]
  const n2 = ac.listarEventos(db).length
  ac.escribirDoc(db, ac.RUTA_PERFIL, { dominios: {}, lecturas: { [`huerta:${ac.hash32(ob.titulo + ob.autor).toString(36)}`]: { e: 'hecho', fecha: '2026-12-11' } } }, T + 2000)
  assert.equal(ac.listarEventos(db).length, n2)
  assert.equal((db.prepare('SELECT COUNT(*) AS n FROM obras').get() as any).n, 1)
})

test('un proyecto trabado pide estudio del tema que lo traba, a su nivel', () => {
  const { db } = preparar()
  ac.escribirDoc(db, ac.RUTA_PERFIL, { dominios: { electro: { declarado: 1, interes: 5 } } }, T)
  const proyecto = Number(db.prepare(`INSERT INTO entidades (tipo, nombre, creada_en) VALUES ('proyecto', 'Robot de cartón', ?)`).run(T - 40 * DIA).lastInsertRowid)
  db.prepare(`INSERT INTO misiones (personaje, asignada_por, nivel, titulo, detalle, entidad_id, estado, creada_por, creada_en, cerrada_en) VALUES ('jugador', 'jugador', 'secundaria', 'Conectar los sensores al microcontrolador', 'no lee el sensor, algo de la placa', ?, 'parcial', 'jugador', ?, ?)`).run(proyecto, T - 5 * DIA, T - 2 * DIA)
  const [r] = ac.recomendaciones(db, T)
  assert.equal(r.proyecto.nombre, 'Robot de cartón')
  assert.equal(r.trabado, true)
  assert.equal(r.dominio, 'electro')
  assert.equal(r.nivel, 2, 'el nivel en curso (tiene el 1)')
  assert.match(r.porque[0], /quedó a medias/)
  assert.equal(r.obra?.titulo, 'Electrónica práctica')
  assert.match(ac.academiaGnosisParaPrompt(db, T), /Robot de cartón → Electrónica nivel 2/)
})

test('la mudanza: lo que exporta la página se reparte en sus documentos', () => {
  const { db } = preparar()
  const r = ac.importarDatos(db, {
    formato: 'academia-deprocast-export', perfil: { formato: 'gnosis-perfil', dominios: { huerta: { interes: 5 } }, repaso: { 'huerta.p1': { due: 'x' }, 'electro.p2': { due: 'y' } }, metas: [{ id: 'huerta', nombre: 'Mi huerta', objetivos: ['huerta.3'] }] },
    distractores_mejorados: { 'huerta.p1': { c: 1, op: ['a', 'b', 'c', 'd'] } }, banco_generado: [{ id: 'gen-1', dominio: 'electro', nivel: 1, q: '¿?', op: ['a', 'b', 'c', 'd'], c: 0 }], revision: { decisiones: {} },
  }, T)
  assert.equal(r.tarjetas, 2)
  assert.equal(ac.leerDoc(db, ac.RUTA_PERFIL).repaso, undefined, 'las tarjetas van aparte, por dominio')
  assert.deepEqual(ac.leerColeccion(db, 'data/users/yo').map((d) => d.id), ['perfil', 'repaso-electro', 'repaso-huerta'])
  assert.deepEqual(ac.leerColeccion(db, 'curaduria').map((d) => d.id), ['banco-electro', 'dist-huerta'])
  assert.equal(ac.listarEventos(db).length, 0, 'la mudanza no se anuncia como algo nuevo')
  assert.throws(() => ac.importarDatos(db, { formato: 'otro' }), /exportación de la Academia/)
})

test('cargar el edificio: corpus suelto o un zip, y un gnosis-evento de afuera', async () => {
  const { db, dir } = preparar()
  fs.rmSync(path.join(dir, 'corpus.json'))
  ac._probarDirAcademia(dir)
  assert.equal((await listarEdificios(db))[0].estado, 'en obra')
  await assert.rejects(ac.cargarEdificio(Buffer.from('{"formato":"otro"}')), /no es un corpus Gnosis/)
  const r = await ac.cargarEdificio(Buffer.from(JSON.stringify(CORPUS)), 'corpus.json')
  assert.equal(r.dominios, 2)
  assert.equal((await listarEdificios(db))[0].estado, 'abierta')
  const e = ac.recibirEvento(db, { formato: 'gnosis-evento', version: '0.1', id: 'u1', fecha: '2026-12-11T18:30:00+01:00', tipo: 'sesion', dominio: 'huerta', nivel: 1, datos: { minutos: 25, que: 'Sembré' } }, T)
  assert.ok(e.id)
  assert.equal(ac.recibirEvento(db, { id: 'u1', tipo: 'sesion' }, T).repetido, true)
  assert.throws(() => ac.recibirEvento(db, { tipo: 'cualquiera' }), /Tipo de evento desconocido/)
})
