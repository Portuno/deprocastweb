import { test } from 'node:test'
import assert from 'node:assert/strict'
import { abrir } from '../src/db.ts'
import { _probarModelo, pedirJson, RechazoPorRiesgo } from '../src/modelo.ts'
import { clasificar } from '../src/fallos.ts'
import { historiaSinRechazo } from '../src/takeout/nube.ts'

// ─── #402: la historia que el proveedor rechaza por riesgo alto ─────────

test('#402: un JSON cortado por «high risk» es un rechazo (no se repite igual ni cuenta como JSON inválido)', async () => {
  const db = abrir(':memory:')
  let llamadas = 0
  _probarModelo(async () => { llamadas++; return { texto: '{"eras": [{"nombre": "Arranque", "como_era": "…The request was rejected because it was considered high risk', modelo: 'x', tokens: 10 } as any })
  try {
    await assert.rejects(pedirJson({ db, clase: 'mastropiero', agenteId: 'takeout' }, 'sis', 'usu'), (e) => e instanceof RechazoPorRiesgo)
    assert.equal(llamadas, 1, 'no se pide lo mismo dos veces')
    const e = new RechazoPorRiesgo('…considered high risk')
    assert.equal(clasificar(e.message).codigo, 'rechazo_riesgo')
    assert.equal(clasificar(e.message).ajeno, true)
  } finally { _probarModelo(async () => { throw new Error('sin modelo') }) }
})

test('#402: rechazada entera, se reintenta con lo reciente y sin lo crudo; si sigue, por tramos, juntando lo que sale', async () => {
  const ms = Array.from({ length: 8 }, (_, i) => ({ fecha: `2025-0${i + 1}-01`, titulo: `m${i}`, estado: i === 1 ? 'PROBLEMA' : 'ok', ideas: [], decisiones: [], pieza: i }))
  const pedidos: { n: number; hoy: string; nota?: string }[] = []
  // El proveedor rechaza todo lo que incluye la mención «PROBLEMA» (la segunda) y lo que lleva el material crudo.
  const pedir = async (xs: { fecha: string | null; estado: string; titulo: string }[], hoy: string, nota?: string) => {
    pedidos.push({ n: xs.length, hoy, nota })
    if (xs.some((m) => m.estado === 'PROBLEMA') || hoy.includes('crudo:')) throw new RechazoPorRiesgo('considered high risk')
    return { eras: [{ nombre: `de ${xs[0].fecha}` }], ideas_para_revisar: [{ idea: xs[0].titulo }], hoy: `hoy ${xs.at(-1)!.fecha}`, cambios: null, pregunta: '¿y?' }
  }
  // Con la mitad reciente alcanza: la segunda vuelta sale sin tramos.
  const d1 = await historiaSinRechazo(ms, 'crudo: algo', pedir)
  assert.equal(pedidos.length, 2)
  assert.equal(pedidos[1].n, 4)
  assert.doesNotMatch(pedidos[1].hoy, /crudo/)
  assert.equal(d1.hoy, 'hoy 2025-08-01')
  // Si la mitad reciente también trae el problema: por tramos; el tramo rechazado se saltea y se junta el resto.
  pedidos.length = 0
  const ms2 = ms.map((m, i) => ({ ...m, estado: i === 6 ? 'PROBLEMA' : 'ok' }))
  const d2 = await historiaSinRechazo(ms2, 'nada', pedir)
  assert.equal(pedidos.length, 2 + 4)
  assert.deepEqual(d2.eras.map((e: any) => e.nombre), ['de 2025-01-01', 'de 2025-03-01', 'de 2025-05-01'])
  assert.equal(d2.hoy, 'hoy 2025-06-01', 'el hoy sale del último tramo que salió')
  // Si no sale ninguno, sigue el rechazo.
  await assert.rejects(historiaSinRechazo(ms.map((m) => ({ ...m, estado: 'PROBLEMA' })), 'x', pedir), (e) => e instanceof RechazoPorRiesgo)
  // Otro error no se tapa.
  await assert.rejects(historiaSinRechazo(ms, 'x', async () => { throw new Error('402 sin saldo') }), /sin saldo/)
})

// ─── #401: el destilado no se queda minutos en un paso ──────────────────

test('#401: pasado el tiempo del paso no se empieza otro tramo (lo hecho queda) y el catálogo va solo con lo que el tramo nombra', async () => {
  const { insertar } = await import('../src/corpus.ts')
  const { asegurarEntidad } = await import('../src/entidades.ts')
  const { _probarTakeout, destilarUnidad, SigueDespues, REPROCESO } = await import('../src/takeout/nube.ts')
  const db = abrir(':memory:')
  asegurarEntidad(db, { tipo: 'persona', nombre: 'Ana Prueba' })
  asegurarEntidad(db, { tipo: 'proyecto', nombre: 'Huerta Norte' })
  asegurarEntidad(db, { tipo: 'lugar', nombre: 'Lisboa' })
  const bloque = (quien: string) => `${`Charla con ${quien} sobre el plan. `.repeat(30)}`
  const id = insertar(db, { fuente: 'operador', titulo: 'Larga', nivel: 'propia', origenId: 'r:larga', contenido: [bloque('Ana Prueba'), bloque('alguien'), bloque('Huerta Norte')].join('\n\n') })!
  const pedidos: string[] = []
  _probarTakeout({ destilar: async (_db, _s, usuario) => { pedidos.push(usuario); await new Promise((ok) => setTimeout(ok, 30)); return { resumen: 'ok', valor: 1, temas: [], proyectos: [], personas: [], ideas: [], decisiones: [], abierto: [] } } })
  const fila = { pieza_id: id, lote: REPROCESO }
  await assert.rejects(destilarUnidad(db, fila, Date.now(), { presupuestoMs: 10, tramo: 1200 }), (e) => e instanceof SigueDespues)
  assert.equal(pedidos.length, 1, 'un tramo por vuelta con este presupuesto')
  assert.match(pedidos[0], /persona: Ana Prueba/)
  assert.doesNotMatch(pedidos[0], /Huerta Norte|Lisboa/, 'lo que el tramo no nombra no va')
  await assert.rejects(destilarUnidad(db, fila, Date.now(), { presupuestoMs: 10, tramo: 1200 }), (e) => e instanceof SigueDespues)
  await destilarUnidad(db, fila, Date.now(), { presupuestoMs: 10, tramo: 1200 })
  assert.equal(pedidos.length, 3, 'cada vuelta siguió donde quedó: ningún tramo se pidió dos veces')
  assert.match(pedidos[2], /proyecto: Huerta Norte/)
  assert.equal((db.prepare(`SELECT COUNT(*) AS n FROM takeout_tramos WHERE pieza_id = ? AND estado = 'hecho'`).get(id) as { n: number }).n, 3)
})

// ─── #386: lo de fondo en pausa no es un error, y se reanuda desde el chat ─

test('#386: modo_gasto reanuda (o pausa) una categoría desde el chat', async () => {
  const { HERRAMIENTAS, NUCLEO } = await import('../src/chat/herramientas.ts')
  const g = await import('../src/gasto.ts')
  const db = abrir(':memory:')
  g.fijarModo(db, 'fondo', 'pausa')
  assert.throws(() => g.puerta(db, 'fondo'), /De fondo está en pausa/)
  const h = HERRAMIENTAS.find((x) => x.nombre === 'modo_gasto')!
  assert.ok(NUCLEO.includes('modo_gasto'), 'a mano en cada vuelta')
  assert.equal(((await h.ejecutar({}, { db } as any)) as any).modos.fondo.modo, 'pausa')
  await h.ejecutar({ categoria: 'fondo', modo: 'normal' }, { db } as any)
  assert.doesNotThrow(() => g.puerta(db, 'fondo'))
  const r = (await h.ejecutar({ categoria: 'liga', modo: 'pausa', horas: 2 }, { db } as any)) as any
  assert.equal(r.modos.liga.modo, 'pausa')
  assert.ok(r.modos.liga.hasta > Date.now())
})

// ─── #394: Gemini sin transcripción no es un error ─────────────────────

test('#394: un video sin habla (Gemini contesta sin párrafos) queda con su motivo pero no suma a los errores', async () => {
  const yt = await import('../src/youtube.ts')
  const antes = process.env.GEMINI_API_KEY
  process.env.GEMINI_API_KEY = 'clave-de-prueba'
  try {
    const db = abrir(':memory:')
    yt._probarYoutube({
      esperar: async () => {}, web: async () => new Response('', { status: 429 }), servicio: async () => new Response('', { status: 404 }),
      gemini: async () => new Response(JSON.stringify({ candidates: [{ finishReason: 'STOP', content: { parts: [{ text: 'TITULO: Música\nCANAL: Alguien' }] } }] })),
    })
    await yt.encolarYoutube(db, 'https://www.youtube.com/watch?v=eeeeeeeeeee')
    await yt.trabajarYoutube(db)
    assert.match((db.prepare('SELECT motivo FROM youtube_cola WHERE id = ?').get('eeeeeeeeeee') as any).motivo, /Gemini no devolvió transcripción/)
    await new Promise((ok) => setTimeout(ok, 50))
    assert.equal((db.prepare(`SELECT COUNT(*) AS n FROM errores WHERE origen = 'youtube:gemini'`).get() as { n: number }).n, 0)
  } finally {
    if (antes == null) delete process.env.GEMINI_API_KEY; else process.env.GEMINI_API_KEY = antes
  }
})

// ─── #397: los avisos del teléfono no esperan al calendario ────────────

test('#397: con la caché vencida, /avisos contesta en el acto con lo guardado y renueva el calendario de fondo', async () => {
  const av = await import('../src/avisos-movil.ts')
  const db = abrir(':memory:')
  const t0 = new Date(2026, 11, 9, 9, 0).getTime()
  let version = 1
  av._probarAvisos(async () => { await new Promise((ok) => setTimeout(ok, 300)); return [{ titulo: `Reunión v${version}`, inicio: t0 + 3 * 3_600_000, lugar: null, todoElDia: false }] as any })
  const a1 = await av.proximosAvisos(db, t0)
  assert.match(a1.avisos[0].titulo, /v1/, 'la primera vez espera al calendario')
  version = 2
  const t = performance.now()
  const a2 = await av.proximosAvisos(db, t0 + 11 * 60_000)
  assert.ok(performance.now() - t < 150, `contesta sin esperar a la red (${Math.round(performance.now() - t)} ms)`)
  assert.match(a2.avisos[0].titulo, /v1/, 'con lo guardado')
  await new Promise((ok) => setTimeout(ok, 800)) // hoy y mañana: dos pedidos de 300 ms
  assert.match((await av.proximosAvisos(db, t0 + 12 * 60_000)).avisos[0].titulo, /v2/, 'la renovación de fondo ya llegó')
})
