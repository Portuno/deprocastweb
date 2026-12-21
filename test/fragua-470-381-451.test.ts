import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { abrir } from '../src/db.ts'
import { asegurarFuente, insertar } from '../src/corpus.ts'
import { _probarSonador, leerSueno, proponerLinks, resolverSueno, suenosParaBandeja } from '../src/sonador.ts'
import { ajustarCantidad, gastoSuministros, guardarSuministro } from '../src/suministros.ts'

process.env.MASTRO_TANDAS ??= fs.mkdtempSync(path.join(os.tmpdir(), 'mastro-tandas-'))
const { _probarTandas, citarRenglon, cuadernosHuion, encolar, fijarFormato, formatoCuaderno, procesarTandas, textoConRenglones } = await import('../src/tandas.ts')

const AHORA = new Date('2026-12-21T03:50:00').getTime()

test('Fragua #470: El Soñador revisa de noche los repos y links de redes del día, con proyecto y recomendación', async () => {
  const db = abrir(':memory:')
  asegurarFuente(db, { id: 'links', nombre: 'Links', nivel: 'investigacion' })
  const versa = Number(db.prepare(`INSERT INTO entidades (tipo, nombre, creada_en) VALUES ('proyecto', 'Versa', ?)`).run(AHORA).lastInsertRowid)
  const pieza = (titulo: string, url: string, contenido: string, hace: number) => {
    const id = insertar(db, { fuente: 'links', nivel: 'investigacion', titulo, contenido, url } as any)!
    db.prepare('UPDATE corpus SET creado_en = ?, url = ? WHERE id = ?').run(AHORA - hace, url, id)
    return id
  }
  const reel = pieza('Reel: una herramienta de OCR', 'https://www.instagram.com/reel/abc/', 'Mirá este repo https://github.com/alguien/ocr-rapido que lee facturas.', 3_600_000)
  const repo = pieza('alguien/sincronizador', 'https://github.com/alguien/sincronizador', 'Sincroniza calendarios.', 7_200_000)
  pieza('Un artículo cualquiera', 'https://ejemplo.com/nota', 'Nada que ver.', 3_600_000)
  pieza('Repo viejo', 'https://github.com/otro/viejo', 'De hace una semana.', 7 * 86_400_000)
  const pedidos: string[] = []
  _probarSonador(async (_db, _s, u) => {
    pedidos.push(u)
    return u.includes('ocr-rapido')
      ? 'Acá va: {"de_que_va": "Un OCR de facturas en Rust.", "proyecto": "versa", "recomendacion": "probar", "por_que": "Versa lee facturas."}'
      : '{"de_que_va": "Sincroniza calendarios.", "proyecto": null, "recomendacion": "no", "por_que": "Ya lo hace Google."}'
  })
  const ids = await proponerLinks(db, AHORA)
  assert.equal(ids.length, 2, 'solo los de redes y repos del día (ni el artículo ni lo de hace una semana)')
  assert.match(pedidos[0], /Sus proyectos: Versa/)
  assert.deepEqual(await proponerLinks(db, AHORA), [], 'no repite lo ya revisado')

  const delReel = ids.map((i) => leerSueno(db, i)!).find((s) => s.evidencias[0].piezaId === reel)!
  assert.equal(delReel.tipo, 'link')
  assert.equal(delReel.texto, 'Un OCR de facturas en Rust.')
  assert.match(delReel.motivo!, /^Probar · para Versa: Versa lee facturas\./)
  assert.ok(suenosParaBandeja(db).items.some((x) => x.texto.startsWith('🔗 Link: Un OCR')), 'va a Para validar')

  await resolverSueno(db, delReel.id, 'aceptar', AHORA)
  assert.deepEqual(JSON.parse((db.prepare('SELECT entidades FROM corpus WHERE id = ?').get(reel) as any).entidades), [versa], 'queda vinculado al proyecto')
  const tarea = db.prepare(`SELECT titulo, destino, origen FROM propuestas WHERE origen = 'sonador'`).get() as any
  assert.deepEqual([tarea.destino, tarea.titulo], ['humanas', 'Probar: Reel: una herramienta de OCR'])
  const delRepo = ids.map((i) => leerSueno(db, i)!).find((s) => s.evidencias[0].piezaId === repo)!
  await resolverSueno(db, delRepo.id, 'aceptar', AHORA)
  assert.equal((db.prepare(`SELECT COUNT(*) AS n FROM propuestas WHERE origen = 'sonador'`).get() as any).n, 1, 'un «no» no deja tarea')
})

test('Fragua #381: Suministros registra cada entrada con su costo, el gasto por mes y lo que subió', () => {
  const db = abrir(':memory:')
  const nov = new Date('2026-11-05T10:00:00').getTime(), dic = new Date('2026-12-10T10:00:00').getTime()
  guardarSuministro(db, { nombre: 'Café', categoria: 'comida', cantidad: 2, costo: 5 }, nov)
  guardarSuministro(db, { nombre: 'Pilas AA', categoria: 'energia', cantidad: 4, costo: 1.5 }, nov)
  ajustarCantidad(db, 'café', -1, dic) // gastar no es comprar
  guardarSuministro(db, { nombre: 'Café', costo: 6 }, dic)
  ajustarCantidad(db, 'café', 3, dic)
  const g = gastoSuministros(db, AHORA)
  assert.deepEqual(g.meses.map((m) => [m.mes, m.total]), [['2026-12', 18], ['2026-11', 16]])
  assert.deepEqual(g.meses[1].categorias.map((c) => [c.categoria, c.total]), [['comida', 10], ['energia', 6]])
  assert.deepEqual(g.subas.map((x) => [x.nombre, x.antes, x.ahora, x.pct]), [['Café', 5, 6, 20]])
})

test('Fragua #451: cada cuaderno con su formato; la hoja se lee renglón por renglón y se cita hoja y línea', async () => {
  const db = abrir(':memory:')
  assert.deepEqual(formatoCuaderno(db, 'Rojo'), { nombre: 'Rojo', paginas: null, lineas: null })
  assert.deepEqual(fijarFormato(db, 'Rojo', { paginas: 120, lineas: 5 }), { nombre: 'Rojo', paginas: 120, lineas: 5 })
  assert.equal(fijarFormato(db, 'rojo', { lineas: 4 }).paginas, 120, 'cambiar uno no borra el otro')
  assert.throws(() => fijarFormato(db, 'Rojo', { lineas: 500 }), /renglones/)
  assert.equal(textoConRenglones(['Hola', '', 'tercera']), 'L1 Hola\nL3 tercera')
  const sistemas: string[] = []
  _probarTandas({
    leerPagina: async (_db, _i, _m, sistema) => { sistemas.push(sistema); return '{"titulo":"Plan","transcripcion":"todo junto","renglones":["Ganar","","Gobernar","sostener","nota al pie extra"],"legible":0.9}' },
    escriba: async () => [],
  })
  encolar(db, { tipo: 'pagina', nombre: 'IMG_1.jpg', datos: Buffer.from('jpg-rojo-1'), cuaderno: 'Rojo', hoja: 12 })
  encolar(db, { tipo: 'pagina', nombre: 'IMG_2.jpg', datos: Buffer.from('jpg-azul-1'), cuaderno: 'Azul', hoja: 1 })
  assert.equal(await procesarTandas(db), 2)
  assert.match(sistemas[0], /EXACTAMENTE 4 strings/)
  assert.doesNotMatch(sistemas[1], /renglones/, 'sin formato, se lee como siempre')
  const rojo = db.prepare(`SELECT c.contenido, c.datos FROM tandas t JOIN corpus c ON c.id = t.pieza_id WHERE t.cuaderno = 'Rojo'`).get() as any
  assert.equal(rojo.contenido, 'L1 Ganar\nL3 Gobernar\nL4 sostener\n\n[Fuera de los renglones] nota al pie extra')
  assert.equal(JSON.parse(rojo.datos).renglones.length, 4)
  assert.deepEqual(citarRenglon(db, 'rojo', 12, 3)?.cita, 'rojo, hoja 12, línea 3')
  assert.equal(citarRenglon(db, 'Rojo', 12, 3)?.texto, 'Gobernar')
  assert.equal(citarRenglon(db, 'Rojo', 12, 2), null, 'un renglón vacío no se cita')
  assert.equal((db.prepare(`SELECT c.contenido FROM tandas t JOIN corpus c ON c.id = t.pieza_id WHERE t.cuaderno = 'Azul'`).get() as any).contenido, 'todo junto')
  assert.deepEqual(cuadernosHuion(db).find((c) => c.nombre === 'Rojo')?.formato, { nombre: 'Rojo', paginas: 120, lineas: 4 })
})
