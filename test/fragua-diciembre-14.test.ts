import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import zlib from 'node:zlib'
import { _probarModelo } from '../src/modelo.ts'
import { estadoReal, forjarMejora, leerForja, propuestasParaForjar, reabrirPullRequest, reabrirSinPermiso, retomarFragua } from '../src/fragua.ts'
import { _probarGithub, permisoParaForjar } from '../src/fragua-nube.ts'
import { decodificar, pestanasDe, porQueNoSeAbre, recortarRango, separadorDe, textoDe, tipoOffice } from '../src/google/office.ts'
import { test } from 'node:test'
import { abrir } from '../src/db.ts'
import { lineamientos } from '../src/chat/herramientas.ts'
import { anotarDelOperador, anotarSugeridas, pieDePendientes, recordadosParaPrompt, yaRecordados } from '../src/chat/sugeridas.ts'
import { conversacionHoy } from '../src/chat/index.ts'
import { actualizarMision, crearMision } from '../src/misiones.ts'

test('#426 leer_lineamientos: una sección que no está no es un error (ni corta el turno)', async () => {
  const r = await lineamientos('niveles') as any
  assert.equal('error' in r, false)
  // «niveles» es un apartado (### Cuatro niveles) dentro de Corpus: lo encuentra.
  assert.match(r.seccion ?? '', /niveles/i)
  const nada = await lineamientos('zzz-no-existe-en-ningun-lado') as any
  assert.equal('error' in nada, false)
  assert.equal(nada.seccion, null)
  assert.ok(Array.isArray(nada.secciones) && nada.secciones.length > 3)
  assert.deepEqual(nada['zzz-no-existe-en-ningun-lado'], [])
})

test('#427 el pie de pendientes: se reconoce en viñetas, en una línea y en prosa', () => {
  assert.deepEqual(pieDePendientes('Listo, lo anoté.\n\nLo que sigue colgado:\n- Alba Paul y Albert\n- Las casas\n- El pijama'), ['Alba Paul y Albert', 'Las casas', 'El pijama'])
  assert.deepEqual(pieDePendientes('Hecho.\n\nPendientes: el fin de semana en la Comunitat; las casas'), ['el fin de semana en la Comunitat', 'las casas'])
  assert.equal(pieDePendientes('Lo que queda pendiente es lo de las casas y el fin de semana.').length, 1)
  assert.deepEqual(pieDePendientes('Mañana a las 10 tenés dentista.'), [])
})

test('#427 lo ya recordado no se vuelve a nombrar hasta que él lo trae o cambia de estado', () => {
  const db = abrir(':memory:')
  const cid = conversacionHoy(db).id
  const m = crearMision(db, { nivel: 'terciaria', titulo: 'Comprar el pijama de la tienda', estado: 'activa' })
  // Mastropiero se lo nombra (sin que él pregunte): queda como ya recordado, con el pie aparte.
  anotarSugeridas(db, cid, 'Anoté la cena. Acordate de comprar el pijama de la tienda.\n\nLo que sigue colgado:\n- Alba Paul y Albert\n- Las casas del barrio', Date.now(), { pidio: 'anotá que cené pasta' })
  assert.equal(yaRecordados(db).length, 3)
  let p = recordadosParaPrompt(db, '¿qué tiempo hace?')
  assert.match(p, /no lo vuelvas a nombrar/)
  assert.match(p, /Comprar el pijama de la tienda/)
  assert.match(p, /Alba Paul y Albert/)
  // Si él pide sus pendientes, la lista no viaja y nombrarlos no cuenta como recordar.
  assert.equal(recordadosParaPrompt(db, '¿qué tengo pendiente?'), '')
  // Si él lo nombra, vuelve a poder hablarse.
  assert.equal(anotarDelOperador(db, 'che, lo de Alba Paul y Albert ya lo hablé'), 1)
  p = recordadosParaPrompt(db, 'hola')
  assert.doesNotMatch(p, /Alba Paul/)
  // Si cambia de estado (se hizo), sale solo.
  actualizarMision(db, m.id, { estado: 'hecha' }, { por: 'operador' })
  p = recordadosParaPrompt(db, 'hola')
  assert.doesNotMatch(p, /pijama/)
  assert.match(p, /Las casas del barrio/)
})

test('#427 si él pidió sus pendientes, nombrarlos no cuenta como recordar', () => {
  const db = abrir(':memory:')
  const cid = conversacionHoy(db).id
  crearMision(db, { nivel: 'terciaria', titulo: 'Llamar al plomero del edificio', estado: 'activa' })
  anotarSugeridas(db, cid, 'Te queda llamar al plomero del edificio.', Date.now(), { pidio: '¿qué tengo pendiente?' })
  assert.equal(yaRecordados(db).length, 0)
})

// ─── La Forja: permisos de GitHub (#422) y reinicios (#423) ────────────────

/** GitHub falso: `blobs` dice si el token puede escribir; `push`, lo que contesta GET del repo. */
function github(o: { blobs: boolean; push?: boolean }) {
  const pedidos: string[] = []
  _probarGithub((async (u: string, init: RequestInit = {}) => {
    const ruta = String(u).replace(/^https:\/\/api\.github\.com\/repos\/[^/]+\/[^/]+/, '')
    const metodo = init.method ?? 'GET'
    pedidos.push(`${metodo} ${ruta}`)
    const j = (x: unknown, status = 200) => new Response(JSON.stringify(x), { status })
    if (metodo === 'GET' && ruta === '') return j({ full_name: 'x/y', permissions: o.push == null ? undefined : { push: o.push } })
    if (ruta === '/git/blobs') return o.blobs ? j({ sha: 'b1' }) : j({ message: 'Resource not accessible by personal access token' }, 403)
    if (ruta === '/commits/main') return j({ sha: 'base000' })
    if (ruta.startsWith('/git/commits/')) return j({ tree: { sha: 'arbol' } })
    if (ruta === '/git/trees') return j({ sha: 'arbol-nuevo' })
    if (ruta === '/git/commits') return j({ sha: 'commit-nuevo' })
    if (ruta === '/git/refs') return j({ ref: 'r' })
    if (ruta === '/pulls') return j({ number: 9, html_url: 'https://github.com/x/y/pull/9' })
    return j({ message: 'no simulado' }, 500)
  }) as typeof fetch)
  return pedidos
}

function codigoSinGit() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mastro-nube-'))
  fs.mkdirSync(path.join(dir, 'src'))
  fs.writeFileSync(path.join(dir, 'src', 'saludo.ts'), "export const saludo = () => 'hola'\n")
  fs.writeFileSync(path.join(dir, 'package.json'), '{}')
  return dir
}

function modeloFalso() {
  let llamadas = 0
  _probarModelo(async (_l, o) => {
    llamadas++
    const s = String(o.mensajes[0].content)
    const datos = s.includes('Elegí los archivos') ? { archivos: ['src/saludo.ts'] }
      : s.includes('verificacion') ? { archivos: ['src/saludo.ts'], cambio: 'Saluda distinto.', verificacion: 'typecheck' }
      : { resumen: 'Saluda distinto.', cambios: [{ archivo: 'src/saludo.ts', buscar: "'hola'", reemplazar: "'buenas'" }, { archivo: 'test/saludo.test.ts', buscar: '', reemplazar: "import '../src/saludo.ts'\n" }] }
    return { texto: JSON.stringify(datos), llamadas: [], razonamiento: null, modelo: 'falso', tokens: 1 }
  })
  return () => llamadas
}

async function conToken<T>(f: () => Promise<T>): Promise<T> {
  const antes = { t: process.env.GITHUB_FRAGUA_TOKEN, r: process.env.MASTRO_REPO }
  process.env.GITHUB_FRAGUA_TOKEN = 'ghp_prueba'
  process.env.MASTRO_REPO = 'x/y'
  try { return await f() } finally {
    if (antes.t == null) delete process.env.GITHUB_FRAGUA_TOKEN; else process.env.GITHUB_FRAGUA_TOKEN = antes.t
    if (antes.r == null) delete process.env.MASTRO_REPO; else process.env.MASTRO_REPO = antes.r
  }
}

test('#422 sin permiso de escritura, la forja no arranca: avisa el 403 antes de gastar modelo y tests, y la propuesta queda en cola', async () => {
  await conToken(async () => {
    github({ blobs: false })
    assert.match((await permisoParaForjar())!.motivo, /«Contents» en Read and write/)
    github({ blobs: true, push: false })
    assert.match((await permisoParaForjar())!.motivo, /GitHub 403/, 'si GitHub ya dice push: false, ni prueba')
    github({ blobs: true, push: true })
    assert.equal(await permisoParaForjar(), null)

    github({ blobs: false })
    const llamadas = modeloFalso()
    const db = abrir(':memory:')
    db.prepare(`INSERT INTO propuestas (titulo, detalle, estado, origen, prioridad, creada_en) VALUES ('Saludo', 'Que diga buenas', 'abierta', 'autocritica', 'alta', 1)`).run()
    let verifico = false
    await assert.rejects(forjarMejora(db, { propuestaId: 1 }, { repo: codigoSinGit(), verificar: () => { verifico = true; return { ok: true, salida: 'ℹ pass 1' } } }), (e: Error) => {
      assert.match(e.message, /no tiene permiso.*No forjé nada: la propuesta #1 quedó en cola/s)
      assert.doesNotMatch(e.message, /Pasó todo/)
      return true
    })
    assert.equal(llamadas(), 0, 'ni una llamada al modelo')
    assert.equal(verifico, false, 'ni los tests')
    assert.equal((db.prepare('SELECT COUNT(*) AS n FROM fragua').get() as any).n, 0, 'no queda una forja fallida que cuente como intento')
    assert.ok((db.prepare('SELECT en_cola FROM propuestas WHERE id = 1').get() as any).en_cola)
  })
})

test('#422 si el 403 llega al abrir el PR, lo forjado se guarda (no es fallo) y el PR se abre cuando hay permiso', async () => {
  await conToken(async () => {
    modeloFalso()
    const db = abrir(':memory:')
    db.prepare(`INSERT INTO propuestas (titulo, detalle, estado, origen, prioridad, creada_en) VALUES ('Saludo', 'Que diga buenas', 'abierta', 'autocritica', 'alta', 1)`).run()
    github({ blobs: false })
    // El preflight pasa (inyectado) pero GitHub dice 403 al subir los archivos.
    const f = await forjarMejora(db, { propuestaId: 1 }, { repo: codigoSinGit(), verificar: () => ({ ok: true, salida: '✔ /api/fragua → 200' }), permisos: async () => null })
    assert.equal(f.estado, 'permisos')
    assert.notEqual(f.estado, 'fallo')
    assert.match(f.salida!, /El cambio quedó guardado/)
    assert.match(f.diff!, /'buenas'/)
    assert.equal(estadoReal(f).clave, 'permisos')
    const guardado = JSON.parse((db.prepare('SELECT pendiente FROM fragua WHERE id = ?').get(f.id) as any).pendiente)
    assert.ok(guardado.archivos.some((a: any) => a.ruta === 'src/saludo.ts' && a.contenido.includes('buenas')))
    assert.deepEqual(propuestasParaForjar(db, 5), [], 'no se vuelve a forjar: el cambio ya está')
    // Sin permiso todavía: nada. Con permiso: abre el PR con lo guardado, sin volver a forjar.
    assert.deepEqual(await reabrirSinPermiso(db), [])
    await assert.rejects(reabrirPullRequest(db, f.id), /«Contents» en Read and write/)
    const pedidos = github({ blobs: true, push: true })
    const [abierta] = await reabrirSinPermiso(db)
    assert.equal(abierta.estado, 'lista')
    assert.equal(abierta.prUrl, 'https://github.com/x/y/pull/9')
    assert.ok(pedidos.includes('POST /pulls'))
    assert.equal((db.prepare('SELECT pendiente FROM fragua WHERE id = ?').get(f.id) as any).pendiente, null)
  })
})

test('#423 una forja cortada por un reinicio no queda colgada: queda interrumpida con su paso, no cuenta como intento y se puede volver a forjar', () => {
  const db = abrir(':memory:')
  db.prepare(`INSERT INTO propuestas (titulo, detalle, estado, origen, prioridad, creada_en) VALUES ('Saludo', 'x', 'abierta', 'autocritica', 'alta', 1)`).run()
  // Dos intentos cortados por reinicios (el paso quedó en la base, como lo deja forjarMejora).
  for (let i = 0; i < 2; i++) {
    db.prepare(`INSERT INTO fragua (propuesta_id, pedido, rama, estado, creada_en, modo, paso) VALUES (1, 'Saludo', '', 'haciendo', 1, 'pr', 'typecheck y tests (unos minutos)')`).run()
    const [f] = retomarFragua(db, fs.mkdtempSync(path.join(os.tmpdir(), 'mastro-rein-')))
    assert.equal(f.estado, 'interrumpida')
    assert.match(f.salida!, /iba por: typecheck y tests/)
    assert.match(f.salida!, /No cuenta como intento/)
  }
  assert.equal((db.prepare(`SELECT COUNT(*) AS n FROM fragua WHERE estado = 'haciendo'`).get() as any).n, 0, 'nada colgado que frene la próxima')
  assert.deepEqual(propuestasParaForjar(db, 5).map((p) => p.id), [1], 'dos cortes no la sacan de la cola')
  assert.equal(leerForja(db, 1)!.paso, 'typecheck y tests (unos minutos)')
})

// ─── #421: Office desde Drive ──────────────────────────────────────────────

/** Un zip sin comprimir (como los arma cualquier Office si se le pide «store»), para no depender de nada. */
function zip(archivos: Record<string, string>): Buffer {
  const locales: Buffer[] = [], centrales: Buffer[] = []
  let offset = 0
  for (const [nombre, texto] of Object.entries(archivos)) {
    const datos = Buffer.from(texto, 'utf8'), n = Buffer.from(nombre, 'utf8'), crc = zlib.crc32(datos)
    const l = Buffer.alloc(30); l.writeUInt32LE(0x04034b50, 0); l.writeUInt16LE(20, 4); l.writeUInt32LE(crc, 14); l.writeUInt32LE(datos.length, 18); l.writeUInt32LE(datos.length, 22); l.writeUInt16LE(n.length, 26)
    const c = Buffer.alloc(46); c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(20, 4); c.writeUInt16LE(20, 6); c.writeUInt32LE(crc, 16); c.writeUInt32LE(datos.length, 20); c.writeUInt32LE(datos.length, 24); c.writeUInt16LE(n.length, 28); c.writeUInt32LE(offset, 42)
    locales.push(l, n, datos); centrales.push(c, n)
    offset += 30 + n.length + datos.length
  }
  const central = Buffer.concat(centrales)
  const fin = Buffer.alloc(22); fin.writeUInt32LE(0x06054b50, 0); fin.writeUInt16LE(Object.keys(archivos).length, 8); fin.writeUInt16LE(Object.keys(archivos).length, 10); fin.writeUInt32LE(central.length, 12); fin.writeUInt32LE(offset, 16)
  return Buffer.concat([...locales, central, fin])
}

/** El Excel de invitaciones, en chico: textos compartidos, números, una fórmula, una fecha y una segunda pestaña. */
const invitaciones = () => zip({
  'xl/workbook.xml': '<workbook><sheets><sheet name="Resumen" sheetId="1" r:id="rId1"/><sheet name="Lista &amp; mesas" sheetId="2" r:id="rId2"/></sheets></workbook>',
  'xl/_rels/workbook.xml.rels': '<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Target="/xl/worksheets/sheet2.xml"/></Relationships>',
  'xl/sharedStrings.xml': '<sst><si><t>Asientos totales</t></si><si><t>Plazas previstas</t></si><si><t>Plazas confirmadas</t></si><si><t>Plazas libres</t></si><si><r><t>⚠ Quedan </t></r><r><t>pocas</t></r></si><si><t>Estreno</t></si></sst>',
  'xl/styles.xml': '<styleSheet><numFmts><numFmt numFmtId="164" formatCode="dd/mm/yyyy"/></numFmts><cellXfs count="2"><xf numFmtId="0"/><xf numFmtId="164"/></cellXfs></styleSheet>',
  'xl/worksheets/sheet1.xml': '<worksheet><sheetData>'
    + '<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1"><v>77</v></c></row>'
    + '<row r="2"><c r="A2" t="s"><v>1</v></c><c r="B2"><v>56</v></c></row>'
    + '<row r="3"><c r="A3" t="s"><v>2</v></c><c r="B3"><v>36</v></c></row>'
    + '<row r="4"><c r="A4" t="s"><v>3</v></c><c r="B4"><f>B2-B3+1</f><v>21</v></c><c r="C4" t="s"><v>4</v></c></row>'
    + '<row r="6"><c r="A6" t="s"><v>5</v></c><c r="B6" s="1"><v>46371</v></c><c r="D6" t="inlineStr"><is><t>sala 2</t></is></c></row>'
    + '</sheetData></worksheet>',
  'xl/worksheets/sheet2.xml': '<worksheet><sheetData><row r="1"><c r="A1" t="str"><v>Ana</v></c><c r="B1"><v>0.30000000000000004</v></c></row></sheetData></worksheet>',
})

test('#421 un .xlsx se lee por dentro: pestañas, textos compartidos, fórmulas (su valor), fechas y rango A1', () => {
  assert.equal(tipoOffice('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'), 'xlsx')
  assert.equal(tipoOffice('application/octet-stream', 'Invitaciones.XLSX'), 'xlsx', 'por extensión si Drive no sabe el tipo')
  assert.equal(tipoOffice('application/vnd.google-apps.spreadsheet', 'x.xlsx'), null, 'lo nativo de Google se exporta')
  const ps = pestanasDe(invitaciones(), 'xlsx')
  assert.deepEqual(ps.map((p) => p.nombre), ['Resumen', 'Lista & mesas'])
  assert.deepEqual(ps[0].valores.slice(0, 4), [['Asientos totales', '77'], ['Plazas previstas', '56'], ['Plazas confirmadas', '36'], ['Plazas libres', '21', '⚠ Quedan pocas']])
  assert.deepEqual(ps[0].valores[5], ['Estreno', '15/12/2026', '', 'sala 2'])
  assert.deepEqual(ps[1].valores, [['Ana', '0.3']])
  const r = recortarRango(ps, "'Lista & mesas'!A1:A5")
  assert.equal(r.pestana.nombre, 'Lista & mesas')
  assert.deepEqual(r.valores, [['Ana']])
  assert.deepEqual(recortarRango(ps).valores[0], ['Asientos totales', '77'], 'sin rango: la primera pestaña')
  assert.match(textoDe(invitaciones(), 'xlsx'), /## Resumen\nAsientos totales \| 77/)
})

test('#421 .docx, .pptx y CSV (separador y codificación); lo cifrado y lo binario viejo se dicen claro', () => {
  const docx = zip({ 'word/document.xml': '<w:document><w:body><w:p><w:r><w:t>Hola</w:t></w:r><w:r><w:tab/><w:t xml:space="preserve"> mundo &amp; más</w:t></w:r></w:p><w:p/><w:p><w:r><w:t>Chau</w:t></w:r></w:p></w:body></w:document>' })
  assert.equal(textoDe(docx, 'docx'), 'Hola\t mundo & más\n\nChau')
  const pptx = zip({ 'ppt/slides/slide2.xml': '<p:sld><a:p><a:r><a:t>Segunda</a:t></a:r></a:p></p:sld>', 'ppt/slides/slide1.xml': '<p:sld><a:p><a:r><a:t>Título</a:t></a:r></a:p><a:p><a:r><a:t>uno</a:t></a:r></a:p></p:sld>' })
  assert.equal(textoDe(pptx, 'pptx'), '## Diapositiva 1\nTítulo\nuno\n\n## Diapositiva 2\nSegunda')
  // Un CSV de Excel en castellano: punto y coma, Latin-1, comillas con el separador adentro.
  const csv = Buffer.from('Nombre;Ciudad;Nota\r\nJosé;"Valencia; centro";8,5\r\nMaría;Alcoy;7\r\n', 'latin1')
  assert.deepEqual(pestanasDe(csv, 'csv', 'gente.csv')[0], { nombre: 'gente', valores: [['Nombre', 'Ciudad', 'Nota'], ['José', 'Valencia; centro', '8,5'], ['María', 'Alcoy', '7']] })
  assert.equal(separadorDe('a\tb\tc\n1\t2\t3'), '\t')
  assert.equal(decodificar(Buffer.from('﻿ñandú', 'utf8')), 'ñandú')
  const cifrado = Buffer.concat([Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]), Buffer.alloc(100)])
  assert.throws(() => pestanasDe(cifrado, 'xlsx'), /protegido con contraseña/)
  assert.match(porQueNoSeAbre(cifrado, 'xls')!, /formato binario viejo/)
  assert.throws(() => textoDe(Buffer.from('no soy un zip'), 'docx'), /dañado/)
})

// ─── #424: «Hecho» en lo que propone el Directo ────────────────────────────

test('#424 una tarea del Directo que ya hizo se marca «Hecho»: nace hecha, colgada de su proyecto, y cuenta como no acertada', async () => {
  const { iniciarDirecto, resolverPropuestas, leerSesion } = await import('../src/directo.ts')
  const { asegurarPorNombre } = await import('../src/entidades.ts')
  const { listarMisiones } = await import('../src/misiones.ts')
  const db = abrir(':memory:')
  const proyecto = asegurarPorNombre(db, 'El Fotógrapher', 'proyecto')
  const s = iniciarDirecto(db, ['pantalla'])
  const propuestas = [
    { id: 'p1', tipo: 'tarea', estado: 'pendiente', titulo: 'Cerrar las confirmaciones de El Fotógrapher', detalle: null, misionId: null, tipoEntidad: null, tipoCon: null, alias: [], de: null, con: null, oido: null },
    { id: 'p2', tipo: 'entidad', estado: 'pendiente', titulo: 'Kleos', detalle: null, misionId: null, tipoEntidad: 'empresa', tipoCon: null, alias: [], de: null, con: null, oido: null },
  ]
  db.prepare('UPDATE directo_sesiones SET resumen = ? WHERE id = ?').run(JSON.stringify({ propuestas }), s.id)
  const r = resolverPropuestas(db, s.id, ['p1', 'p2'], 'hecho')
  assert.deepEqual(r.propuestas.map((p) => p.id), ['p1'], '«Hecho» no aplica a una entidad')
  const ps = (leerSesion(db, s.id)!.resumen as any).propuestas
  assert.equal(ps[0].estado, 'aceptada')
  assert.equal(ps[0].yaHecha, true)
  assert.equal(ps[1].estado, 'pendiente')
  const [m] = listarMisiones(db, { personaje: 'jugador', estados: ['hecha'] })
  assert.equal(m.titulo, 'Cerrar las confirmaciones de El Fotógrapher')
  assert.equal(m.entidadId, proyecto, 'colgada del proyecto que nombra')
  assert.match(m.detalle ?? '', /Ya hecho: lo propuso el Directo/)
  assert.equal(listarMisiones(db, { personaje: 'jugador', estados: ['activa'] }).length, 0, 'no queda pendiente falsa')
  const d = db.prepare(`SELECT accion, cambios FROM decisiones WHERE tipo = 'directo:tarea'`).get() as any
  assert.equal(d.accion, 'rechazada', 'proponer como pendiente algo hecho no fue un acierto')
  assert.match(d.cambios, /ya_hecha/)
})
