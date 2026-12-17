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

// ─── #384: soltar o correr de fecha una tarea del plan desde el chat ─────────

test('#384: se suelta por título con motivo y el parte de vencidos ya no la trae; se corre de fecha y vuelve recién entonces', async () => {
  const db = abrir(':memory:')
  const { crearMision, leerMision } = await import('../src/misiones.ts')
  const { alertaDeVencidos } = await import('../src/alertas.ts')
  const { HERRAMIENTAS } = await import('../src/chat/herramientas.ts')
  const { asegurarPorNombre } = await import('../src/entidades.ts')
  const usar = (n: string, a: any) => HERRAMIENTAS.find((h) => h.nombre === n)!.ejecutar(a, { db } as any)
  const ahora = Date.parse('2026-12-09T09:00:00')
  const proy = asegurarPorNombre(db, 'Terreta Hub', 'proyecto')
  const a = crearMision(db, { personaje: 'jugador', asignadaPor: 'jugador', nivel: 'secundaria', titulo: 'Mandar el dossier a la galería', vence: '2026-12-05', estado: 'activa' })
  const b = crearMision(db, { personaje: 'jugador', asignadaPor: 'jugador', nivel: 'secundaria', titulo: 'Grabar el episodio piloto', vence: '2026-12-07', estado: 'activa', entidadId: proy })
  const c = crearMision(db, { personaje: 'jugador', asignadaPor: 'jugador', nivel: 'secundaria', titulo: 'Subir las fotos del evento', vence: '2026-12-08', estado: 'activa', entidadId: proy })
  assert.match(alertaDeVencidos(db, '', ahora)[0].texto, /dossier/)
  db.prepare('DELETE FROM alertas').run()

  const r = await usar('descartar_tarea_plan', { titulo: 'el dossier', motivo: 'la galería cerró' }) as any
  assert.equal(r.tareas?.[0]?.id, a.id)
  assert.equal(leerMision(db, a.id)!.estado, 'descartada')
  assert.match(leerMision(db, a.id)!.feedback ?? '', /galería cerró/)

  await usar('mover_tarea_plan', { proyecto: 'Terreta Hub', fecha: '2026-12-20' })
  assert.equal(leerMision(db, b.id)!.vence, '2026-12-20')
  assert.equal(leerMision(db, c.id)!.vence, '2026-12-20')
  assert.deepEqual(alertaDeVencidos(db, '', ahora), [], 'nada vencido: lo soltado no vuelve y lo corrido espera su fecha')
  assert.equal(alertaDeVencidos(db, '', Date.parse('2026-12-19T09:00:00')).length, 1, 'con la fecha nueva vuelve a avisar')
})

test('#384: si el título encaja con varias, no toca ninguna y pregunta', async () => {
  const db = abrir(':memory:')
  const { crearMision, leerMision } = await import('../src/misiones.ts')
  const { descartarTareasPlan } = await import('../src/tareas-plan.ts')
  const x = crearMision(db, { personaje: 'jugador', asignadaPor: 'jugador', nivel: 'secundaria', titulo: 'Llamar a Ana por el presupuesto', vence: '2026-12-05', estado: 'activa' })
  crearMision(db, { personaje: 'jugador', asignadaPor: 'jugador', nivel: 'secundaria', titulo: 'Llamar a Ana por la mudanza', vence: '2026-12-06', estado: 'activa' })
  const r = descartarTareasPlan(db, { titulo: 'llamar a ana' }, null)
  assert.ok('ambiguas' in r && r.ambiguas.length === 2)
  assert.equal(leerMision(db, x.id)!.estado, 'activa')
  assert.throws(() => descartarTareasPlan(db, { titulo: 'algo que no existe' }, null), /No encuentro/)
})

// ─── #413: lo que trae para anotar una nota de voz ─────────

test('#413: una nota de voz da de alta sus side quests, gastos e ideas una sola vez, y el chat recibe lo anotado', async () => {
  const db = abrir(':memory:')
  const { anotarDeNota, textoAnotado } = await import('../src/nota-anotaciones.ts')
  const { listarMisiones } = await import('../src/misiones.ts')
  const { HERRAMIENTAS } = await import('../src/chat/herramientas.ts')
  // Como la #48774: camina, cuenta lo que gastó, se acuerda de un encargo y tira una idea.
  const nota = 'Bueno, salí a caminar. Gasté 4500 en la verdulería. Tengo que comprarle el regalo a mi vieja antes del sábado. Y se me ocurrió armar un newsletter con los episodios del podcast, podría probarlo esta semana con la lista que ya tengo.'
  const { ingerir } = await import('../src/mastropiero.ts')
  const pieza = ingerir(db, { fuente: 'operador', nivel: 'propia', titulo: 'Nota de voz', contenido: nota }).corpusId
  let llamadas = 0
  _probarModelo(async () => {
    llamadas++
    return { texto: JSON.stringify({
      side_quests: [{ titulo: 'Comprarle el regalo a mi vieja', detalle: 'antes del sábado', vence: '2026-12-12' }],
      gastos: [{ monto: -4500, moneda: 'ARS', descripcion: 'verdulería', fecha: null, dicho: 'Gasté 4500 en la verdulería' }],
      ideas: [{ idea: 'Newsletter con los episodios del podcast', que_es: 'un envío semanal', prueba_7_dias: 'mandarlo una vez a la lista que ya tiene', proyecto: null }],
    }), modelo: 'x', tokens: 10 } as any
  })
  try {
    const r = await HERRAMIENTAS.find((h) => h.nombre === 'anotar_de_nota')!.ejecutar({ pieza }, { db } as any) as any
    assert.equal(r.sideQuests.length, 1)
    assert.equal(r.gastos[0].monto, -4500)
    assert.equal(r.ideas.length, 1)
    const misiones = listarMisiones(db, { personaje: 'jugador' })
    assert.ok(misiones.some((m) => /regalo/.test(m.titulo) && m.vence === '2026-12-12' && m.creadaPor === 'nota_de_voz'))
    assert.ok(misiones.some((m) => /Newsletter/i.test(m.titulo) || /Newsletter/i.test(m.detalle ?? '')), 'la idea quedó como ficha')
    assert.match(textoAnotado(r), /side quest «Comprarle el regalo/)
    assert.match(textoAnotado(r), /gasto de 4500 ARS/)
    // La misma nota otra vez (reintento del audio, o pedirlo de nuevo): no se duplica ni se vuelve a pedir al modelo.
    const otra = await anotarDeNota(db, nota, { pieza })
    assert.equal(otra.yaEstaba, true)
    assert.equal(llamadas, 1)
    assert.equal(listarMisiones(db, { personaje: 'jugador' }).length, misiones.length)
  } finally { _probarModelo(async () => { throw new Error('sin modelo') }) }
})

test('#413: si el modelo falla o la nota no trae nada, no rompe y el chat lo sabe', async () => {
  const db = abrir(':memory:')
  const { anotarDeNota, textoAnotado } = await import('../src/nota-anotaciones.ts')
  _probarModelo(async () => { throw new Error('caído') })
  const r = await anotarDeNota(db, 'Una nota larga sin nada concreto para anotar, solo pensando en voz alta.', { pieza: 1 })
  assert.deepEqual(r, { sideQuests: [], gastos: [], ideas: [] })
  assert.equal(textoAnotado(r), '')
})

// ─── #406 y #407: álbumes en la Librería; papers en sentido amplio ─────────

test('#406: «album» es un tipo de la Librería, con artista, año, sello, estado y valoración; se filtra y el chat lo suma', async () => {
  const db = abrir(':memory:')
  const { agregarObra, conteos, editarObra, listarObras, aCsv } = await import('../src/libreria.ts')
  const { HERRAMIENTAS } = await import('../src/chat/herramientas.ts')
  const agregar = HERRAMIENTAS.find((h) => h.nombre === 'agregar_obra')!
  assert.ok(JSON.stringify(agregar.parametros).includes('"album"'))
  const r = await agregar.ejecutar({ tipo: 'album', titulo: 'Clics modernos', autor: 'Charly García', anio: 1983, sello: 'Interdisc', estado: 'referencia', valoracion: 12 }, { db } as any) as any
  assert.equal(r.nueva, true)
  agregarObra(db, { tipo: 'libro', titulo: 'Rayuela' })
  const albumes = listarObras(db, { tipo: 'album' })
  assert.deepEqual(albumes.map((o) => [o.titulo, o.autor, o.anio, o.sello, o.estado, o.valoracion]), [['Clics modernos', 'Charly García', 1983, 'Interdisc', 'referencia', 12]])
  assert.equal(conteos(db).album.total, 1)
  assert.equal(editarObra(db, albumes[0].id, { sello: 'Sony' })!.sello, 'Sony')
  assert.match(aCsv(albumes), /,clase,sello\nalbum,Clics modernos/)
  const { PARECE_OBRA } = await import('../src/obras-menciones.ts')
  assert.ok(PARECE_OBRA.test('quiero oír Artaud de Spinetta'))
  assert.ok(PARECE_OBRA.test('este disco está bueno'))
})

test('#407: un paper puede ser manual, tratado, compendio, biblioteca o ley (clase opcional); el tipo interno no cambia', async () => {
  const db = abrir(':memory:')
  const { agregarObra, editarObra, leerObra } = await import('../src/libreria.ts')
  const { HERRAMIENTAS } = await import('../src/chat/herramientas.ts')
  const viejo = agregarObra(db, { tipo: 'paper', titulo: 'Attention Is All You Need' }).obra
  assert.equal(viejo.subtipo, null, 'lo ya cargado queda igual')
  const ley = await HERRAMIENTAS.find((h) => h.nombre === 'agregar_obra')!.ejecutar({ tipo: 'paper', clase: 'ley', titulo: 'Ley de Contrato de Trabajo 20.744' }, { db } as any) as any
  assert.equal(ley.obra.tipo, 'paper')
  assert.equal(ley.obra.subtipo, 'ley')
  assert.equal(editarObra(db, viejo.id, { subtipo: 'Artículo' })!.subtipo, 'articulo')
  assert.throws(() => editarObra(db, viejo.id, { subtipo: 'novela' }), /Clase de paper desconocida/)
  assert.equal(agregarObra(db, { tipo: 'libro', titulo: 'Ficciones', subtipo: 'manual' }).obra.subtipo, null, 'solo los papers llevan clase')
  assert.equal(leerObra(db, viejo.id)!.tipo, 'paper')
  const { PARECE_OBRA } = await import('../src/obras-menciones.ts')
  assert.ok(PARECE_OBRA.test('tengo este manual de armonía'))
  assert.ok(PARECE_OBRA.test('esta ley me sirve'))
})

// ─── #392: PDF legible en el teléfono sin zoom ─────────

test('#392: el cuerpo del PDF va en 12 pt con interlineado 1,4 y los títulos se distinguen bien', async () => {
  const { pdfDesdeMarkdown, TIPOGRAFIA } = await import('../src/pdf.ts')
  assert.ok(TIPOGRAFIA.cuerpo >= 11 && TIPOGRAFIA.cuerpo <= 12)
  assert.equal(TIPOGRAFIA.interlineado, 1.4)
  assert.ok(TIPOGRAFIA.titulo >= TIPOGRAFIA.cuerpo * 2 && TIPOGRAFIA.h2 >= TIPOGRAFIA.cuerpo * 1.4, 'jerarquía marcada')
  const pdf = pdfDesdeMarkdown('# Informe\n\n## Sección\n\nUn párrafo.\n\nOtro párrafo que sigue.').toString('latin1')
  assert.match(pdf, new RegExp(`/F1 ${TIPOGRAFIA.cuerpo} Tf`))
  assert.match(pdf, new RegExp(`/F2 ${TIPOGRAFIA.titulo} Tf`))
  // Dos líneas de cuerpo seguidas quedan a 12 × 1,4 (más el aire entre párrafos).
  const ys = [...pdf.matchAll(/\/F1 12 Tf [\d.]+ ([\d.]+) Td/g)].map((m) => Number(m[1]))
  assert.equal(Math.round((ys[0] - ys[1]) * 10) / 10, 23.8)
})

// ─── #416: dónde actúa Mastropiero ─────────

test('#416: cada superficie dice qué lee, escribe y dispara, con herramientas que existen, y su estado se mira en vivo', async () => {
  const db = abrir(':memory:')
  const { SUPERFICIES, superficies } = await import('../src/superficies.ts')
  const { HERRAMIENTAS, NUCLEO } = await import('../src/chat/herramientas.ts')
  const nombres = new Set(HERRAMIENTAS.map((h) => h.nombre))
  for (const s of SUPERFICIES) for (const h of s.herramientas) assert.ok(nombres.has(h), `${s.id}: no existe la herramienta ${h}`)
  for (const id of ['web', 'telefono', 'compu', 'telegram', 'whatsapp', 'gmail', 'drive', 'calendario', 'mcp', 'taller', 'liga', 'fragua', 'artefactos']) assert.ok(SUPERFICIES.some((s) => s.id === id), id)
  const antes = process.env.TELEGRAM_BOT_TOKEN
  delete process.env.TELEGRAM_BOT_TOKEN
  try {
    const t = superficies(db)
    const de = (id: string) => t.superficies.find((s) => s.id === id)!
    assert.equal(de('telegram').estado, 'sin conectar', 'sin token no se hace pasar por conectado')
    assert.equal(de('telefono').estado, 'sin conectar')
    assert.equal(de('web').estado, 'siempre')
    assert.match(de('artefactos').falta!, /permiso «encargos»/) // la vía existe desde la segunda mitad de #416
    db.prepare(`INSERT INTO dispositivos (nombre, plataforma, tipo, estado, prefijo, token_hash, creado_en) VALUES ('Huawei', 'android', 'telefono', 'activo', 'abc', 'x', 1)`).run()
    assert.equal(superficies(db, 'telefono').superficies[0].estado, 'conectada')
    assert.match(t.contexto, /misma base/)
  } finally { if (antes !== undefined) process.env.TELEGRAM_BOT_TOKEN = antes }
  assert.ok(NUCLEO.includes('ver_superficies'))
})

// ─── #382: Suministros como preparación ─────────

test('#382: la despensa da autonomía en días por calorías y agua, cobertura por estrato, rotación, huecos y repone a compras', async () => {
  const db = abrir(':memory:')
  const m = await import('../src/suministros.ts')
  const { listarCompras } = await import('../src/compras.ts')
  const ahora = Date.parse('2026-12-09T10:00:00')
  m.fijarPersonas(db, 2)
  m.guardarSuministro(db, { nombre: 'Bidón de agua 5 L', categoria: 'agua', estrato: '72h', cantidad: 8, litros: 5, minimo: 4 }, ahora)
  m.guardarSuministro(db, { nombre: 'Arroz 1 kg', categoria: 'comida', estrato: '2_semanas', cantidad: 10, kcal: 3600, vence: '2026-12-20' }, ahora)
  const p = m.panoramaSuministros(db, ahora)
  assert.equal(p.autonomia.porAgua, 5, '40 L / (2 × 4 L)')
  assert.equal(p.autonomia.porComida, 9)
  assert.equal(p.autonomia.dias, 5)
  assert.equal(p.autonomia.limita, 'agua')
  assert.equal(p.estratos[0].cobertura, 0, 'la mochila sin comida no sostiene ni un día')
  assert.equal(p.estratos[1].cobertura, 5 / 14)
  assert.ok(p.estratos[0].huecos.includes('Botiquín y medicación'))
  assert.deepEqual(p.rotar.map((r) => r.nombre), ['Arroz 1 kg'])
  assert.deepEqual(p.sinRedundancia.map((x) => x.depende), ['Bidón de agua 5 L'])
  const r = m.ajustarCantidad(db, 'bidon de agua', -6, ahora)
  assert.equal(r.suministro.cantidad, 2)
  assert.equal(r.aCompras, true)
  assert.ok(listarCompras(db).some((c) => c.item === 'Bidón de agua 5 L'), 'una sola lista: Suministros alimenta Compras')
})

// ─── #410: cuadernos a NotebookLM por Drive ─────────

test('#410: un cuaderno sale a su Drive como carpeta con un Doc por fuente y un índice; rehacerlo no duplica y el notebook queda vinculado', async () => {
  const db = abrir(':memory:')
  const { fijarAjuste } = await import('../src/db.ts')
  const { _probarGoogle } = await import('../src/google/oauth.ts')
  const { crearCuaderno } = await import('../src/cuadernos.ts')
  const { ingerir } = await import('../src/mastropiero.ts')
  const { exportarANotebookLM, vincularNotebook, vinculos } = await import('../src/notebooklm.ts')
  fijarAjuste(db, 'google_refresh', 'r1')
  fijarAjuste(db, 'google_alcances', 'https://www.googleapis.com/auth/drive.file')
  const env = { id: process.env.GOOGLE_OAUTH_ID, s: process.env.GOOGLE_OAUTH_SECRETO }
  process.env.GOOGLE_OAUTH_ID = 'id'; process.env.GOOGLE_OAUTH_SECRETO = 'secreto'
  const carpetas: { id: string; nombre: string }[] = []
  const archivos: { id: string; name: string; padre: string; mimeType: string }[] = []
  const reemplazos: string[] = []
  const json = (x: unknown) => new Response(JSON.stringify(x), { status: 200, headers: { 'content-type': 'application/json' } })
  _probarGoogle((async (u: string, init: RequestInit = {}) => {
    const url = String(u); const metodo = init.method ?? 'GET'
    if (url.includes('oauth2.googleapis.com/token')) return json({ access_token: 'a', expires_in: 3600 })
    if (metodo === 'POST' && url.startsWith('https://www.googleapis.com/drive/v3/files?fields=id')) { const b = JSON.parse(String(init.body)); const id = `c${carpetas.length + 1}`; carpetas.push({ id, nombre: b.name }); return json({ id }) }
    if (metodo === 'POST' && url.includes('uploadType=multipart')) {
      const meta = JSON.parse(Buffer.from(init.body as Uint8Array).toString('utf8').split(/\r\n\r\n/)[1].split('\r\n--')[0])
      const id = `a${archivos.length + 1}`; archivos.push({ id, name: meta.name, padre: meta.parents[0], mimeType: meta.mimeType }); return json({ id, webViewLink: `https://docs/${id}` })
    }
    if (metodo === 'PATCH') { reemplazos.push(url); return json({ id: 'x' }) }
    if (metodo === 'GET' && url.includes('/drive/v3/files?')) { const padre = /'([^']+)'(?:\+|%20| )in(?:\+|%20| )parents/.exec(decodeURIComponent(url))?.[1]; return json({ files: archivos.filter((f) => f.padre === padre).map((f) => ({ ...f, webViewLink: `https://docs/${f.id}` })) }) }
    return json({})
  }) as any)
  try {
    const c = crearCuaderno(db, 'Arquetipo 12 · El Juez')
    const a = ingerir(db, { fuente: 'operador', nivel: 'propia', titulo: 'Sobre la justicia', contenido: 'Lo que pienso de la justicia.' }).corpusId
    const b = ingerir(db, { fuente: 'operador', nivel: 'propia', titulo: 'El juicio', contenido: 'Juzgar sin apuro.' }).corpusId
    db.prepare('INSERT INTO cuaderno_fuentes (cuaderno_id, pieza_id) VALUES (?, ?), (?, ?)').run(c.id, a, c.id, b)
    const r = await exportarANotebookLM(db, 'el juez')
    assert.equal(r.fuentes, 2)
    assert.equal(r.documentos, 3, 'dos fuentes y el índice')
    assert.deepEqual(carpetas.map((x) => x.nombre).slice(-2), ['NotebookLM', 'Arquetipo 12 · El Juez'])
    assert.deepEqual(archivos.map((x) => x.name).sort(), ['000 · Índice', '001 · Sobre la justicia', '002 · El juicio'])
    assert.ok(archivos.every((x) => x.mimeType === 'application/vnd.google-apps.document'))
    await exportarANotebookLM(db, c.id)
    assert.equal(archivos.length, 3, 'rehacerlo reescribe, no duplica')
    assert.ok(reemplazos.length >= 3)
    assert.throws(() => vincularNotebook(db, c.id, 'https://otra.cosa/x'), /notebooklm/)
    vincularNotebook(db, c.id, 'https://notebooklm.google.com/notebook/abc')
    const v = vinculos(db).find((x) => x.cuadernoId === c.id)!
    assert.equal(v.notebookUrl, 'https://notebooklm.google.com/notebook/abc')
    assert.match(v.carpetaLink!, /drive\.google\.com\/drive\/folders\//)
  } finally {
    _probarGoogle(fetch)
    if (env.id === undefined) delete process.env.GOOGLE_OAUTH_ID; else process.env.GOOGLE_OAUTH_ID = env.id
    if (env.s === undefined) delete process.env.GOOGLE_OAUTH_SECRETO; else process.env.GOOGLE_OAUTH_SECRETO = env.s
  }
})

// ─── #379 y #380: la compuerta antes del gasto y su matriz de valores ─────────

test('#379/#380: sin evidencia todo pasa; con lo cribado, la matriz deja pasar lo parecido a lo sellado, guarda lo parecido a lo descartado y respeta el tope del día', async () => {
  const db = abrir(':memory:')
  const { ingerir } = await import('../src/mastropiero.ts')
  const { leerTarea, reanudarIngesta } = await import('../src/bus.ts')
  const c = await import('../src/compuerta.ts')
  const { fijarAjuste } = await import('../src/db.ts')
  const T = Date.UTC(2026, 11, 9, 12)
  ;(await import('../src/corpus.ts')).asegurarFuente(db, { id: 'feed', nombre: 'Feed', nivel: 'investigacion' })
  const bueno = (i: number) => `Sobre la justicia, el juicio y el tribunal interior número ${i}: juzgar despacio, sentencia propia, equidad y criterio.`
  const malo = (i: number) => `Resumen del partido ${i}: gol, tribuna, delantero, arquero, campeonato y fixture de la fecha.`
  // Sin evidencia: la compuerta no decide, todo pasa como antes.
  const cero = ingerir(db, { fuente: 'feed', nivel: 'investigacion', titulo: 'Partido cero', contenido: malo(0) }, T)
  assert.equal(cero.tarea.estado, 'pendiente')
  assert.equal(c.decidir(db, cero.corpusId, T).decididaPor, 'sin_matriz')
  // Lo cribado: seis piezas suyas pesadas alto, seis del feed descartadas.
  for (let i = 1; i <= 6; i++) {
    db.prepare('UPDATE corpus SET peso = 9 WHERE id = ?').run(ingerir(db, { fuente: 'operador', nivel: 'propia', titulo: `Justicia ${i}`, contenido: bueno(i) }, T).corpusId)
    db.prepare('UPDATE corpus SET peso = 1 WHERE id = ?').run(ingerir(db, { fuente: 'feed', nivel: 'investigacion', titulo: `Partido ${i}`, contenido: malo(i) }, T).corpusId)
  }
  c.invalidarMatriz(db)
  const m = c.matriz(db, T)
  assert.ok(m.activa && m.version, 'con cinco de cada lado, la matriz decide')
  assert.ok(m.ejes.find((e) => e.id === 'tema')!.peso > 0)
  fijarAjuste(db, 'destilar_por_dia', '1')
  const pasa = ingerir(db, { fuente: 'operador', nivel: 'propia', titulo: 'Justicia nueva', contenido: bueno(99) }, T + 1000)
  assert.equal(pasa.tarea.estado, 'pendiente')
  const d = c.decidir(db, pasa.corpusId, T + 1000)
  assert.equal(d.salida, 'pasa')
  assert.ok(d.valor! > m.corte && d.porque.length, 'declara su valor esperado y de dónde sale')
  const noPasa = ingerir(db, { fuente: 'feed', nivel: 'investigacion', titulo: 'Partido nuevo', contenido: malo(99) }, T + 2000)
  assert.equal(noPasa.tarea.estado, 'en_espera')
  assert.equal(c.decidir(db, noPasa.corpusId, T + 2000).salida, 'no_pasa')
  assert.ok(db.prepare('SELECT 1 FROM corpus WHERE id = ?').get(noPasa.corpusId), 'lo que no pasa queda en el corpus')
  const espera = ingerir(db, { fuente: 'operador', nivel: 'propia', titulo: 'Justicia de mañana', contenido: bueno(98) }, T + 3000)
  assert.equal(espera.tarea.estado, 'en_espera', 'pasa, pero el tope de hoy ya se usó')
  // Al otro día, el reparto despierta lo que pasó y nunca lo que no pasó.
  assert.equal(reanudarIngesta(db, {}, T + 2 * 86_400_000), 1)
  assert.equal(leerTarea(db, espera.tarea.id)!.estado, 'pendiente')
  assert.equal(leerTarea(db, noPasa.tarea.id)!.estado, 'en_espera')
  // Él corrige: cuenta como evidencia y la matriz se recalibra (versión nueva).
  const r = c.decidirPieza(db, noPasa.corpusId, 'pasa', T + 3 * 86_400_000)
  assert.equal(r.corrigio, true)
  assert.equal(leerTarea(db, noPasa.tarea.id)!.estado, 'pendiente')
  assert.ok(c.matriz(db, T + 3 * 86_400_000).version! > m.version!)
})

test('#379: una fuente entera se marca «solo guardar» o «destilar siempre», y el informe cruza tokens con piezas citadas', async () => {
  const db = abrir(':memory:')
  const { ingerir } = await import('../src/mastropiero.ts')
  const { leerTarea } = await import('../src/bus.ts')
  const c = await import('../src/compuerta.ts')
  const T = Date.UTC(2026, 11, 9, 12)
  ;(await import('../src/corpus.ts')).asegurarFuente(db, { id: 'youtube', nombre: 'YouTube', nivel: 'investigacion' })
  const a = ingerir(db, { fuente: 'youtube', nivel: 'investigacion', titulo: 'Video', contenido: 'un video de un canal' }, T)
  assert.equal(c.fijarPolitica(db, 'youtube', 'guardar', T).rehechas, 1)
  assert.equal(leerTarea(db, a.tarea.id)!.estado, 'en_espera')
  const b = ingerir(db, { fuente: 'youtube', nivel: 'investigacion', titulo: 'Otro video', contenido: 'otro video del canal' }, T)
  assert.equal(b.tarea.estado, 'en_espera', 'lo nuevo de esa fuente tampoco se destila')
  assert.equal(c.decidir(db, b.corpusId, T).salida, 'no_pasa')
  c.fijarPolitica(db, 'youtube', 'siempre', T + 1)
  assert.equal(leerTarea(db, a.tarea.id)!.estado, 'pendiente')
  assert.throws(() => c.fijarPolitica(db, 'no-existe', 'guardar'), /No conozco/)
  // El informe: dos destiladas, una citada → la mitad de los tokens se fue en lo que nadie usó.
  db.prepare(`UPDATE tareas SET estado = 'hecha', actualizada_en = ? WHERE id IN (?, ?)`).run(T + 10, a.tarea.id, b.tarea.id)
  db.prepare(`INSERT INTO llamadas (motor, modelo, clase, agente_id, tokens_in, tokens_out, en) VALUES ('nan', 'm', 'extractor', 'x', 900, 100, ?)`).run(T + 5)
  const conv = Number(db.prepare(`INSERT INTO conversaciones (con, creada_en, actualizada_en) VALUES ('mastropiero', ?, ?)`).run(T, T).lastInsertRowid)
  db.prepare(`INSERT INTO mensajes (conversacion_id, rol, texto, en) VALUES (?, 'asistente', ?, ?)`).run(conv, `Como dice el video [#${a.corpusId}]`, T + 20)
  const r = c.informeCompuerta(db, 7, T + 100)
  assert.equal(r.destiladas, 2)
  assert.equal(r.citadas, 1)
  assert.equal(r.tokens, 1000)
  assert.equal(r.tokensSinUso, 500)
  assert.match(c.textoInforme(r), /50 %/)
})

// ─── #418: el envoltorio de integridad no es el culpable ─────────

test('#418: el tiempo de SQLite dentro del envoltorio de integridad se le atribuye a quien hizo la consulta', async () => {
  const { trabasDe } = await import('../src/trabas.ts')
  const m = (id: number, url: string, functionName: string, lineNumber: number, children: number[] = []) => ({ id, callFrame: { url, functionName, lineNumber }, children })
  const perfil = {
    nodes: [m(1, '', '(root)', 0, [2]), m(2, 'file:///app/src/semantica.ts', 'archivoRelevante', 416, [3]), m(3, 'file:///app/src/integridad.ts', 'st.<computed>', 90, [4]), m(4, '', 'all', 0)],
    samples: Array(150).fill(4),
    timeDeltas: Array(150).fill(10_000),
  }
  const [t] = trabasDe(perfil as any, 1000)
  assert.equal(t.codigo[0].donde, 'src/semantica.ts:417 archivoRelevante')
})

test('#418: la historia de los proyectos lee los destilados por la clave, sin ordenar todos los hechos en cada tanda', async () => {
  const db = abrir(':memory:')
  const plan = db.prepare(`EXPLAIN QUERY PLAN SELECT pieza_id, salida FROM takeout_destilado NOT INDEXED WHERE (lote = ? OR ? = 'x') AND estado = 'hecho' AND salida IS NOT NULL AND pieza_id > ? ORDER BY pieza_id LIMIT 500`).all('a', 'a', 0) as { detail: string }[]
  const texto = plan.map((p) => p.detail).join(' | ')
  assert.match(texto, /INTEGER PRIMARY KEY|rowid/i)
  assert.doesNotMatch(texto, /TEMP B-TREE/i)
})

// ─── #419: pedir una forja con otra en curso la deja en cola ─────────

test('#419: dos forjas pedidas a la vez no tiran «Ya hay algo en la fragua»: la segunda queda en cola y corre cuando se libera', async () => {
  const db = abrir(':memory:')
  const fc = await import('../src/fragua-chat.ts')
  const corridas: number[] = []
  let soltar!: () => void
  const primera = new Promise<void>((ok) => { soltar = ok })
  fc._probarTurnoFragua({
    pausaMs: 5,
    forjar: (async (d: any, p: { propuestaId?: number | null }) => {
      const id = Number(d.prepare(`INSERT INTO fragua (propuesta_id, pedido, rama, estado, creada_en) VALUES (?, 'x', '', 'haciendo', ?)`).run(p.propuestaId, Date.now()).lastInsertRowid)
      corridas.push(p.propuestaId!)
      if (corridas.length === 1) await primera
      d.prepare(`UPDATE fragua SET estado = 'fallo' WHERE id = ?`).run(id)
      return { id, propuestaId: p.propuestaId, estado: 'fallo', archivos: [], resumen: null } as any
    }) as any,
  })
  const errores: unknown[] = []
  const log = console.error
  console.error = (...a: unknown[]) => { errores.push(a) }
  try {
    const a = fc.forjarYAvisar(db, { propuestaId: 1 })
    const b = fc.forjarYAvisar(db, { propuestaId: 2 })
    assert.deepEqual(a, { enCola: false, delante: 0 })
    assert.equal(b.enCola, true)
    assert.equal(b.delante, 1)
    assert.match(fc.avisoDeCola(b)!, /otra forja delante/)
    await new Promise((ok) => setTimeout(ok, 30))
    assert.deepEqual(corridas, [1], 'la segunda espera')
    soltar()
    for (let i = 0; i < 100 && corridas.length < 2; i++) await new Promise((ok) => setTimeout(ok, 10))
    assert.deepEqual(corridas, [1, 2], 'y corre sola cuando se libera')
    assert.ok(!errores.some((e) => /Ya hay algo en la fragua/.test(String(e))))
  } finally { console.error = log; fc._probarTurnoFragua({ pausaMs: 5000, forjar: (await import('../src/fragua.ts')).forjarMejora }) }
})

// ─── #417: ordenar su Drive ─────────

test('#417: listar una carpeta (paginada), crear carpetas anidadas, copiar, y mover solo lo que Google deja (lo demás dice por qué)', async () => {
  const db = abrir(':memory:')
  const { fijarAjuste } = await import('../src/db.ts')
  const { _probarGoogle } = await import('../src/google/oauth.ts')
  const d = await import('../src/google/drive.ts')
  fijarAjuste(db, 'google_refresh', 'r1')
  fijarAjuste(db, 'google_alcances', 'https://www.googleapis.com/auth/drive.readonly https://www.googleapis.com/auth/drive.file')
  const env = { id: process.env.GOOGLE_OAUTH_ID, s: process.env.GOOGLE_OAUTH_SECRETO }
  process.env.GOOGLE_OAUTH_ID = 'id'; process.env.GOOGLE_OAUTH_SECRETO = 'secreto'
  const carpetas: string[] = []
  const movidos: string[] = []
  const copias: { id: string; parents: string[] }[] = []
  const json = (x: unknown, status = 200) => new Response(JSON.stringify(x), { status, headers: { 'content-type': 'application/json' } })
  const A = 'archivoDeDeprocast00001', B = 'archivoSuyoPropio000002'
  _probarGoogle((async (u: string, init: RequestInit = {}) => {
    const url = decodeURIComponent(String(u)).replace(/\+/g, ' '); const metodo = init.method ?? 'GET'
    if (url.includes('oauth2.googleapis.com/token')) return json({ access_token: 'a', expires_in: 3600 })
    if (metodo === 'POST' && url.startsWith('https://www.googleapis.com/drive/v3/files?fields=id')) { const b = JSON.parse(String(init.body)); carpetas.push(b.name); return json({ id: `carpeta${carpetas.length}xxxxxxxxxxxx` }) }
    if (metodo === 'POST' && url.includes('/copy')) { const id = url.split('/files/')[1].split('/copy')[0]; copias.push({ id, parents: JSON.parse(String(init.body)).parents }); return json({ id: `copia-${id}`, name: `Copia de ${id}`, webViewLink: 'https://x' }) }
    if (metodo === 'PATCH') { const id = url.split('/files/')[1].split('?')[0]; if (id === B) return json({ error: { message: 'insufficientFilePermissions' } }, 403); movidos.push(id); return json({ id, webViewLink: 'https://y' }) }
    if (metodo === 'GET' && url.includes('fields=name,parents')) { const id = url.split('/files/')[1].split('?')[0]; return json({ name: id === A ? 'Planilla.xlsx' : 'Mio.docx', parents: ['raizVieja'] }) }
    if (metodo === 'GET' && url.includes('in parents')) {
      return url.includes('pageToken=p2') ? json({ files: [{ id: 'f3', name: 'C.pdf', mimeType: 'application/pdf' }] })
        : json({ nextPageToken: 'p2', files: [{ id: 'f1', name: 'A', mimeType: 'application/vnd.google-apps.folder' }, { id: 'f2', name: 'B.xlsx', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', modifiedTime: '2026-12-09T10:00:00Z' }] })
    }
    return json({ error: { message: `no simulado ${metodo} ${url}` } }, 500)
  }) as any)
  try {
    const c = await d.crearCarpetas(db, 'Cuadernos/01 Deprocast')
    assert.deepEqual(carpetas, ['Mastropiero', 'Cuadernos', '01 Deprocast'])
    assert.equal(c.ruta, 'Mastropiero/Cuadernos/01 Deprocast')
    const l = await d.listarCarpeta(db, 'Cuadernos/01 Deprocast')
    assert.deepEqual(l.archivos.map((x) => `${x.nombre}:${x.tipo}`), ['A:carpeta', 'B.xlsx:excel', 'C.pdf:pdf'])
    assert.equal(carpetas.length, 3, 'la ruta ya existía: no se crea de nuevo')
    const m = await d.moverArchivos(db, [A, B], 'Cuadernos/01 Deprocast')
    assert.deepEqual(movidos, [A])
    assert.equal(m.sinPermiso, 1)
    assert.equal(m.hechos.find((h) => h.archivo === B)!.ok, false)
    assert.match(m.hechos.find((h) => h.archivo === B)!.error!, /copiar/)
    const k = await d.copiarArchivos(db, [B], 'Cuadernos/01 Deprocast')
    assert.ok(k.hechos[0].ok)
    assert.equal(copias[0].id, B)
    await assert.rejects(d.crearCarpetas(db, ''), /destino|ruta/)
  } finally {
    _probarGoogle(fetch)
    if (env.id === undefined) delete process.env.GOOGLE_OAUTH_ID; else process.env.GOOGLE_OAUTH_ID = env.id
    if (env.s === undefined) delete process.env.GOOGLE_OAUTH_SECRETO; else process.env.GOOGLE_OAUTH_SECRETO = env.s
  }
})

// ─── #415: los artefactos son destino propio ─────────

test('#415: un artefacto en el título va a su módulo (no a la web, ni a la forja de la noche); si solo lo nombra el detalle, se pregunta; queda la superficie', async () => {
  const db = abrir(':memory:')
  const { HERRAMIENTAS } = await import('../src/chat/herramientas.ts')
  const { conCanal } = await import('../src/telegram.ts')
  const fm = await import('../src/fragua-modulos.ts')
  const { propuestasParaForjar } = await import('../src/fragua.ts')
  const proponer = (a: any) => HERRAMIENTAS.find((h) => h.nombre === 'proponer_mejora')!.ejecutar({ area: 'pantalla', prioridad: 'media', aparte: true, ...a }, { db, conversacionId: null } as any) as Promise<any>
  const slop = await conCanal({ nombre: 'WhatsApp', decir: async () => null, bajar: async () => ({ datos: Buffer.alloc(0), nombre: '' }) }, () =>
    proponer({ titulo: 'Slop or Not: mazo para la app móvil', detalle: 'Que el mazo cargue las cartas nuevas.' }))
  assert.equal(slop.forjando, false)
  assert.match(slop.porque, /Slop or Not.*Grok/)
  const fila = db.prepare('SELECT modulo, superficie, origen FROM propuestas WHERE id = ?').get(slop.propuesta) as any
  assert.deepEqual({ ...fila }, { modulo: 'slopornot', superficie: 'WhatsApp', origen: 'chat' })
  const dudosa = await proponer({ titulo: 'Que el botón de compartir funcione', detalle: 'Lo vi en Morpheon al mandar un sueño.' })
  assert.match(dudosa.pregunta, /Morpheon/)
  assert.equal((db.prepare('SELECT superficie FROM propuestas WHERE id = ?').get(dudosa.propuesta) as any).superficie, 'pantalla')
  const web = await proponer({ titulo: 'Ordenar la lista de gastos por fecha', detalle: 'En la pantalla de Gasto.' })
  assert.equal(web.pregunta, undefined)
  const noche = propuestasParaForjar(db, 10).map((p) => p.id)
  assert.ok(!noche.includes(slop.propuesta), 'la del artefacto no entra a la forja de la noche')
  assert.ok(noche.includes(web.propuesta))
  fm.cambiarModulo(db, dudosa.propuesta, 'morpheon', 'chat')
  assert.ok(!propuestasParaForjar(db, 10).some((p) => p.id === dudosa.propuesta))
  assert.deepEqual(fm.modulosMencionados('Slop Curator y Chwit'), ['chwit', 'slopornot'])
})

// ─── /version con los turnos por etapa ─────────

test('/version: los últimos turnos del chat por etapa, solo números (ni texto ni conversación)', async () => {
  const db = abrir(':memory:')
  const { turnosVistos } = await import('../src/registro-turnos.ts')
  const ins = db.prepare('INSERT INTO chat_tiempos (conversacion_id, tipo, total_ms, etapas, vueltas, en, tokens) VALUES (?, ?, ?, ?, ?, ?, ?)')
  for (let i = 0; i < 10; i++) ins.run(7, 'completo', 1000 + i, JSON.stringify({ historial: 40, archivo: 900 + i, primera: 3000 }), 1, Date.UTC(2026, 11, 10, 8, i), 5000)
  const t = turnosVistos(db)
  assert.equal(t.length, 8)
  assert.equal(t.at(-1)!.ms, 1009, 'el último al final, como las trabas')
  assert.equal(t.at(-1)!.etapas.archivo, 909)
  assert.deepEqual(Object.keys(t[0]).sort(), ['en', 'etapas', 'ms', 'tipo', 'tokens', 'vueltas'])
  db.prepare('UPDATE chat_tiempos SET pasos = ? WHERE id = (SELECT MAX(id) FROM chat_tiempos)').run(JSON.stringify({ pasos: [{ que: 'modelo', ms: 3000 }, { que: 'leer_de_drive', ms: 40000 }], llamadas: [{ modelo: 'x', ms: 2900, tokens: 46000 }] }))
  const u = turnosVistos(db).at(-1)!
  assert.equal(u.pasos![1].que, 'leer_de_drive')
  assert.equal(u.llamadas![0].tokens, 46000)
})

test('los vectores de la memoria: un recuerdo nuevo se suma sin releer la tabla; si se borra algo, se relee', async () => {
  const { vectoresDe, vecABlob } = await import('../src/semantica.ts')
  const db = abrir(':memory:')
  const ins = db.prepare(`INSERT OR REPLACE INTO vec_items (tipo, id, modelo, vec, en) VALUES ('memoria', ?, 'm', ?, 1)`)
  const v = (x: number) => vecABlob(new Float32Array([x, 0, 0, 0]))
  for (let i = 1; i <= 3; i++) ins.run(i, v(i))
  const a = vectoresDe(db, 'memoria')
  assert.equal(a.size, 3)
  assert.equal(vectoresDe(db, 'memoria'), a, 'sin cambios, el mismo mapa')
  ins.run(4, v(4))
  const b = vectoresDe(db, 'memoria')
  assert.equal(b.size, 4)
  assert.equal(b.get(4)![0], 4)
  assert.equal(b.get(1), a.get(1), 'lo que ya estaba no se vuelve a decodificar')
  db.prepare(`DELETE FROM vec_items WHERE tipo = 'memoria' AND id = 2`).run()
  ins.run(5, v(5))
  const c = vectoresDe(db, 'memoria')
  assert.deepEqual([...c.keys()].sort(), [1, 3, 4, 5], 'con un borrado de por medio, se relee entera')
})

test('el registro de turnos: en qué se fue cada uno (espera, modelo, herramientas, lo más lento) y el resumen por día y para /version', async () => {
  const db = abrir(':memory:')
  const { registroTurnos, velocidadVista, velocidadEntre, desglose } = await import('../src/registro-turnos.ts')
  const ahora = Date.UTC(2026, 11, 10, 18)
  const ins = db.prepare('INSERT INTO chat_tiempos (conversacion_id, tipo, total_ms, etapas, vueltas, en, tokens, pasos) VALUES (7, ?, ?, ?, ?, ?, ?, ?)')
  // Uno rápido de los de antes (sin pasos), uno con una herramienta lenta, y uno que esperó el archivo.
  ins.run('breve', 3000, JSON.stringify({ historial: 20, primera: 3000 }), 1, ahora - 3 * 3_600_000, 9000, null)
  ins.run('completo', 50_000, JSON.stringify({ historial: 30, archivo: 2000, arch_busqueda: 1500, primera: 6000 }), 2, ahora - 2 * 3_600_000, 90_000,
    JSON.stringify({ pasos: [{ que: 'modelo', ms: 6000 }, { que: 'leer_de_drive', ms: 40_000 }, { que: 'modelo', ms: 4000 }], llamadas: [{ modelo: 'm1', ms: 4000, tokens: 45_000 }, { modelo: 'm1', ms: 3500, tokens: 45_000 }] }))
  ins.run('completo', 12_000, JSON.stringify({ historial: 40, archivo: 7000, arch_busqueda: 6000, primera: 10_000 }), 1, ahora - 3_600_000, 50_000,
    JSON.stringify({ pasos: [{ que: 'modelo', ms: 10_000 }], llamadas: [{ modelo: 'm1', ms: 2500, tokens: 50_000 }] }))
  const d = desglose({ total_ms: 50_000, etapas: JSON.stringify({ primera: 6000 }), pasos: JSON.stringify({ pasos: [{ que: 'modelo', ms: 6000 }, { que: 'leer_de_drive', ms: 40_000 }], llamadas: [{ modelo: 'm1', ms: 4000, tokens: 1 }] }) })
  assert.equal(d.antes_ms, 2000, 'hasta la primera respuesta, menos lo que tardó esa llamada')
  assert.equal(d.herramientas_ms, 40_000)
  assert.deepEqual(d.lento, { que: 'leer_de_drive', ms: 40_000 })
  assert.equal(d.enModelo, 0.08)

  const r = registroTurnos(db, 14, ahora)
  const lento = r.ultimos.find((t) => t.ms === 50_000)!
  assert.equal(lento.modelo_ms, 7500)
  assert.equal(lento.lento!.que, 'leer_de_drive')
  const viejo = r.ultimos.find((t) => t.ms === 3000)!
  assert.equal(viejo.modelo_ms, null, 'los turnos de antes no inventan desglose')
  assert.equal(r.velocidad.lentos, 1)
  assert.equal(r.velocidad.antesMediana, 7500)
  assert.equal(r.velocidad.herramientas[0].herramienta, 'leer_de_drive')
  assert.ok(r.velocidad.preparar.arch_busqueda > 0)
  assert.equal(r.porDia.at(-1)!.lentos, 1)

  const v = velocidadVista(db, ahora)!
  assert.equal(v.horas24.turnos, 3)
  assert.equal(v.horas24.msMax, 50_000)
  assert.equal(v.dias7.herramientas[0].veces, 1)
  assert.ok(!JSON.stringify(v).includes('m1'), 'solo números y nombres de herramientas')
  assert.equal(velocidadEntre(db, ahora - 90 * 60_000, ahora).antesMediana, 7500)
})

test('armar la run no traba el chat: pasado el tope sigue de fondo y avisa en el chat cuando está', async () => {
  const db = abrir(':memory:')
  const { sinTrabarElChat, TOPE_EN_CHAT } = await import('../src/chat/herramientas.ts')
  const { crearConversacion, mensajes } = await import('../src/chat/index.ts')
  const c = crearConversacion(db)
  const antes = TOPE_EN_CHAT.ms
  TOPE_EN_CHAT.ms = 30
  try {
    // Rápida: vuelve tal cual.
    assert.deepEqual(await sinTrabarElChat(db, c.id, Promise.resolve({ run: 1 }), 'run', () => 'x'), { run: 1 })
    // Lenta: el turno sigue y el aviso llega solo al chat.
    let soltar!: (v: { run: number }) => void
    const lenta = new Promise<{ run: number }>((ok) => { soltar = ok })
    const r = await sinTrabarElChat(db, c.id, lenta, 'run', (x) => `Lista la run ${x.run}`)
    assert.equal((r as any).armando, true)
    assert.match((r as any).aviso, /sigue armándose de fondo/)
    soltar({ run: 7 })
    await new Promise((ok) => setTimeout(ok, 20))
    assert.ok(mensajes(db, c.id).some((m) => m.rol === 'asistente' && m.texto === 'Lista la run 7'))
    // Si falla de fondo, también se dice.
    let fallar!: (e: Error) => void
    const mala = new Promise<{ run: number }>((_, mal) => { fallar = mal })
    await sinTrabarElChat(db, c.id, mala, 'run', () => 'x')
    fallar(new Error('el modelo no contestó'))
    await new Promise((ok) => setTimeout(ok, 20))
    assert.ok(mensajes(db, c.id).some((m) => m.texto === 'No pude terminar la run: el modelo no contestó'))
  } finally { TOPE_EN_CHAT.ms = antes }
})

test('el registro separa las llamadas del chat de las de una herramienta y cuenta las que se quedaron sin respuesta', async () => {
  const { desglose } = await import('../src/registro-turnos.ts')
  const d = desglose({ total_ms: 400_000, etapas: JSON.stringify({ primera: 8000 }), pasos: JSON.stringify({
    pasos: [{ que: 'modelo', ms: 8000 }, { que: 'preparar_run', ms: 370_000 }, { que: 'modelo', ms: 4000 }],
    llamadas: [{ modelo: 'a', agente: 'mastropiero', ms: 6000, tokens: 1, status: 200 }, { modelo: 'b', agente: 'run', ms: 180_000, tokens: null, status: 504 }, { modelo: 'c', agente: 'run', ms: 180_000, tokens: null, status: 504 }, { modelo: 'a', agente: 'mastropiero', ms: 3500, tokens: 1, status: 200 }],
  }) })
  assert.equal(d.modelo_ms, 9500, 'las de armar la run cuentan dentro de la herramienta, no dos veces')
  assert.equal(d.agotadas, 2)
  assert.deepEqual(d.lento, { que: 'preparar_run', ms: 370_000 })
})
