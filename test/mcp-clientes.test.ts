import { test } from 'node:test'
import assert from 'node:assert/strict'
import { abrir } from '../src/db.ts'
import { _probarRed } from '../src/explorar/red.ts'
import { _reiniciarSesionesMcp, esSoloLectura, gastoMcp, guardarServidor, listarServidores, mcpNombrado, probarServidor, quitarServidor, usarMcp, verServidores } from '../src/mcp-clientes.ts'
import { GRUPOS, gruposDelMensaje, HERRAMIENTAS } from '../src/chat/herramientas.ts'
import { BLOQUES } from '../src/autoanalisis.ts'

// Dos servidores de mentira: «uno» contesta en JSON y pide sesión; «dos» contesta por SSE. «caido» no responde.
const pedidos: { host: string; metodo: string; auth: string | null; sesion: string | null }[] = []
const HERRS = [
  { name: 'buscar_notas', description: 'Busca notas.', inputSchema: { type: 'object', properties: { q: { type: 'string' } } } },
  { name: 'crear_nota', description: 'Crea una nota.', inputSchema: { type: 'object' }, annotations: { readOnlyHint: false } },
]
_probarRed({
  resolver: async () => ['93.184.216.34'],
  transporte: async (url, init) => {
    const host = new URL(url).host
    const h = init.headers as Record<string, string>
    const m = JSON.parse(String(init.body))
    pedidos.push({ host, metodo: m.method, auth: h.authorization ?? null, sesion: h['mcp-session-id'] ?? null })
    if (host === 'caido.example') throw new Error('ECONNREFUSED')
    if (!('id' in m)) return new Response(null, { status: 202 })
    const resultado = m.method === 'initialize' ? { protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: host } }
      : m.method === 'tools/list' ? { tools: HERRS }
      : m.method === 'tools/call' ? { content: [{ type: 'text', text: `${host}: ${m.params.name} ${JSON.stringify(m.params.arguments)}` }] }
      : null
    const cuerpo = JSON.stringify({ jsonrpc: '2.0', id: m.id, result: resultado })
    if (host === 'dos.example') return new Response(`event: message\ndata: ${cuerpo}\n\n`, { headers: { 'content-type': 'text/event-stream' } })
    return new Response(cuerpo, { headers: { 'content-type': 'application/json', ...(m.method === 'initialize' ? { 'mcp-session-id': 'S1' } : {}) } })
  },
})

test('Fragua #357: el registro guarda, valida y no devuelve el token', () => {
  const db = abrir(':memory:')
  const id = guardarServidor(db, { nombre: 'Uno', url: 'https://uno.example/mcp', token: 'secreto', tope: 3 })
  const [s] = listarServidores(db)
  assert.equal(s.id, id)
  assert.equal(s.conToken, true)
  assert.equal(s.estado, 'sin_probar')
  assert.equal(s.alcance, 'lectura')
  assert.ok(!JSON.stringify(listarServidores(db)).includes('secreto'))
  assert.throws(() => guardarServidor(db, { nombre: 'uno', url: 'https://otro.example' }), /Ya hay un servidor/)
  assert.throws(() => guardarServidor(db, { nombre: 'Tres', url: 'ftp://x' }), /http o https/)
  // Un cambio sin token no lo borra.
  guardarServidor(db, { id, alcance: 'todo' })
  assert.equal(listarServidores(db)[0].conToken, true)
  assert.equal(listarServidores(db)[0].alcance, 'todo')
  assert.deepEqual(quitarServidor(db, id), { quitado: true })
})

test('Fragua #357: probar trae sus herramientas (JSON con sesión y SSE) y marca arriba o abajo', async () => {
  _reiniciarSesionesMcp()
  const db = abrir(':memory:')
  const uno = guardarServidor(db, { nombre: 'Uno', url: 'https://uno.example/mcp', token: 'tk' })
  const dos = guardarServidor(db, { nombre: 'Dos', url: 'https://dos.example/mcp' })
  const caido = guardarServidor(db, { nombre: 'Caído', url: 'https://caido.example/mcp' })
  pedidos.length = 0
  assert.deepEqual(await probarServidor(db, uno), { estado: 'arriba', herramientas: 2 })
  assert.equal(pedidos[0].auth, 'Bearer tk')
  assert.equal(pedidos.find((p) => p.metodo === 'tools/list')?.sesion, 'S1', 'la sesión viaja después de initialize')
  assert.equal((await probarServidor(db, dos)).estado, 'arriba')
  const r = await probarServidor(db, caido)
  assert.equal(r.estado, 'abajo')
  const l = listarServidores(db)
  assert.equal(l.find((x) => x.id === uno)!.usables, 1, 'en solo lectura, crear_nota no cuenta')
  assert.match(l.find((x) => x.id === caido)!.error ?? '', /No responde/)
})

test('Fragua #357: usar_mcp rutea al que está arriba, respeta alcance y tope por turno, y anota el gasto', async () => {
  _reiniciarSesionesMcp()
  const db = abrir(':memory:')
  const caido = guardarServidor(db, { nombre: 'Caído', url: 'https://caido.example/mcp' })
  guardarServidor(db, { nombre: 'Dos', url: 'https://dos.example/mcp', tope: 2 })
  // El caído tenía la herramienta (de una prueba vieja): nombrado, falla y pasa al que sirve.
  db.prepare(`UPDATE mcp_servidores SET estado = 'arriba', herramientas = ? WHERE id = ?`).run(JSON.stringify([{ nombre: 'buscar_notas', descripcion: '', esquema: {}, soloLectura: true }]), caido)
  const ctx = { conversacionId: 1 }
  const r1 = await usarMcp(db, { servidor: 'Caído', herramienta: 'buscar_notas', argumentos: { q: 'x' } }, ctx) as any
  assert.equal(r1.servidor, 'Dos')
  assert.match(r1.resultado, /dos\.example: buscar_notas \{"q":"x"\}/)
  assert.match(r1.antes[0], /Caído: No responde/)
  assert.equal(listarServidores(db).find((x) => x.nombre === 'Caído')!.estado, 'abajo')
  // Solo lectura: crear_nota no se llama.
  const r2 = await usarMcp(db, { herramienta: 'crear_nota' }, ctx) as any
  assert.match(r2.error, /escribe y este servidor está en solo lectura/)
  // Tope por turno (2): la tercera no corre; en otro turno, sí.
  await usarMcp(db, { herramienta: 'buscar_notas' }, ctx)
  const r3 = await usarMcp(db, { herramienta: 'buscar_notas' }, ctx) as any
  assert.match(r3.error, /tope de 2 llamadas/)
  assert.ok(((await usarMcp(db, { herramienta: 'buscar_notas' }, { conversacionId: 1 })) as any).resultado)
  // El gasto queda por servidor.
  const g = gastoMcp(db, 0, Date.now() + 1000)
  assert.equal(g[0].nombre, 'Dos')
  assert.equal(g[0].usos, 3)
  assert.ok(g[0].tokens > 0)
  assert.equal(g.find((x) => x.nombre === 'Caído')?.fallos, 1)
})

test('Fragua #357: lo que no pide él respeta el tope diario', async () => {
  const db = abrir(':memory:')
  guardarServidor(db, { nombre: 'Dos', url: 'https://dos.example/mcp' })
  db.prepare(`INSERT OR REPLACE INTO ajustes (clave, valor) VALUES ('tokens_dia_max', '10')`).run()
  db.prepare(`INSERT INTO llamadas (motor, modelo, clase, agente_id, tokens_in, tokens_out, status, en) VALUES ('nan', 'x', 'explorador', 'a1', 50, 50, 200, ?)`).run(Date.now())
  const r = await usarMcp(db, { herramienta: 'buscar_notas' }, { conversacionId: null }) as any
  assert.match(r.error, /Tope de tokens del día/)
})

test('Fragua #357: el grupo mcp en el chat, la lista para el modelo y el autoanálisis', async () => {
  _reiniciarSesionesMcp()
  const db = abrir(':memory:')
  assert.match((verServidores(db) as any).aviso, /No hay servidores MCP/)
  const id = guardarServidor(db, { nombre: 'Panel Uno', url: 'https://uno.example/mcp' })
  await probarServidor(db, id)
  const v = verServidores(db, 'panel uno') as any
  assert.equal(v.servidores[0].herramientas[0].nombre, 'buscar_notas')
  assert.ok(v.servidores[0].herramientas[0].parametros)
  assert.ok(mcpNombrado(db, '¿qué dice Panel Uno de esto?'))
  assert.ok(!mcpNombrado(db, 'hola'))
  assert.deepEqual(GRUPOS.mcp, ['ver_servidores_mcp', 'usar_mcp'])
  assert.ok(HERRAMIENTAS.some((h) => h.nombre === 'usar_mcp'))
  assert.ok(gruposDelMensaje('usá el mcp de notas').includes('mcp'))
  assert.ok(BLOQUES.find((b) => b.id === 'uso')!.listas!.some((l) => l.id === 'uso.mcp'))
  assert.ok(esSoloLectura('get_items') && esSoloLectura('x', { readOnlyHint: true }) && !esSoloLectura('borrar_todo'))
})
