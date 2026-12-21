import { test } from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

process.env.MASTRO_CARGAS = fs.mkdtempSync(path.join(os.tmpdir(), 'mastro-474-'))

const { abrir } = await import('../src/db.ts')
const { insertar } = await import('../src/corpus.ts')

test('Fragua #474: el destilado no empieza un tramo que terminaría pasado el presupuesto, y lo ya hecho no se vuelve a pedir', async () => {
  const { _probarTakeout, destilarUnidad, SigueDespues, REPROCESO } = await import('../src/takeout/nube.ts')
  const { PRESUPUESTO_DESTILADO, TRAMO_DESTILADO } = await import('../src/reproceso.ts')
  assert.ok(PRESUPUESTO_DESTILADO <= 25_000 && TRAMO_DESTILADO <= 20_000, 'cada vuelta por debajo de 30 s')
  const db = abrir(':memory:')
  const bloque = (n: number) => `Parte ${n}: ${'una charla larga sobre el plan del barrio. '.repeat(30)}`
  const id = insertar(db, { fuente: 'operador', titulo: 'Larga', nivel: 'propia', origenId: 'r:474', contenido: [1, 2, 3, 4].map(bloque).join('\n\n') })!
  let pedidos = 0
  _probarTakeout({ destilar: async () => { pedidos++; await new Promise((ok) => setTimeout(ok, 40)); return { resumen: 'ok', valor: 1, temas: [], proyectos: [], personas: [], ideas: [], decisiones: [], abierto: [] } } })
  const fila = { pieza_id: id, lote: REPROCESO }
  // 40 ms por tramo y 70 de presupuesto: antes se empezaba el segundo (a los 40 ms no se había pasado) y terminaba en 80.
  await assert.rejects(destilarUnidad(db, fila, Date.now(), { presupuestoMs: 70, tramo: 1400 }), (e) => e instanceof SigueDespues)
  assert.equal(pedidos, 1, 'el segundo tramo habría terminado pasado el presupuesto: queda para la vuelta siguiente')
  // Con presupuesto de sobra termina, sin volver a pedir el tramo que ya estaba hecho.
  await destilarUnidad(db, fila, Date.now(), { presupuestoMs: 10_000, tramo: 1400 })
  const total = pedidos
  assert.equal((db.prepare(`SELECT COUNT(*) AS n FROM takeout_tramos WHERE pieza_id = ? AND estado = 'hecho'`).get(id) as { n: number }).n, total)
  // La misma pieza sin cambios: cero pedidos al modelo (incremental por huella de tramo).
  const t1 = Date.now()
  await destilarUnidad(db, fila, Date.now(), { presupuestoMs: 10_000, tramo: 1400 })
  assert.equal(pedidos, total, 'nada que no cambió se vuelve a pedir')
  assert.ok(Date.now() - t1 < 5000)
})

test('Fragua #471: crear_cuaderno con el mismo nombre suma al que ya existe; editar_cuaderno suma y quita; borrar_cuaderno junta el repetido', async () => {
  const { HERRAMIENTAS, ejecutarHerramienta } = await import('../src/chat/herramientas.ts')
  const { crearCuaderno, sumarFuentes, leerCuaderno, listarCuadernos } = await import('../src/cuadernos.ts')
  const db = abrir(':memory:')
  const ctx = { db, conversacionId: null } as any
  const usar = async (nombre: string, args: any) => (await ejecutarHerramienta(HERRAMIENTAS, nombre, JSON.stringify(args), ctx)).resultado as any
  const p = [1, 2, 3, 4, 5].map((n) => insertar(db, { fuente: 'operador', titulo: `Repo ${n}`, nivel: 'propia', origenId: `r471:${n}`, contenido: `Una herramienta de código abierto número ${n}.` })!)

  const viejo = crearCuaderno(db, 'Lo que ve en redes: repos y herramientas (dic 2026)')
  await sumarFuentes(db, viejo.id, { piezas: [p[0], p[1]] })
  const r1 = await usar('crear_cuaderno', { titulo: 'lo que ve en redes — repos y herramientas (DIC 2026)', piezas: [p[2]] })
  assert.equal(r1.id, viejo.id, 'no abre un duplicado')
  assert.match(r1.ya_existia, /sumé las fuentes ahí/)
  assert.equal(listarCuadernos(db).length, 1)

  const r2 = await usar('editar_cuaderno', { cuaderno: viejo.id, sumar: [p[3]], quitar: [p[0]] })
  assert.equal(r2.antes, 3)
  assert.equal(r2.ahora, 3)
  assert.deepEqual(leerCuaderno(db, viejo.id)!.fuentes.map((f) => f.id), [p[1], p[2], p[3]])
  assert.match((await usar('editar_cuaderno', { cuaderno: 999 })).error, /No existe el cuaderno 999/)

  // El repetido de antes de este arreglo (113 y 114): se junta y se borra, con confirmación.
  const otro = crearCuaderno(db, 'Repos (copia)')
  await sumarFuentes(db, otro.id, { piezas: [p[3], p[4]] })
  db.prepare(`INSERT INTO cuaderno_notas (cuaderno_id, tipo, pregunta, texto, citas, creada_en) VALUES (?, 'respuesta', 'q', 'una nota', '[]', 1)`).run(otro.id)
  const sinOk = await usar('borrar_cuaderno', { cuaderno: otro.id, juntar_en: viejo.id })
  assert.ok(sinOk.requiere_confirmacion, 'pide confirmación')
  assert.ok(leerCuaderno(db, otro.id))
  const ok = await usar('borrar_cuaderno', { cuaderno: otro.id, juntar_en: viejo.id, confirmado: true })
  assert.equal(ok.quedo.id, viejo.id)
  assert.equal(leerCuaderno(db, otro.id), null)
  assert.deepEqual(leerCuaderno(db, viejo.id)!.fuentes.map((f) => f.id), [p[1], p[2], p[3], p[4]], 'las fuentes pasan sin duplicarse')
  assert.equal((db.prepare('SELECT COUNT(*) AS n FROM cuaderno_notas WHERE cuaderno_id = ?').get(viejo.id) as any).n, 1, 'las notas también')
  assert.ok(db.prepare('SELECT 1 FROM corpus WHERE id = ?').get(p[4]), 'las piezas siguen en el corpus')
})

test('Fragua #462: una foto que llega cortada desde WhatsApp se baja otra vez; si sigue cortada, se pide de nuevo antes de leerla', async () => {
  const { medioCortado } = await import('../src/whatsapp.ts')
  const jpg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), crypto.randomBytes(3000), Buffer.from([0xff, 0xd9])])
  const sha = crypto.createHash('sha256').update(jpg).digest('hex')
  assert.equal(medioCortado(jpg, { file_size: jpg.length, sha256: sha, mime_type: 'image/jpeg' }), null)
  assert.match(medioCortado(jpg.subarray(0, 1500), { file_size: jpg.length, sha256: sha, mime_type: 'image/jpeg' })!, /llegaron 1 KB de 3 KB/)
  assert.match(medioCortado(Buffer.concat([jpg.subarray(0, 1500), Buffer.alloc(jpg.length - 1500)]), { file_size: jpg.length, sha256: sha })!, /huella/)
  assert.match(medioCortado(jpg.subarray(0, 1500), { mime_type: 'image/jpeg' })!, /no tiene su final/, 'sin tamaño ni huella, por el cierre del JPEG')
  assert.equal(medioCortado(jpg, { sha256: Buffer.from(sha, 'hex').toString('base64') }), null, 'la huella en base64 también vale')

  // De punta a punta: la primera bajada viene cortada, la segunda entera.
  const wa = await import('../src/whatsapp.ts')
  const db = abrir(':memory:')
  wa.configurarWhatsapp(db, { numeroId: '1234567890', token: 'x'.repeat(40), secreto: 'a'.repeat(32) })
  let bajadas = 0
  let siempreCortada = false
  wa._probarWhatsapp((async (url: string) => {
    if (/\/media-1$/.test(url) || url.includes('media-1?')) return new Response(JSON.stringify({ url: 'https://lookaside.falso/f', mime_type: 'image/jpeg', file_size: jpg.length, sha256: sha }))
    if (url.startsWith('https://lookaside.falso')) { bajadas++; return new Response(new Uint8Array(siempreCortada || bajadas === 1 ? jpg.subarray(0, 900) : jpg)) }
    return new Response(JSON.stringify({}))
  }) as any)
  const r = await wa._bajarMedio(db, 'media-1')
  assert.equal(r.datos.length, jpg.length)
  assert.equal(bajadas, 2, 'la cortada se bajó una vez más')
  siempreCortada = true
  await assert.rejects(wa._bajarMedio(db, 'media-1'), /La foto llegó cortada desde WhatsApp dos veces.*mandámelo de nuevo/)
})
