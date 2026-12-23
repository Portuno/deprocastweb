import { test } from 'node:test'
import assert from 'node:assert/strict'
import { abrir } from '../src/db.ts'
import { _probarCompartido, linksDe, recibirCompartido } from '../src/compartido-movil.ts'
import { _probarLector, normalizarUrl } from '../src/lector/index.ts'

const pagina = (html: string) => new Response(html, { headers: { 'content-type': 'text/html' } })
const POSTEO = '<html><head><meta property="og:title" content="Historia en Instagram: &quot;El gato negro&quot;"><meta property="og:description" content="Un emperador escribe sobre su gato."></head></html>'

test('Compartir → Deprocast: un posteo de Instagram queda en el corpus con su tarea de ingesta, una sola vez, y va a la charla', async () => {
  const db = abrir(':memory:')
  const charla: string[] = []
  _probarCompartido(async (_db, t) => { charla.push(t) })
  _probarLector(async () => pagina(POSTEO))
  const [p] = await recibirCompartido(db, 'https://www.instagram.com/p/AbC123/?igsh=uno', 'Teléfono')
  assert.equal(p.nueva, true)
  const c = db.prepare('SELECT fuente, nivel, contenido, origen_id FROM corpus WHERE id = ?').get(p.id) as any
  assert.equal(c.fuente, 'web')
  assert.equal(c.nivel, 'primaria', 'no es de su voz')
  assert.match(c.contenido, /Un emperador escribe sobre su gato/)
  assert.equal((db.prepare('SELECT COUNT(*) AS n FROM tareas WHERE corpus_id = ?').get(p.id) as any).n, 1, 'se procesa')
  assert.match(charla[0], new RegExp(`#${p.id} `))
  // Instagram cambia «igsh» cada vez que se comparte: es el mismo posteo.
  const [otra] = await recibirCompartido(db, 'https://www.instagram.com/p/AbC123/?igsh=dos', 'Teléfono')
  assert.deepEqual([otra.id, otra.nueva], [p.id, false])
  assert.equal(normalizarUrl('https://www.instagram.com/p/AbC123/?igsh=dos'), 'https://instagram.com/p/AbC123')
})

test('Compartir → Deprocast: un texto sin links queda como pieza ajena, una sola vez; dos links, dos piezas', async () => {
  const db = abrir(':memory:')
  _probarCompartido(async () => {})
  const [a] = await recibirCompartido(db, 'Un párrafo que me pasaron', 'Teléfono')
  const [b] = await recibirCompartido(db, 'Un párrafo que me pasaron', 'Teléfono')
  assert.deepEqual([b.id, b.nueva], [a.id, false])
  assert.equal((db.prepare('SELECT nivel FROM corpus WHERE id = ?').get(a.id) as any).nivel, 'primaria')
  _probarLector(async (u) => pagina(`<html><head><title>${u}</title></head><body><article><p>Texto de ${u} con algunas palabras.</p></article></body></html>`))
  const dos = await recibirCompartido(db, 'Mirá: https://a.example/uno y https://b.example/dos.', 'Teléfono')
  assert.equal(dos.length, 2)
  assert.ok(dos.every((x) => x.nueva))
})

test('Compartir → Deprocast: si la página no abre, el link igual queda guardado', async () => {
  const db = abrir(':memory:')
  _probarCompartido(async () => {})
  _probarLector(async () => { throw new Error('sin red') })
  const [p] = await recibirCompartido(db, 'https://caida.example/x', 'Teléfono')
  assert.match((db.prepare('SELECT contenido FROM corpus WHERE id = ?').get(p.id) as any).contenido, /caida\.example/)
})

test('Compartir → Deprocast: los links salen sin la puntuación pegada ni repetidos', () => {
  assert.deepEqual(linksDe('(ver https://x.example/a). https://x.example/a, https://es.wikipedia.org/wiki/Gato_(animal)!'), ['https://x.example/a', 'https://es.wikipedia.org/wiki/Gato_(animal)'])
  assert.deepEqual(linksDe('nada'), [])
})
