import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { abrir, ajuste, fijarAjuste } from '../src/db.ts'
import { buscar, insertar } from '../src/corpus.ts'
import { recordar } from '../src/memoria.ts'
import { escribir, leerBitacora } from '../src/bitacora.ts'
import { exportarEstado, importarEstado, importarEstadoArchivo, leerExportacion, tablasDe } from '../src/exportacion.ts'

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mastro-export-'))
process.env.MASTRO_DB = path.join(tmp, 'esta', 'mastro.db') // los respaldos automáticos caen acá, no en data/

function compu(nombre: string) {
  const dir = path.join(tmp, nombre)
  process.env.MASTRO_CARGAS = path.join(dir, 'cargas')
  process.env.MASTRO_TALLER = path.join(dir, 'taller')
  process.env.MASTRO_BITACORA = path.join(dir, 'bitacora.md')
  return dir
}

test('exportación: todo el estado en un JSON y de vuelta en otra compu, igual', async () => {
  // Compu A, con uso.
  const a = compu('a')
  const db = abrir(':memory:')
  const pieza = insertar(db, { fuente: 'operador', titulo: 'Plan de la película', contenido: 'rodaje en otoño', nivel: 'propia', origenId: 'x:1' })!
  db.prepare('INSERT INTO vectores (pieza_id, modelo, dims, vec, en) VALUES (?, ?, ?, ?, ?)').run(pieza, 'm', 2, Buffer.from(new Float32Array([0.6, 0.8]).buffer), 1)
  recordar(db, { tipo: 'hecho', texto: 'Prefiere trabajar de mañana' })
  recordar(db, { tipo: 'hecho', texto: 'Pegado de un PDF: con separador de línea' }) // JSON lo deja crudo: no corta la línea
  recordar(db, { tipo: 'hecho', texto: 'Pegado de un PDF:2028con separador de línea' })
  escribir(db, { texto: 'secreto', clave: 'clave-larga' })
  fijarAjuste(db, 'meta_ingresos_mes', '3000')
  db.prepare(`INSERT INTO cargas (importador, archivo, ruta, estado, creada_en) VALUES ('texto', 'nota.md', ?, 'hecha', 1)`).run(path.join('C:', 'otra', 'cargas', 'nota.md'))
  db.prepare(`INSERT INTO fragua (pedido, rama, estado, creada_en) VALUES ('x', 'fragua/1', 'lista', 1)`).run()
  fs.mkdirSync(path.join(a, 'cargas'), { recursive: true })
  fs.writeFileSync(path.join(a, 'cargas', 'nota.md'), 'hola')
  fs.mkdirSync(path.join(a, 'taller', '3'), { recursive: true })
  fs.writeFileSync(path.join(a, 'taller', '3', 'voz.mp3'), Buffer.from([1, 2, 3]))

  const r = exportarEstado(db, { destino: path.join(a, 'exportaciones') })
  assert.ok(fs.existsSync(r.ruta) && !fs.existsSync(`${r.ruta}.parcial`))
  assert.equal(r.manifiesto.files, 2)
  const texto = fs.readFileSync(r.ruta, 'utf8')
  const { manifiesto } = leerExportacion(texto)
  assert.equal(manifiesto.counts.corpus, 1)
  assert.ok(!texto.includes('secreto'), 'lo cifrado viaja cifrado')
  assert.ok(!/corpus_fts/.test(Object.keys(JSON.parse(texto).tables).join()), 'el índice no viaja')
  assert.ok(exportarEstado(db, { destino: path.join(a, 'exportaciones'), archivos: false, ahora: 1 }).manifiesto.files === 0)

  // Compu B, recién instalada.
  const b = compu('b')
  const otra = abrir(':memory:')
  const imp = importarEstado(otra, texto)
  assert.equal(imp.respaldo, null, 'base vacía: no hace falta respaldo')
  for (const t of tablasDe(db)) {
    assert.deepEqual(otra.prepare(`SELECT * FROM "${t}"`).all().length, db.prepare(`SELECT * FROM "${t}"`).all().length, t)
  }
  assert.equal(buscar(otra, 'película', 5)[0]?.id, pieza, 'el índice se reconstruyó')
  assert.deepEqual([...new Float32Array(new Uint8Array((otra.prepare('SELECT vec FROM vectores').get() as any).vec).buffer)].map((x) => Math.round(x * 10) / 10), [0.6, 0.8])
  assert.equal(leerBitacora(otra, { clave: 'clave-larga' })[0].texto, 'secreto')
  assert.equal(ajuste(otra, 'meta_ingresos_mes'), '3000')
  assert.equal((otra.prepare('SELECT ruta FROM cargas').get() as any).ruta, path.join(b, 'cargas', 'nota.md'), 'rutas de esta compu')
  assert.equal(fs.readFileSync(path.join(b, 'cargas', 'nota.md'), 'utf8'), 'hola')
  assert.deepEqual([...fs.readFileSync(path.join(b, 'taller', '3', 'voz.mp3'))], [1, 2, 3])
  assert.equal((otra.prepare('SELECT estado FROM fragua').get() as any).estado, 'descartada', 'la rama quedó en la otra compu')
  assert.ok((otra.prepare('SELECT COUNT(*) AS n FROM rutinas').get() as any).n >= 10, 'lo de fábrica sigue')

  // Una base con datos no se pisa sin confirmar; confirmando, respalda antes.
  assert.throws(() => importarEstado(otra, texto), /ya tiene datos/)
  const rr = importarEstado(otra, texto, { forzar: true })
  assert.ok(rr.respaldo && fs.existsSync(path.join(rr.respaldo, 'mastro.db')))
  assert.throws(() => importarEstado(otra, '{"format":"deprocast-backup"}'), /No es una exportación de estado/)
  assert.throws(() => importarEstado(otra, '{"format":"deprocast-estado","version":99}'), /versión más nueva/)

  // Desde el archivo, de a líneas (un respaldo grande no entra en memoria): mismo resultado.
  const c = compu('c')
  const tercera = abrir(':memory:')
  let avance = 0
  const imp2 = await importarEstadoArchivo(tercera, r.ruta, { alAvanzar: (l, t) => { avance = l / t } })
  assert.deepEqual([imp2.filas, imp2.archivos, imp2.manifiesto.counts.corpus], [imp.filas, imp.archivos, 1])
  for (const t of tablasDe(db)) assert.equal(tercera.prepare(`SELECT * FROM "${t}"`).all().length, db.prepare(`SELECT * FROM "${t}"`).all().length, t)
  assert.equal(buscar(tercera, 'película', 5)[0]?.id, pieza)
  assert.deepEqual([...fs.readFileSync(path.join(c, 'taller', '3', 'voz.mp3'))], [1, 2, 3])
  assert.equal(avance, 1)

  // Cortada a la mitad: no toca nada de lo que había.
  const corta = path.join(tmp, 'corta.json')
  fs.writeFileSync(corta, texto.slice(0, texto.indexOf('"files":{')))
  await assert.rejects(importarEstadoArchivo(tercera, corta, { forzar: true }), /cortada/)
  assert.equal(tercera.prepare('SELECT COUNT(*) AS n FROM corpus').get()!.n, 1)
  fs.writeFileSync(corta, '{"format":"deprocast-backup"}\n')
  await assert.rejects(importarEstadoArchivo(tercera, corta), /cortada|No es una exportación/)
})

test('Fragua #324: exportar desde el servidor cede el turno (nada traba más de 200 ms) y sale igual que de una', async () => {
  const { exportarEstadoDeAPoco } = await import('../src/exportacion.ts')
  const dir = compu('de-a-poco')
  const db = abrir(':memory:')
  const ins = db.prepare(`INSERT INTO errores (origen, texto, veces, primera, ultima) VALUES ('servidor', ?, 1, 1, 1)`)
  for (let i = 0; i < 20_000; i++) ins.run(`Un recuerdo de prueba número ${i} con algo de texto para que pese`)
  fs.mkdirSync(path.join(dir, 'cargas'), { recursive: true })
  const grande = Buffer.alloc(3 * 1024 * 1024 + 5, 7)
  fs.writeFileSync(path.join(dir, 'cargas', 'grande.bin'), grande)
  // Un reloj que late cada 10 ms: el peor atraso entre latidos es lo que trabó.
  let peor = 0
  let antes = performance.now()
  const reloj = setInterval(() => { const t = performance.now(); peor = Math.max(peor, t - antes); antes = t }, 10)
  const [r, otra] = await Promise.all([exportarEstadoDeAPoco(db, { destino: path.join(dir, 'exp'), ahora: 5 }), exportarEstadoDeAPoco(db, { destino: path.join(dir, 'exp'), ahora: 5 })])
  clearInterval(reloj)
  assert.equal(r, otra, 'dos pedidos a la vez comparten la misma')
  assert.ok(peor < 200, `trabó ${Math.round(peor)} ms`)
  const datos = JSON.parse(fs.readFileSync(r.ruta, 'utf8'))
  assert.equal(datos.tables.errores.rows.length, 20_000)
  assert.ok(Buffer.from(datos.files['cargas/grande.bin'], 'base64').equals(grande), 'el archivo en pedazos se rearma igual')
  const deUna = exportarEstado(db, { destino: path.join(dir, 'exp2'), ahora: 5 })
  assert.equal(fs.readFileSync(deUna.ruta, 'utf8').length, fs.readFileSync(r.ruta, 'utf8').length)
})

test('exportar todo en dos pasos: se arma de fondo con su avance y su peso, y se baja ya hecha (y reanudable)', async () => {
  const { armarExportacion, estadoExportacion, rutaDeExportacion } = await import('../src/exportacion.ts')
  const dir = compu('dos-pasos')
  const destino = path.join(dir, 'exp')
  const db = abrir(':memory:')
  const ins = db.prepare(`INSERT INTO errores (origen, texto, veces, primera, ultima) VALUES ('servidor', ?, 1, 1, 1)`)
  for (let i = 0; i < 5000; i++) ins.run(`Un error de prueba ${i}`)
  fs.mkdirSync(path.join(dir, 'taller'), { recursive: true })
  fs.writeFileSync(path.join(dir, 'taller', 'obra.bin'), Buffer.alloc(300_000, 1))
  // Lo que quedó de una exportación cortada se limpia.
  fs.mkdirSync(destino, { recursive: true })
  fs.writeFileSync(path.join(destino, 'deprocast-estado-20260101-000000.json.parcial'), '{"format"')

  const antes = await estadoExportacion(db, { destino })
  assert.equal(antes.peso.n_archivos, 1)
  assert.equal(antes.peso.archivos, 400_000, 'los archivos pesan lo que pesan en base64')
  assert.ok(antes.peso.base > 0)
  assert.equal(antes.ultima, null)

  // Sin archivos: contesta enseguida, armando.
  const a = armarExportacion(db, { archivos: false, destino })
  assert.equal(a.estado, 'armando')
  assert.equal(armarExportacion(db, { archivos: false, destino }).desde, a.desde, 'una a la vez')
  let st = await estadoExportacion(db, { destino })
  for (let i = 0; st.armado?.estado === 'armando' && i < 500; i++) { await new Promise((ok) => setTimeout(ok, 10)); st = await estadoExportacion(db, { destino }) }
  assert.equal(st.armado?.estado, 'lista')
  assert.match(st.armado!.nombre!, /^deprocast-estado-\d{8}-\d{6}-sin-archivos\.json$/)
  assert.deepEqual(st.ultima && { nombre: st.ultima.nombre, bytes: st.ultima.bytes, archivos: st.ultima.archivos }, { nombre: st.armado!.nombre, bytes: st.armado!.bytes, archivos: false })
  assert.deepEqual(fs.readdirSync(destino).filter((n) => n.endsWith('.parcial')), [], 'lo cortado se borró')
  const ruta = rutaDeExportacion(st.armado!.nombre!, { destino })!
  assert.equal(JSON.parse(fs.readFileSync(ruta, 'utf8')).tables.errores.rows.length, 5000)
  assert.equal(rutaDeExportacion('../mastro.db', { destino }), null)
  assert.equal(rutaDeExportacion('deprocast-estado-x.json', { destino }), null)

  // Bajarla: con su peso y Range (el navegador la reanuda si se corta).
  const { servirArchivo } = await import('../src/estatico.ts')
  const http = await import('node:http')
  const srv = http.createServer((req, res) => servirArchivo(req, res, ruta, { 'content-type': 'application/json' }))
  await new Promise<void>((ok) => srv.listen(0, '127.0.0.1', ok))
  const url = `http://127.0.0.1:${(srv.address() as { port: number }).port}/`
  const entera = await fetch(url)
  assert.equal(Number(entera.headers.get('content-length')), st.armado!.bytes)
  assert.equal(entera.headers.get('accept-ranges'), 'bytes')
  await entera.arrayBuffer()
  const resto = await fetch(url, { headers: { range: 'bytes=100-' } })
  assert.equal(resto.status, 206)
  assert.equal((await resto.arrayBuffer()).byteLength, st.armado!.bytes! - 100)
  srv.closeAllConnections()
  srv.close()

  // Con archivos: el avance llega a 1 y la última pasa a ser esa.
  armarExportacion(db, { destino })
  await new Promise((ok) => setTimeout(ok, 1100)) // otro segundo, otro nombre
  for (let i = 0; (st = await estadoExportacion(db, { destino })).armado?.estado === 'armando' && i < 500; i++) await new Promise((ok) => setTimeout(ok, 10))
  assert.equal(st.armado?.avance, 1)
  assert.equal(st.ultima?.archivos, true)
})
