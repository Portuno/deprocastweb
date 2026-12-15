import { test } from 'node:test'
import assert from 'node:assert/strict'
import { abrir } from '../src/db.ts'
import { crearConversacion } from '../src/chat/index.ts'
import { _probarCorrecciones, pareceCorreccion, registrarCorreccion } from '../src/chat/correcciones.ts'
import { memoriaParaPrompt, memoriaVigente, recordar } from '../src/memoria.ts'
import { guardarYo } from '../src/yo.ts'
import { HERRAMIENTAS } from '../src/chat/herramientas.ts'

const herr = (n: string) => HERRAMIENTAS.find((h) => h.nombre === n)!
const QUEJA = 'Actualizá tu memoria y no repitas estos errores: 1. NO soy account manager técnico. 2. El Fotógrapher NO se reprogramó. 3. No tengo pasaporte español'

function conRecuerdos() {
  const db = abrir(':memory:')
  recordar(db, { texto: 'Trabaja como account manager técnico en una consultora.', creadaPor: 'escriba' })
  recordar(db, { texto: 'El estreno de El Fotógrapher se reprogramó para febrero.', creadaPor: 'escriba' })
  recordar(db, { texto: 'Tiene pasaporte español y piensa usarlo para viajar.', creadaPor: 'escriba' })
  recordar(db, { texto: 'Prefiere que le hablen sin vueltas.', tipo: 'preferencia', creadaPor: 'escriba' })
  return db
}

test('Fragua #430: su queja se lee como corrección, queda para siempre y lo errado deja de llegarle al modelo', async () => {
  assert.ok(pareceCorreccion(QUEJA))
  assert.ok(pareceCorreccion('NO soy account manager técnico'))
  assert.ok(!pareceCorreccion('Mañana voy al cine con Sonia'))
  const db = conRecuerdos()
  const c = crearConversacion(db)
  // El que lee la corrección la marca «de esta charla» (duradera: false): igual queda, porque pidió que actualice la memoria.
  _probarCorrecciones(async () => ({ correcciones: [
    { texto: 'No es account manager técnico.', duradera: false, errado: 'Es account manager técnico' },
    { texto: 'El estreno de El Fotógrapher no se reprogramó.', duradera: false, errado: 'El estreno de El Fotógrapher se reprogramó' },
    { texto: 'No tiene pasaporte español.', duradera: false, errado: 'Tiene pasaporte español' },
  ] }))
  const anotado = await registrarCorreccion(db, c.id, QUEJA)
  assert.equal(anotado.length, 3)
  const prompt = memoriaParaPrompt(db, 60, '¿qué sabés de mi trabajo y del estreno?')
  for (const t of ['No es account manager técnico.', 'no se reprogramó', 'No tiene pasaporte español.']) assert.ok(prompt.includes(t), `la corrección «${t}» llega`)
  for (const t of ['Trabaja como account manager', 'se reprogramó para febrero', 'Tiene pasaporte español y']) assert.ok(!prompt.includes(t), `lo errado «${t}» ya no llega`)
  assert.ok(prompt.includes('Prefiere que le hablen sin vueltas.'), 'lo demás sigue')
  // Lo corregido no se borra: queda como corregido.
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM memoria WHERE estado = 'corregida'").get()!.n, 3)
})

test('Fragua #430: corregir_memoria sin id guarda la corrección, retira lo errado (no lo que ya lo niega) y avisa si está en su perfil', async () => {
  const db = conRecuerdos()
  recordar(db, { texto: 'No tiene pasaporte español todavía, lo está tramitando.', creadaPor: 'escriba' })
  guardarYo(db, { nombre: 'Operador', perfil: { trabajo: 'Account manager técnico en una consultora', vive: 'Valencia' } })
  const r = (await herr('corregir_memoria').ejecutar({ texto: 'No es account manager técnico: trabaja en producción audiovisual.', errado: 'Es account manager técnico' }, { db } as any)) as any
  assert.deepEqual(r.retirados.map((x: any) => x.texto), ['Trabaja como account manager técnico en una consultora.'])
  assert.deepEqual(r.tambien_en_su_perfil, ['trabajo'])
  const p = (await herr('corregir_memoria').ejecutar({ texto: 'No tiene pasaporte español.', errado: 'Tiene pasaporte español' }, { db } as any)) as any
  assert.equal(p.retirados.length, 1, 'retira el que lo afirma, no el que lo niega')
  const vigentes = memoriaVigente(db).map((x) => x.texto)
  assert.ok(vigentes.includes('No tiene pasaporte español todavía, lo está tramitando.'))
  assert.ok(vigentes.includes('No es account manager técnico: trabaja en producción audiovisual.'))
  // La siguiente consulta devuelve la versión corregida, arriba de todo.
  assert.match(memoriaParaPrompt(db, 60).split('\n')[0], /\[correccion\]/)
})

test('Fragua #431: un audio reenviado no es su voz: viaja marcado, queda como de un tercero (con nombre si se sabe) y no como nota suya', async () => {
  const { aTelegram } = await import('../src/whatsapp.ts')
  const { reenvioDe, guardarAudioAjeno } = await import('../src/telegram.ts')
  const { nuevaPersona } = await import('../src/personas.ts')
  const propio = aTelegram({ type: 'audio', audio: { id: 'a1' } }).message
  const reenviado = aTelegram({ type: 'audio', audio: { id: 'a2' }, context: { forwarded: true } }).message
  assert.deepEqual(reenvioDe(propio), { reenviado: false, nombre: null })
  assert.deepEqual(reenvioDe(reenviado), { reenviado: true, nombre: null })
  assert.deepEqual(reenvioDe({ forward_origin: { type: 'user', sender_user: { first_name: 'Sonia', last_name: 'Marcos' } } }), { reenviado: true, nombre: 'Sonia Marcos' })
  assert.deepEqual(reenvioDe({ forward_sender_name: 'Elías' }), { reenviado: true, nombre: 'Elías' })

  const db = abrir(':memory:')
  const sonia = nuevaPersona(db, { nombre: 'Sonia Marcos Pérez' })
  const a = await guardarAudioAjeno(db, 'Hola, te cuento que el viernes no llego al ensayo.', { segundos: 12, id: 'u1', nombre: 'Sonia Marcos' })
  assert.equal(a.personaId, sonia.id)
  assert.equal(a.hablante, 'Sonia Marcos Pérez')
  const p = db.prepare('SELECT fuente, nivel, titulo, meta FROM corpus WHERE id = ?').get(a.pieza) as any
  assert.deepEqual([p.fuente, p.nivel], ['voz-reenviada', 'primaria'], 'no entra como «Mía»')
  assert.match(p.titulo, /^Audio de Sonia Marcos Pérez/)
  assert.equal(JSON.parse(p.meta).persona_id, sonia.id)
  const otra = await guardarAudioAjeno(db, 'Hola, te cuento que el viernes no llego al ensayo.', { segundos: 12, id: 'u2', nombre: null })
  assert.equal(otra.repetida?.id, a.pieza, 'el mismo audio reenviado dos veces no se duplica')
  assert.equal(memoriaVigente(db).length, 0, 'de un audio ajeno no se aprende nada sobre él')
})
