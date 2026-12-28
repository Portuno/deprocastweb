import { test } from 'node:test'
import assert from 'node:assert/strict'
import { abrir } from '../src/db.ts'
import { _probarLector, guardarLink, normalizarUrl } from '../src/lector/index.ts'
import { ES_POST_INSTAGRAM, postDeEmbed } from '../src/lector/instagram.ts'
import { _probarLectura } from '../src/lectura-imagen.ts'

const cdn = (n: number | string) => `https://scontent-x.cdninstagram.com/v/${n}_n.jpg?a=1&b=2`
/** El embed como llega: un JSON adentro de otro, adentro de un script. */
const embed = (media: unknown) => `<html><script>requireLazy([],{"contextJSON":${JSON.stringify(JSON.stringify({ context: { type: 'GraphSidecar' }, gql_data: { shortcode_media: media } }))}})</script></html>`
const carrusel = (n: number, video = -1) => embed({
  shortcode: 'x', display_url: cdn(0), owner: { username: 'manuel' }, edge_media_to_caption: { edges: [{ node: { text: 'Cinco ideas para «leer» mejor\n\nGuardalo.' } }] },
  edge_sidecar_to_children: { edges: Array.from({ length: n }, (_, i) => ({ node: { display_url: cdn(i), is_video: i === video } })) },
})
const html = (t: string) => new Response(t, { headers: { 'content-type': 'text/html' } })
const PREVIA = '<html><head><meta property="og:title" content="manuel en Instagram"><meta property="og:description" content="Cinco ideas"></head></html>'

test('#481 un carrusel de Instagram entra entero: el texto del post y lo que dice cada lámina, en orden', async () => {
  const db = abrir(':memory:')
  let bajadas = 0
  _probarLector(async (u) => (u.includes('/embed/') ? html(carrusel(7, 5)) : u.includes('cdninstagram') ? (bajadas++, new Response(Buffer.from(u), { headers: { 'content-type': 'image/jpeg' } })) : html(PREVIA)))
  let vistas = 0
  let juntas = 0, maximo = 0
  _probarLectura((async (_db: any, img: string) => {
    vistas++
    maximo = Math.max(maximo, ++juntas)
    const n = /\/v\/(\d+)_n/.exec(Buffer.from(img.split(',')[1], 'base64').toString())![1]
    await new Promise((ok) => setTimeout(ok, 20 - Number(n) * 2)) // las últimas contestan antes: el orden no depende de eso
    juntas--
    if (n === '3') throw new Error('el modelo no contestó')
    return { modelo: 'm', tokens: 1, texto: JSON.stringify({ clase: 'texto', titulo: 't', descripcion: '', texto: `Idea ${n}: el texto entero de esta lámina, palabra por palabra.`, grupos: [], ilegible: [], completa: true }) }
  }) as any)
  const g = await guardarLink(db, 'https://www.instagram.com/p/Carru5el_1/?img_index=3&igsh=abc', { nota: 'para el taller' })
  const p = db.prepare('SELECT * FROM corpus WHERE id = ?').get(g.piezaId) as any
  assert.match(p.titulo, /^@manuel: Cinco ideas para «leer» mejor/)
  assert.match(p.contenido, /> Nota: para el taller[\s\S]*Guardalo\.[\s\S]*Carrusel de 7 láminas/)
  const orden = [...p.contenido.matchAll(/### Lámina (\d) de 7/g)].map((m: any) => m[1]).join('')
  assert.equal(orden, '1234567')
  for (const n of [0, 1, 2, 4, 6]) assert.match(p.contenido, new RegExp(`Lámina ${n + 1} de 7[\\s\\S]{0,40}Idea ${n}: el texto entero`))
  assert.match(p.contenido, /Lámina 4 de 7\n_\(no la pude leer: el modelo no contestó\)_/)
  assert.match(p.contenido, /Lámina 6 de 7\n_\(es un video/)
  assert.match(p.contenido, /No pude leer 1 de las 7 láminas/)
  assert.ok(maximo <= 3, `de a tres (${maximo})`)
  assert.equal(bajadas, 6)
  // Mandarlo de nuevo completa la que faltó, en la misma pieza y sin perder la nota; una vez entero, no se relee.
  _probarLectura((async () => { vistas++; return { modelo: 'm', tokens: 1, texto: JSON.stringify({ clase: 'foto', titulo: 't', descripcion: 'ahora sí, entera', texto: '', grupos: [], ilegible: [], completa: true }) } }) as any)
  const otra = await guardarLink(db, 'https://instagram.com/p/Carru5el_1/')
  assert.equal(otra.piezaId, g.piezaId)
  const c = (db.prepare('SELECT contenido FROM corpus WHERE id = ?').get(g.piezaId) as any).contenido
  assert.match(c, /> Nota: para el taller/)
  assert.doesNotMatch(c, /No pude leer/)
  const van = vistas
  assert.equal((await guardarLink(db, 'https://instagram.com/p/Carru5el_1/')).lectura, null)
  assert.equal(vistas, van)
})

test('#481 si Instagram no muestra el embed, queda la vista previa; cuando vuelve a mostrarlo, la pieza se completa', async () => {
  const db = abrir(':memory:')
  _probarLectura((async () => ({ modelo: 'm', tokens: 1, texto: JSON.stringify({ clase: 'texto', titulo: 't', descripcion: '', texto: 'Lo que dice la imagen, entero y sin cortar en ningún lado.', grupos: [], ilegible: [], completa: true }) })) as any)
  _probarLector(async (u) => html(u.includes('/embed/') ? '<html>sin nada</html>' : PREVIA))
  const url = 'https://www.instagram.com/p/Prev1a_xx/'
  const g = await guardarLink(db, url)
  assert.equal(g.lectura!.fuente, 'red')
  assert.match((db.prepare('SELECT contenido FROM corpus WHERE id = ?').get(g.piezaId) as any).contenido, /Cinco ideas/)
  assert.equal((await guardarLink(db, url)).lectura, null, 'sigue sin mostrarlo: no se toca')
  _probarLector(async (u) => (u.includes('/embed/') ? html(carrusel(2)) : new Response(Buffer.from('x'), { headers: { 'content-type': 'image/jpeg' } })))
  const h = await guardarLink(db, url)
  assert.equal(h.piezaId, g.piezaId)
  assert.match((db.prepare('SELECT contenido FROM corpus WHERE id = ?').get(g.piezaId) as any).contenido, /Lámina 2 de 2[\s\S]*Lo que dice la imagen/)
})

test('#481 una foto sola sale de lo que muestra el embed, y una imagen de otro dominio no se baja', () => {
  const p = postDeEmbed(`<img class="EmbeddedMediaImage" alt="x" src="${cdn(9).replace('&', '&amp;')}"/><div class="Caption"><a class="CaptionUsername" href="#">manuel</a><br/><br/>Hola &#064;todos<br/>chau<div class="CaptionComments">Ver comentarios</div></div>`, 'x')!
  assert.deepEqual(p, { codigo: 'x', autor: 'manuel', texto: 'Hola @todos\nchau', laminas: [{ url: cdn(9), video: false }] })
  assert.equal(postDeEmbed(embed({ display_url: 'http://169.254.169.254/x', owner: null }), 'x'), null)
  assert.equal(postDeEmbed('<html></html>', 'x'), null)
  assert.ok(ES_POST_INSTAGRAM.test('https://www.instagram.com/manuel/p/Abc_1-2/'))
  assert.ok(!ES_POST_INSTAGRAM.test('https://www.instagram.com/manuel/'))
  assert.equal(normalizarUrl('https://www.instagram.com/p/Abc/?img_index=4'), 'https://instagram.com/p/Abc')
})
