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
    assert.match(de('artefactos').falta!, /No hay vía/)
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
