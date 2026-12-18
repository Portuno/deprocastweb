import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { after, before, describe, it } from 'node:test'
import { abrir, fijarAjuste } from '../src/db.ts'
import { asegurarPorNombre } from '../src/entidades.ts'
import { buscar } from '../src/corpus.ts'
import { _probarGoogle, DRIVE_COMPLETO, driveCompleto, estadoGoogle, permisosQueFaltan, urlDeConexion, volverDeGoogle, YOUTUBE } from '../src/google/oauth.ts'
import { _probarDriveLibroteca, _probarEsperaLibroteca, _probarModeloLibroteca, _probarRedLibroteca, anioDeObra, ingerirLibroteca, ingestaLibroteca, partirEnTramos, conseguirLibro, coincide, conseguirLibros, cruzar, cruzarLibroteca, librosDeFilas, nombreCorrecto, verificarPdf } from '../src/libroteca.ts'

const json = (x: unknown, status = 200, headers: Record<string, string> = {}) => new Response(JSON.stringify(x), { status, headers: { 'content-type': 'application/json', ...headers } })

/** Un PDF chico pero entero: árbol de páginas con su cuenta, un texto y relleno hasta pasar el mínimo. */
function pdf(frase: string, paginas = 120): Buffer {
  const texto = Array(30).fill(frase).join(' ')
  const cuerpo = `%PDF-1.4\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n2 0 obj\n<< /Type /Pages /Count ${paginas} /Kids [3 0 R] >>\nendobj\n3 0 obj\n<< /Length 2000 >>\nstream\nBT (${texto}) Tj ET\nendstream\nendobj\n`
  return Buffer.concat([Buffer.from(cuerpo, 'latin1'), Buffer.alloc(50_000, 0x20), Buffer.from('\ntrailer\n<< /Root 1 0 R >>\n%%EOF\n', 'latin1')])
}

const FILAS = [
  ['Libroteca · estado'],
  ['ID', 'Título', 'Autor', 'Año', 'Eje', 'Status', 'Archivo', 'Link Drive'],
  ['L001', 'Meditaciones', 'Marco Aurelio', '180', 'Filosofía', 'Subido', 'L001 - Meditaciones.pdf', 'https://drive.google.com/file/d/x'],
  ['L002', 'El arte de la guerra', 'Sun Tzu', '-500', 'Estrategia', 'Falta', '', ''],
  ['L003', 'Un libro moderno', 'Ana Pérez', '2019', 'Estrategia', 'Pendiente', '', ''],
  ['L004', 'El príncipe', 'Nicolás Maquiavelo', '1532', 'Política', 'Subido', '', ''],
  ['L005', 'La república', 'Platón', '-375', 'Política', '', '', ''],
  ['L006', 'Ética', 'Spinoza', '1677', 'Filosofía', '', '', ''],
]
const ARCHIVOS = [
  { id: 'f1', nombre: 'L001 - Meditaciones.pdf', link: 'https://drive/f1', carpeta: '' },
  { id: 'f5', nombre: 'L005 - La república.pdf', link: 'https://drive/f5', carpeta: '' },
  { id: 'f6a', nombre: 'L006 - Ética.pdf', link: 'https://drive/f6a', carpeta: '' },
  { id: 'f6b', nombre: 'L006 - Ética (otra).pdf', link: 'https://drive/f6b', carpeta: '' },
  { id: 'f7', nombre: 'L7_algo.pdf', link: 'https://drive/f7', carpeta: '' },
  { id: 'fx', nombre: 'notas sueltas.docx', link: 'https://drive/fx', carpeta: '' },
]

describe('Libroteca: el Excel contra la carpeta (Fragua #435)', () => {
  it('lee los encabezados donde estén y cruza por ID: falta, duplicado, sin marcar, marcado y ausente, sin ID, por eje', () => {
    const { libros, conEje } = librosDeFilas(FILAS)
    assert.equal(libros.length, 6)
    assert.equal(conEje, true)
    assert.equal(libros[3].anio, '1532')
    const c = cruzar(libros, ARCHIVOS, conEje)
    assert.equal(c.total, 6)
    assert.equal(c.con_archivo, 3)
    assert.equal(c.bien_nombrados, 2)
    assert.equal(c.faltan, 3)
    assert.deepEqual(c.faltan_por_eje, { Estrategia: 2, 'Política': 1 })
    assert.deepEqual(c.excel_dice_subido_y_no_esta.libros.map((l) => l.id), ['L004'])
    assert.deepEqual(c.esta_y_el_excel_no_lo_marca.libros.map((l) => l.id).sort(), ['L005', 'L006'])
    assert.equal(c.duplicados.libros[0].id, 'L006')
    assert.deepEqual(c.fuera_del_excel.ids, ['L007'])
    assert.deepEqual(c.archivos_sin_id.nombres, ['notas sueltas.docx'])
    assert.match(c.resumen, /6 libros en el Excel · 3 con archivo \(2 bien nombrados\) · faltan 3/)
  })

  it('un nombre que no es «L### - Título.ext» queda para corregir, con el nombre que debería tener', () => {
    const { libros } = librosDeFilas(FILAS)
    const c = cruzar(libros, [{ id: 'g', nombre: 'L2-arte guerra.pdf', link: null, carpeta: '' }])
    assert.equal(c.nombres_a_corregir.cuantos, 1)
    assert.equal(c.nombres_a_corregir.libros[0].deberia, 'L002 - El-arte-de-la-guerra.pdf')
  })
})

describe('Libroteca: con los nombres de su carpeta real (Fragua #435)', () => {
  const libros = librosDeFilas([
    ['ID', 'Título', 'Autor', 'Año', 'Status', 'Archivo', 'Link Drive'],
    ['L003', 'Sefer Yetzira (El Libro de la Creación)', 'atribuido', '', 'subido', '', ''],
    ['L036', 'Trilogía rosacruz', 'Andreae', '1614', 'subido', '', ''],
    ['L037', 'Shams al-Maʿārif', 'al-Buni', '1225', 'subido', '', ''],
    ['L046', 'El Antiguo Régimen y la Revolución', 'Tocqueville', '1856', 'subido', '', ''],
    ['L312', 'Biblia Reina-Valera', '', '1909', 'subido', '', ''],
    ['L346', 'Apocalipsis', '', '1909', 'subido', '', ''],
  ]).libros
  const c = cruzar(libros, [
    'L003 - Sefer-Yetzira-El-Libro-de-la-Creacion.pdf', 'L036 - Rosicrucian Trilogy Parte 1-2 Fama y Confessio-DE.pdf', 'L036 - Rosicrucian Trilogy Parte 3 Chemical Wedding.pdf',
    'L037 - Shams-al-Maarif.pdf', 'L046 - L-ancien-regime-et-la-revolution-FR.epub', 'L312-L346 - Apocalipsis-Reina-Valera-1909.pdf',
  ].map((nombre, i) => ({ id: `f${i}`, nombre, link: null, carpeta: '' })))
  it('guiones en vez de espacios, sin tildes, partes de un libro y un archivo que cubre dos IDs: todo en la carpeta', () => {
    assert.equal(c.faltan, 0)
    assert.equal(c.duplicados.cuantos, 0)
    assert.equal(c.nombres_a_corregir.cuantos, 0)
    assert.equal(c.excel_dice_subido_y_no_esta.cuantos, 0)
  })
  it('la edición en su idioma original no es un error: se avisa aparte', () => {
    assert.deepEqual(c.con_otro_titulo.libros.map((l) => l.id), ['L036', 'L046', 'L312'])
  })
  it('lo que sube Deprocast se nombra como lo suyo', () => {
    assert.equal(nombreCorrecto({ id: 'L002', titulo: 'Los 72 Nombres de Dios: Tecnología del Alma' }), 'L002 - Los-72-Nombres-de-Dios-Tecnologia-del-Alma.pdf')
    assert.equal(nombreCorrecto({ id: 'L037', titulo: 'Shams al-Maʿārif' }), 'L037 - Shams-al-Maarif.pdf')
  })
})

describe('Libroteca: que sea ESE libro y legítimo (lo que enseñó la prueba con su Libroteca real)', () => {
  it('un título de una palabra pide el autor entero: «Genesis» de Michel Serres no es el de Marcel de Serres', () => {
    assert.equal(coincide({ titulo: 'Genesis', autor: 'Michel Serres' }, 'Genesis', 'Serres, Marcel de'), false)
    assert.equal(coincide({ titulo: 'Genesis', autor: 'Michel Serres' }, 'Genesis', 'Serres, Michel'), true)
  })
  it('lo que dice el título encontrado tiene que estar en el pedido: «Systems thinking» no es «Thinking in Systems»', () => {
    assert.equal(coincide({ titulo: 'Thinking in Systems (corpus)', autor: 'Donella Meadows' }, 'Systems thinking, systems changing', 'Meadows'), false)
    assert.equal(coincide({ titulo: 'Thinking in Systems (corpus)', autor: 'Donella Meadows' }, 'Systems thinking playbook', 'Sweeney, Linda Booth; Meadows, Dennis'), false)
    assert.equal(coincide({ titulo: 'Thinking in Systems (corpus)', autor: 'Donella Meadows' }, 'Climate change: thinking in systems', 'Meadows, Donella'), false)
    assert.equal(coincide({ titulo: 'Thinking in Systems (corpus)', autor: 'Donella Meadows' }, 'Thinking in systems : a primer', 'Meadows, Donella H.'), true)
    assert.equal(coincide({ titulo: 'The Art of War', autor: 'Sun Tzu' }, 'Sun Tzu on the art of war', 'Sun Tzu'), true)
  })
  it('el año de la obra sale de lo que escribió en la planilla', () => {
    assert.equal(anioDeObra('1980 (ed. ing. 1985)'), 1980)
    assert.equal(anioDeObra('1927–29'), 1927)
    assert.equal(anioDeObra(''), null)
  })
})

describe('Libroteca: verificar el PDF antes de subirlo (Fragua #434)', () => {
  const libro = { titulo: 'El arte de la guerra', autor: 'Sun Tzu' }
  it('pasa el libro entero con su título o autor en el texto', async () => {
    const v = await verificarPdf(pdf('El arte de la guerra, por Sun Tzu. Capitulo uno.'), libro)
    assert.equal(v.ok, true)
  })
  it('rechaza una muestra, un resumen, una página web, un PDF cortado y otro libro', async () => {
    assert.match(((await verificarPdf(pdf('El arte de la guerra Sun Tzu', 12), libro)) as any).motivo, /12 páginas/)
    assert.match(((await verificarPdf(pdf('Summary of El arte de la guerra'), libro)) as any).motivo, /resumen/)
    assert.match(((await verificarPdf(Buffer.from('<!doctype html><html>captcha</html>'), libro)) as any).motivo, /página web/)
    assert.match(((await verificarPdf(pdf('El arte de la guerra').subarray(0, 45_000), libro)) as any).motivo, /cortado/)
    assert.match(((await verificarPdf(pdf('Recetas de cocina criolla, por Doña Petrona.'), libro)) as any).motivo, /no parece ese libro/)
  })
})

describe('Libroteca: conseguir lo que falta, solo de fuentes legítimas (Fragua #434 y #436)', () => {
  let dir: string
  let db: ReturnType<typeof abrir>
  const PLANILLA = '1AbCdEfGhIjKlMnOpQrStUvWxYz0123456789_-abcde'
  const CARPETA = '1LibrotecaCarpetaDePrueba_000'
  const subidas: { meta: any; bytes: number }[] = []
  const pedidosWeb: string[] = []
  const env = { id: process.env.GOOGLE_OAUTH_ID, secreto: process.env.GOOGLE_OAUTH_SECRETO }

  before(() => {
    _probarEsperaLibroteca(async () => {})
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'libroteca-'))
    db = abrir(path.join(dir, 'x.db'))
    process.env.GOOGLE_OAUTH_ID = 'prueba.apps.googleusercontent.com'
    process.env.GOOGLE_OAUTH_SECRETO = 'secreto-de-prueba'
    fijarAjuste(db, 'google_refresh', 'r')
    let meta: any = null
    _probarGoogle((async (u: string, init: RequestInit = {}) => {
      const url = String(u)
      const metodo = init.method ?? 'GET'
      if (url.includes('oauth2.googleapis.com/token')) return json({ access_token: 'a', expires_in: 3600, ...(String(init.body).includes('authorization_code') ? { scope: `openid ${DRIVE_COMPLETO}` } : {}) })
      if (url.startsWith(`https://sheets.googleapis.com/v4/spreadsheets/${PLANILLA}?`)) return json({ properties: { title: 'Libroteca' }, sheets: [{ properties: { title: 'Estado', gridProperties: { rowCount: 600, columnCount: 8 } } }] })
      if (url.startsWith(`https://sheets.googleapis.com/v4/spreadsheets/${PLANILLA}/values/`)) return json({ range: 'Estado!A1:H8', values: FILAS })
      if (url.startsWith('https://www.googleapis.com/drive/v3/files?') && decodeURIComponent(url.replace(/\+/g, ' ')).includes(`'${CARPETA}' in parents`)) {
        return json({ files: ARCHIVOS.map((a) => ({ id: a.id, name: a.nombre, mimeType: a.nombre.endsWith('.pdf') ? 'application/pdf' : 'application/octet-stream', webViewLink: a.link })) })
      }
      if (metodo === 'POST' && url.includes('/upload/drive/v3/files?uploadType=resumable')) { meta = JSON.parse(String(init.body)); return new Response('', { status: 200, headers: { location: 'https://www.googleapis.com/upload/sesion/1' } }) }
      if (metodo === 'PUT' && url === 'https://www.googleapis.com/upload/sesion/1') { subidas.push({ meta, bytes: (init.body as Uint8Array).length }); return json({ id: `nuevo-${subidas.length}`, webViewLink: `https://drive/nuevo-${subidas.length}` }) }
      return json({ error: { message: `no previsto: ${metodo} ${url}` } }, 404)
    }) as typeof fetch)
    _probarRedLibroteca((async (u: string) => {
      const url = String(u)
      pedidosWeb.push(url)
      if (url.startsWith('https://gutendex.com/books/')) {
        return /guerra/.test(url)
          ? json({ results: [
            { id: 99, title: 'El arte de la guerra: resumen y análisis', authors: [{ name: 'Tzu, Sun' }], copyright: false, formats: { 'application/pdf': 'https://www.gutenberg.org/files/99/99.pdf' } },
            { id: 132, title: 'El arte de la guerra', authors: [{ name: 'Tzu, Sun' }], copyright: false, formats: { 'application/pdf': 'https://www.gutenberg.org/files/132/132.pdf' } },
          ] })
          : json({ results: [{ id: 7, title: 'Un libro moderno', authors: [{ name: 'Pérez, Ana' }], copyright: true, formats: { 'application/pdf': 'https://www.gutenberg.org/x.pdf' } }] })
      }
      if (url.startsWith('https://library.oapen.org/rest/search')) return json([])
      if (url.startsWith('https://archive.org/advancedsearch.php')) {
        // Un escaneo moderno sin licencia: no es legítimo aunque esté ahí.
        return json({ response: { docs: [{ identifier: 'librito', title: 'Un libro moderno', creator: 'Pérez, Ana', year: '2019', collection: ['opensource'] }] } })
      }
      if (url.startsWith('https://www.googleapis.com/books/v1/volumes')) return json({ items: [] })
      if (url === 'https://www.gutenberg.org/files/132/132.pdf') return new Response(new Uint8Array(pdf('EL ARTE DE LA GUERRA. Sun Tzu. I. Planes.')), { status: 200, headers: { 'content-type': 'application/pdf' } })
      return new Response('no', { status: 404 })
    }) as typeof fetch)
  })
  after(() => {
    db.close()
    fs.rmSync(dir, { recursive: true, force: true })
    process.env.GOOGLE_OAUTH_ID = env.id ?? ''
    process.env.GOOGLE_OAUTH_SECRETO = env.secreto ?? ''
    if (env.id === undefined) delete process.env.GOOGLE_OAUTH_ID
    if (env.secreto === undefined) delete process.env.GOOGLE_OAUTH_SECRETO
  })

  it('YouTube y «Drive completo» se piden aparte, solos, y se suman a lo que ya dio (Google no deja pedir YouTube con drive.file)', async () => {
    fijarAjuste(db, 'google_alcances', 'https://www.googleapis.com/auth/drive.readonly https://www.googleapis.com/auth/drive.file')
    const pide = (aparte?: 'drive' | 'youtube') => new URL(urlDeConexion(db, 'https://x', Date.now(), aparte)).searchParams
    const base = pide().get('scope')!.split(' ')
    assert.ok(base.includes('https://www.googleapis.com/auth/drive.file'))
    assert.ok(!base.includes(YOUTUBE) && !base.includes(DRIVE_COMPLETO))
    assert.ok(!permisosQueFaltan(db).includes(DRIVE_COMPLETO), 'Drive completo es opcional: nunca falta')
    assert.ok(permisosQueFaltan(db).includes(YOUTUBE))
    assert.ok(!estadoGoogle(db).faltan.includes('youtube.readonly'), 'YouTube no pide volver a conectar todo: tiene su botón')
    const q = pide('drive')
    assert.deepEqual(q.get('scope')!.split(' '), ['openid', 'email', DRIVE_COMPLETO])
    assert.equal(q.get('include_granted_scopes'), 'true')
    await volverDeGoogle(db, { code: 'c', state: q.get('state') })
    assert.ok(driveCompleto(db))
    assert.match(String(estadoGoogle(db).alcances.join(' ')), /drive\.file/, 'lo que ya tenía queda')
  })

  it('el cruce lee la planilla y la carpeta de Drive y las recuerda', async () => {
    fijarAjuste(db, 'google_alcances', 'https://www.googleapis.com/auth/drive.readonly https://www.googleapis.com/auth/drive.file')
    const r = await cruzarLibroteca(db, { planilla: PLANILLA, carpeta: CARPETA })
    assert.equal(r.faltan, 3)
    assert.equal(r.carpeta.archivos, ARCHIVOS.length)
    const otra = await cruzarLibroteca(db) // sin pasarlas: las de la última vez
    assert.equal(otra.total, 6)
  })

  it('sin el permiso completo de Drive no sube: lo dice y ofrece buscar sin subir', async () => {
    await assert.rejects(conseguirLibros(db, {}), /Drive completo/)
    const r = await conseguirLibros(db, { ids: ['L002'], subir: false })
    assert.equal(r.tanda[0].subido, false)
    assert.equal(r.tanda[0].fuente, 'Project Gutenberg')
    assert.equal(subidas.length, 0)
  })

  it('con el permiso: sube el verificado como «L### - Título.pdf», salta el resumen y deja lo no legítimo como no subido', async () => {
    fijarAjuste(db, 'google_alcances', `https://www.googleapis.com/auth/drive.readonly https://www.googleapis.com/auth/drive.file ${DRIVE_COMPLETO}`)
    const r = await conseguirLibros(db, { lote: 3 })
    const porId = Object.fromEntries(r.tanda.map((t) => [t.id, t]))
    assert.equal(porId.L002.subido, true)
    assert.equal(porId.L002.link, 'https://drive/nuevo-1')
    assert.equal(subidas.length, 1)
    assert.equal(subidas[0].meta.name, 'L002 - El-arte-de-la-guerra.pdf')
    assert.deepEqual(subidas[0].meta.parents, [CARPETA])
    assert.equal(porId.L003.subido, false)
    assert.match(porId.L003.motivo!, /no hay edición legítima/)
    assert.ok(!pedidosWeb.includes('https://www.gutenberg.org/files/99/99.pdf'), 'el resumen ni se baja')
    assert.ok(!pedidosWeb.some((u) => u.includes('archive.org/metadata/librito')), 'un escaneo moderno sin licencia no se toca')
    // Lo que no se consiguió no se vuelve a buscar en la próxima tanda (salvo que lo pida).
    const otra = await conseguirLibros(db, { lote: 5 })
    assert.ok(!otra.tanda.some((t) => t.id === 'L002' || t.id === 'L003'))
    assert.equal(otra.sin_repetir, 3) // L002 subido, L003 y L004 sin edición legítima
    assert.equal(subidas.length, 1, 'lo recién subido no se sube dos veces')
  })

  it('lo que está en la carpeta entra al corpus como investigación, en tramos, sin repetir, y se relaciona con sus proyectos (Fragua #434)', async () => {
    const calma = asegurarPorNombre(db, 'Tratado de la calma', 'proyecto')
    asegurarPorNombre(db, 'Otra cosa', 'proyecto')
    const bajados: string[] = []
    _probarDriveLibroteca(async (_db, id) => {
      bajados.push(id)
      if (id === 'f1') return { bin: pdf(Array.from({ length: 15 }, (_, i) => `Las Meditaciones de Marco Aurelio sobre la calma y el deber, libro ${i + 1}.`).join(' ')), tam: 60_000, mime: 'application/pdf' }
      if (id === 'f5') return { bin: null, tam: 90 * 1048576, mime: 'application/pdf', motivo: 'pesa 90 MB: entró solo la ficha' }
      return { bin: pdf('x'), tam: 60_000, mime: 'application/pdf' } // un escaneo: casi sin texto
    })
    const preguntas: string[] = []
    _probarModeloLibroteca(async (_db, _s, usuario) => {
      preguntas.push(usuario)
      return { relaciones: [{ libro: 'L001', proyectos: [calma, 99999], por_que: 'la calma como práctica' }, { libro: 'L006', proyectos: [] }] }
    })
    const r = await ingerirLibroteca(db, { lote: 3 })
    assert.equal(r.ingeridos, 3)
    assert.equal(r.quedan, 1)
    assert.equal(r.en_carpeta, 4, 'L001, L005 y las dos de L006; lo sin ID o fuera de la lista no')
    const l001 = r.tanda.find((t) => t.id === 'L001')!
    assert.ok(l001.tramos >= 2, `el texto en tramos (${l001.tramos})`)
    assert.deepEqual(l001.proyectos, ['Tratado de la calma'], 'un id que no es proyecto no se usa')
    assert.match(r.tanda.find((t) => t.id === 'L005')!.nota, /solo la ficha/)
    const piezas = db.prepare(`SELECT nivel, estado, tipo, json_extract(meta, '$.drive') AS drive FROM corpus WHERE fuente = 'libroteca'`).all() as { nivel: string; estado: string; tipo: string; drive: string }[]
    assert.ok(piezas.every((p) => p.nivel === 'investigacion' && p.estado === 'disponible'), 'investigación, no su voz, y sin la pipeline del modelo')
    assert.equal(piezas.filter((p) => p.drive === 'f1').length, l001.tramos + 1, 'la ficha y sus tramos')
    const enProyecto = db.prepare(`SELECT COUNT(*) AS n FROM corpus_entidades ce JOIN corpus c ON c.id = ce.pieza_id WHERE ce.entidad_id = ? AND c.fuente = 'libroteca'`).get(calma) as { n: number }
    assert.equal(enProyecto.n, l001.tramos + 1, 'el libro aparece en el espacio del proyecto')
    assert.ok(buscar(db, 'deber calma Marco Aurelio', 5).some((p) => p.fuente === 'libroteca'))
    assert.match(preguntas[0], /PROYECTOS:[\s\S]*Tratado de la calma[\s\S]*LIBROS:[\s\S]*L001/)

    const otra = await ingerirLibroteca(db, { lote: 5 })
    assert.equal(otra.ingeridos, 1)
    assert.equal(otra.quedan, 0)
    assert.equal(otra.ya_estaban, 3)
    const tercera = await ingerirLibroteca(db, { lote: 5 })
    assert.equal(tercera.tanda.length, 0, 'lo que ya entró no entra dos veces')
    assert.equal(new Set(bajados).size, bajados.length, 'cada archivo se baja una sola vez')
    assert.deepEqual(ingestaLibroteca(db).find((x) => x.id === 'L001')?.proyectos, ['Tratado de la calma'])
  })

  it('los tramos cortan en un párrafo o una oración, no en mitad de una palabra', () => {
    const texto = Array(100).fill('Una oración con varias palabras para cortar bien.').join(' ')
    const ts = partirEnTramos(texto, 1000, 50)
    assert.ok(ts.length >= 4)
    assert.ok(ts.every((t) => t.endsWith('.')), 'cada tramo termina en una oración')
    assert.equal(ts.join(' ').replace(/\s+/g, ' '), texto)
    assert.equal(partirEnTramos(texto, 1000, 2).length, 2, 'con un tope')
  })
})

describe('Libroteca: más fuentes y sin dar por perdido lo que no contestó (Fragua #437)', () => {
  const db = abrir(':memory:')
  const libro = (id: string, titulo: string, autor: string, anio = '2010') => ({ id, titulo, autor, anio, eje: '', status: '', archivo: '', link: '', fila: 1 })
  const esperas: number[] = []
  const pedidos: string[] = []
  let modo: 'abierto' | 'prestamo' | 'cerrado' = 'abierto'
  before(() => {
    _probarEsperaLibroteca(async (ms) => { esperas.push(ms) })
    _probarRedLibroteca((async (u: string) => {
      const url = String(u)
      pedidos.push(url)
      if (modo === 'cerrado') return url.includes('googleapis.com') ? new Response('', { status: 429, headers: { 'retry-after': '2' } }) : new Response('forbidden', { status: 403 })
      if (url.startsWith('https://archive.org/advancedsearch.php')) return json({ response: { docs: [{ identifier: 'sistemas0000mead', title: 'Pensar en sistemas', creator: 'Meadows, Donella', year: '2008', collection: ['inlibrary', 'printdisabled'] }] } })
      if (url.startsWith('https://api.openalex.org/works') && modo === 'abierto') return json({ results: [
        { display_name: 'Pensar en sistemas', authorships: [{ author: { display_name: 'Donella Meadows' } }], best_oa_location: { pdf_url: 'https://127.0.0.1/robar.pdf', license: 'cc-by' }, oa_locations: [{ pdf_url: 'https://gratis.example/leer.pdf', license: null }, { pdf_url: 'https://editorial.example/pensar.pdf', license: 'cc-by-nc', landing_page_url: 'https://editorial.example/pensar' }] },
      ] })
      if (url === 'https://editorial.example/pensar.pdf') return new Response(new Uint8Array(pdf('Pensar en sistemas. Donella Meadows. Capitulo 1.')), { status: 200 })
      return json({})
    }) as typeof fetch)
  })

  it('acceso abierto con licencia: lo baja del sitio de la editorial; sin licencia o a una dirección interna, no', async () => {
    modo = 'abierto'
    const r = await conseguirLibro(db, libro('L151', 'Pensar en sistemas', 'Donella Meadows'), 'x', { subir: false })
    assert.equal(r.fuente, 'OpenAlex (acceso abierto)')
    assert.match(r.licencia!, /cc-by-nc/)
    assert.ok(!pedidos.includes('https://127.0.0.1/robar.pdf'), 'una dirección interna no se pide')
    assert.ok(!pedidos.includes('https://gratis.example/leer.pdf'), 'sin licencia abierta no se baja')
  })

  it('lo que Internet Archive solo presta no se baja: se avisa con su link', async () => {
    modo = 'prestamo'
    pedidos.length = 0
    const r = await conseguirLibro(db, libro('L152', 'Pensar en sistemas', 'Donella Meadows'), 'x', { subir: false })
    assert.equal(r.subido, false)
    assert.ok(!pedidos.some((u) => u.includes('archive.org/download') || u.includes('archive.org/metadata')))
    assert.match(r.alternativas?.join(' ') ?? '', /solo préstamo.*archive\.org\/details\/sistemas0000mead/)
  })

  it('403 y 429: espera lo que pide, reintenta, y el libro queda pendiente con quién no contestó (no «no existe»)', async () => {
    modo = 'cerrado'
    esperas.length = 0
    const r = await conseguirLibro(db, libro('L200', 'Un libro cualquiera', 'Ana Gómez'), 'x', { subir: false })
    assert.equal(r.subido, false)
    assert.match(r.motivo!, /no respondieron .*queda pendiente/)
    assert.doesNotMatch(r.motivo!, /no hay edición/)
    assert.ok(esperas.includes(2000), 'esperó lo que pidió Google (retry-after)')
    const fila = db.prepare(`SELECT estado FROM libroteca_intentos WHERE libro = 'L200'`).get() as { estado: string }
    assert.equal(fila.estado, 'pendiente')
    // A la tercera pasada sin respuesta deja de girar: no conseguido, diciendo quién no contestó.
    await conseguirLibro(db, libro('L200', 'Un libro cualquiera', 'Ana Gómez'), 'x', { subir: false })
    const tercera = await conseguirLibro(db, libro('L200', 'Un libro cualquiera', 'Ana Gómez'), 'x', { subir: false })
    assert.match(tercera.motivo!, /no respondieron en 3 pasadas/)
    assert.equal((db.prepare(`SELECT estado FROM libroteca_intentos WHERE libro = 'L200'`).get() as { estado: string }).estado, 'no subido')
  })
})
