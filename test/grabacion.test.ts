import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { abrir } from '../src/db.ts'
import { _probarDispositivos, crearCodigo, recibirVoz, vincular } from '../src/dispositivos.ts'
import { borrarGrabacion, enPausa, estadoPausa, listarGrabaciones, pausarGrabacion, reanudarGrabacion, sinLoPausado, verGrabacion } from '../src/grabacion.ts'
import { _probarLlamadas, empezarLlamada, terminarLlamada } from '../src/llamadas-vivo.ts'
import { _probarDirecto, cerrarDirecto, iniciarDirecto, momentos, registrarAudio, registrarCuadro } from '../src/directo.ts'
import { HERRAMIENTAS } from '../src/chat/herramientas.ts'

process.env.MASTRO_ADJUNTOS = fs.mkdtempSync(path.join(os.tmpdir(), 'grab-'))
_probarLlamadas({ alChat: async () => {} })
const MIN = 60_000
const enTodos = (db: any, texto: string) => (db.prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE '%fts%' AND name NOT LIKE 'sqlite_%'`).all() as { name: string }[])
  .filter(({ name }) => { try { return JSON.stringify(db.prepare(`SELECT * FROM "${name}"`).all()).includes(texto) } catch { return false } }).map((t) => t.name)

test('Fragua #495: en pausa, lo que escucha el teléfono se descarta sin transcribir, según cuándo se dijo; un mensaje suyo pasa', async () => {
  const db = abrir(':memory:')
  const { dispositivo: d } = vincular(db, { codigo: crearCodigo(db).codigo, nombre: 'Tel' })
  let transcritos = 0
  _probarDispositivos({ transcribir: async () => { transcritos++; return `Una idea para el taller número ${transcritos}` } })
  const t0 = Date.now() - 60 * MIN
  pausarGrabacion(db, 10, t0)
  assert.equal(estadoPausa(db, t0 + MIN).pausada, true)
  assert.equal(estadoPausa(db, t0 + 11 * MIN).pausada, false, 'vence sola')
  const voz = (inicio: number, extra = {}) => recibirVoz(db, d, Buffer.from('audio'), 'a.m4a', { modo: 'pasivo', inicio, ...extra })
  assert.equal((await voz(t0 + 5 * MIN)).destino, 'nada')
  assert.equal(transcritos, 0, 'ni se transcribe')
  assert.equal((await voz(t0 - MIN)).destino, 'nota', 'lo dicho antes de pausar, aunque llegue después')
  assert.equal((await voz(t0 + 20 * MIN)).destino, 'nota')
  assert.equal((await voz(t0 + 5 * MIN, { modo: 'conversacion' })).destino, 'nada')
  pausarGrabacion(db)
  assert.equal(estadoPausa(db).hasta, null)
  assert.notEqual((await voz(Date.now(), { modo: 'dictado', nota: true })).destino, 'nada', 'un audio que manda a propósito')
  reanudarGrabacion(db)
  assert.equal(enPausa(db), false)
})

test('Fragua #495: en el Directo en pausa no se mira la pantalla ni se guarda el audio', async () => {
  const db = abrir(':memory:')
  let miradas = 0
  _probarDirecto({ vision: async () => { miradas++; return { app: 'Editor', actividad: 'escribir', tema: 'x', detalle: 'y', nota: '' } }, transcribir: async () => { miradas++; return 'Lo que dije en voz alta' } })
  const s = iniciarDirecto(db, ['pantalla', 'voz'])
  pausarGrabacion(db)
  assert.equal(await registrarCuadro(db, s.id, Buffer.from('x')), null)
  assert.equal(await registrarAudio(db, s.id, Buffer.alloc(4000), 'voz'), null)
  assert.equal(miradas, 0)
  reanudarGrabacion(db)
  await registrarAudio(db, s.id, Buffer.alloc(4000), 'voz', 'a.webm', { desde: Date.now() })
  assert.equal(momentos(db, s.id).length, 1)
  await cerrarDirecto(db, s.id, { conModelo: false, escriba: false })
  assert.ok(enTodos(db, 'dije en voz alta').includes('corpus'))
  const r = await borrarGrabacion(db, `directo:${s.id}`)
  assert.deepEqual(r.fallo, [])
  assert.deepEqual(enTodos(db, 'dije en voz alta'), [])
})

test('Fragua #495: en una llamada, lo que va entre «pausá la grabación» y «seguí grabando» no queda', () => {
  const db = abrir(':memory:')
  const t = (quien: 'el' | 'agente', texto: string, en: number) => ({ quien, texto, en })
  const r = sinLoPausado(db, [t('el', 'Hola', 1), t('el', 'Pará, pausá la grabación un segundo', 2), t('agente', 'Pausada.', 3), t('el', 'El secreto es azul', 4), t('el', 'Listo, seguí grabando', 5), t('el', 'Anotá la reunión', 6)])
  assert.deepEqual(r.map((x) => x.en), [1, 5, 6])
  assert.equal(sinLoPausado(db, [t('el', 'Quiero grabar un disco', 1), t('el', 'La grabación del disco salió bien', 2)]).length, 2)
})

test('Fragua #495: borrar un tramo o una llamada entera los saca de todos lados', async () => {
  const db = abrir(':memory:')
  const t0 = Date.now() - 30 * MIN
  const l = empezarLlamada(db, null, 'mastropiero', t0)
  const fin = await terminarLlamada(db, l.id, t0 + 10 * MIN, { turnos: [
    { quien: 'el', texto: 'Hablemos del viaje a la montaña', en: t0 + MIN },
    { quien: 'el', texto: 'La clave secreta es murciélago', en: t0 + 2 * MIN },
    { quien: 'agente', texto: 'Queda anotado el viaje', en: t0 + 3 * MIN },
  ] })
  const pdf = path.join(process.env.MASTRO_ADJUNTOS!, `llamada-${l.id}.pdf`)
  assert.ok(fs.existsSync(pdf) && fin.piezaId)
  const [g] = await listarGrabaciones(db)
  assert.equal(g.clave, `llamada:${l.id}`)
  assert.deepEqual(g.guarda, ['texto', `pieza #${fin.piezaId}`, 'PDF'])
  assert.equal(verGrabacion(db, g.clave).dichos.length, 3)
  const r = await borrarGrabacion(db, g.clave, { desde: t0 + 2 * MIN, hasta: t0 + 2 * MIN })
  assert.match(r.borrado[0], /un turno/)
  assert.deepEqual(enTodos(db, 'murciélago'), [])
  assert.ok(enTodos(db, 'montaña').includes('corpus') && fs.existsSync(pdf))
  // Entera, y con la herramienta: sin su sí, no borra.
  const h = HERRAMIENTAS.find((x) => x.nombre === 'borrar_grabacion')!
  assert.match(JSON.stringify(await h.ejecutar({ clave: g.clave }, { db } as any)), /su confirmación/)
  assert.ok(enTodos(db, 'montaña').length)
  await h.ejecutar({ clave: g.clave, confirmado: true }, { db } as any)
  assert.deepEqual(enTodos(db, 'montaña'), [])
  assert.ok(!fs.existsSync(pdf))
  assert.deepEqual(await listarGrabaciones(db), [])
  await assert.rejects(borrarGrabacion(db, 'llamada:999'), /no existe/)
})

test('Fragua #495: un tramo escuchado se borra con su pieza, su audio y su copia sin subir; lo demás queda', async () => {
  const db = abrir(':memory:')
  const { dispositivo: d } = vincular(db, { codigo: crearCodigo(db).codigo, nombre: 'Tel' })
  let texto = ''
  _probarDispositivos({ transcribir: async () => texto })
  const t0 = Date.now() - 120 * MIN
  for (const [i, t] of ['El médico me dijo algo privado', 'Comprar pan para la cena de hoy'].entries()) {
    texto = t
    const r = await recibirVoz(db, d, Buffer.from('audio'), 'a.m4a', { modo: 'pasivo', inicio: t0 + i * 60 * MIN })
    // Como si Drive estuviera conectado: la copia en la cola, sin subir todavía.
    const archivo = path.join(process.env.MASTRO_ADJUNTOS!, `cola-${i}.m4a`)
    fs.writeFileSync(archivo, 'audio')
    const cola = Number(db.prepare(`INSERT INTO drive_cola (archivo, nombre, mime, carpeta, descripcion, origen, creado) VALUES (?, 'a.m4a', 'audio/mp4', '[]', ?, 'teléfono', ?)`).run(archivo, t, Date.now()).lastInsertRowid)
    const seg = (db.prepare('SELECT MAX(id) AS id FROM voz_segmentos').get() as { id: number }).id
    await (await import('../src/transcripciones.ts')).archivarAudio(db, { colaId: cola, nombre: 'a.m4a', refTipo: 'voz_segmento', refId: seg, piezaId: r.piezaId ?? null, texto: t })
  }
  const gs = await listarGrabaciones(db)
  assert.equal(gs.length, 2, 'dos ratos distintos')
  assert.deepEqual(gs[1].guarda, ['texto', '1 audio en tu Drive', '1 pieza'])
  const r = await borrarGrabacion(db, gs[1].clave)
  assert.deepEqual(r.fallo, [])
  assert.deepEqual(enTodos(db, 'algo privado'), [])
  assert.ok(!fs.existsSync(path.join(process.env.MASTRO_ADJUNTOS!, 'cola-0.m4a')) && fs.existsSync(path.join(process.env.MASTRO_ADJUNTOS!, 'cola-1.m4a')))
  assert.ok(enTodos(db, 'Comprar pan').includes('voz_segmentos'))
})
