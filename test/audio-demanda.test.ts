import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { abrir } from '../src/db.ts'
import { pedirAudio } from '../src/audio-demanda.ts'
import { crearCuaderno, notas, sumarFuentes } from '../src/cuadernos.ts'
import { _probarModelo } from '../src/modelo.ts'
import { _probarTaller, crearSegun } from '../src/taller.ts'
import { conCanal } from '../src/telegram.ts'

process.env.MASTRO_TALLER = fs.mkdtempSync(path.join(os.tmpdir(), 'audio-demanda-'))
process.env.MASTRO_SIN_FFMPEG = '1'

const mp3 = Buffer.concat(Array.from({ length: 20 }, () => { const c = Buffer.alloc(417); c.set([0xff, 0xfb, 0x90, 0x00]); return c }))
/** El guion falso: anota lo que se le pidió (sistema y pedido). */
function guion() {
  const pedidos: { s: string; u: string }[] = []
  _probarModelo(async (_l, o) => {
    const s = String(o.mensajes[0].content), u = String(o.mensajes.at(-1)!.content)
    pedidos.push({ s, u })
    const n = Number(/(\d+) capítulos?\.$/.exec(u)?.[1] ?? 1)
    const texto = s.includes('Armás el plan de un episodio') ? { titulo: 'El episodio', capitulos: Array.from({ length: n }, (_, i) => ({ titulo: `Parte ${i + 1}`, puntos: ['a'] })) }
      : { turnos: Array.from({ length: 6 }, (_, i) => ({ quien: i % 2 ? 'B' : 'A', texto: Array.from({ length: 90 }, () => 'idea').join(' ') })) }
    return { texto: JSON.stringify(texto), llamadas: [], razonamiento: null, modelo: 'falso', tokens: 1 }
  })
  _probarTaller({ voz: async () => mp3 })
  return pedidos
}
function clase(db: any, nivel = 3) {
  const d = Number(db.prepare(`INSERT INTO aprendizajes (tema, estado, tutor_nivel, creado_en) VALUES ('Electrónica básica', 'activo', ?, 1)`).run(nivel).lastInsertRowid)
  const paquete = { tema: 'La ley de Ohm', explicacion: 'La tensión empuja, la resistencia frena.', ejemplos: ['una manguera pisada'], preguntas: [{ pregunta: '¿Qué pasa si sube la resistencia?', clave: 'baja la corriente' }], ideas: [], tarjetas: [], visual: null }
  const s = Number(db.prepare(`INSERT INTO tutor_sesiones (aprendizaje_id, nivel, tipo, tema, paquete, estado, creada_en) VALUES (?, ?, 'clase', 'La ley de Ohm', ?, 'en_curso', 1)`).run(d, nivel, JSON.stringify(paquete)).lastInsertRowid)
  return { d, s }
}

test('#484 una clase en audio: al nivel que pide, con el largo respetado, y le llega a su canal', async () => {
  const db = abrir(':memory:')
  const { d, s } = clase(db)
  const pedidos = guion()
  const p = pedirAudio(db, { sesion: s, nivel: '1', minutos: '10' })
  assert.deepEqual(p.args, { tipo: 'charla', de: 'clase', dominio: d, sesion: s, nivel: 1, minutos: 10 })
  const mandados: { titulo: string; texto?: string }[] = []
  const a = await conCanal({ nombre: 'Prueba', decir: async () => {}, audio: async (_d: Buffer, titulo: string, texto?: string) => { mandados.push({ titulo, texto }); return true } } as any, () => crearSegun(db, p.args))
  assert.equal(a.estado, 'listo', String(a.progreso))
  assert.equal(a.meta.formato, 'clase')
  assert.equal(a.meta.nivel, 1)
  // La regla del nivel pedido (no el de la clase escrita) va en el plan y en cada capítulo, y el material es la clase.
  assert.ok(pedidos.every((x) => /ES UNA CLASE/.test(x.s) && /nivel 1 \(Niño de 10\)/.test(x.s) && /cero jerga/.test(x.s)))
  assert.match(pedidos[0].u, /Temas: La ley de Ohm \(Electrónica básica\)[\s\S]*La tensión empuja[\s\S]*manguera pisada[\s\S]*¿Qué pasa si sube la resistencia\?[\s\S]*Dura 10 minutos: 3 capítulos/)
  assert.ok(!pedidos.some((x) => /Lo que sabés de él/.test(x.u)))
  // Sin WhatsApp, le llega por Telegram; queda dicho en la obra y no figura como error.
  assert.equal(mandados.length, 1)
  assert.match(mandados[0].texto!, /Lista la clase «El episodio»/)
  assert.equal(a.meta.entrega.telegram, true)
  assert.ok(!(a.meta.entrega.errores ?? []).some((e: string) => /WhatsApp/.test(e)))
})

test('#484 el debate de un cuaderno: dos posiciones, 30 minutos, sobre sus fuentes, y queda en el cuaderno', async () => {
  const db = abrir(':memory:')
  const c = crearCuaderno(db, 'Ciudades sin autos')
  assert.throws(() => pedirAudio(db, { cuaderno: c.id }), /no tiene fuentes/)
  await sumarFuentes(db, c.id, { texto: { titulo: 'Un informe', contenido: 'Las peatonales suben las ventas, pero corren a los vecinos.' } })
  const pedidos = guion()
  const p = pedirAudio(db, { cuaderno: 'sin autos' })
  assert.equal(p.args.minutos, 30)
  assert.equal(p.titulo, 'Debate · Ciudades sin autos')
  const a = await crearSegun(db, p.args)
  assert.equal(a.estado, 'listo', String(a.progreso))
  assert.ok(pedidos.every((x) => /DEBATE INTENSO/.test(x.s)))
  assert.match(pedidos[0].u, /corren a los vecinos[\s\S]*Dura 30 minutos: 9 capítulos/)
  const [n] = notas(db, c.id)
  assert.equal(n.tipo, 'audio')
  assert.equal(n.artefactoId, a.id)
  assert.match(n.texto, /El episodio/)
})

test('#484 si no se pudo grabar, se entera (los demás trabajos del Taller, como siempre)', async () => {
  const { _probarCola, encolarTaller } = await import('../src/taller-cola.ts')
  const db = abrir(':memory:')
  const { s } = clase(db)
  _probarCola(async () => { throw new Error('se quedó sin voz') })
  const p = pedirAudio(db, { sesion: s })
  encolarTaller(db, { tipo: 'crear', args: p.args, titulo: p.titulo })
  encolarTaller(db, { tipo: 'crear', args: { tipo: 'imagen' }, titulo: 'un faro' })
  await new Promise((ok) => setTimeout(ok, 300))
  const dichos = db.prepare(`SELECT texto FROM mensajes WHERE rol = 'asistente'`).all() as { texto: string }[]
  assert.deepEqual(dichos.map((d) => d.texto), ['No pude grabar «Clase · La ley de Ohm»: se quedó sin voz'])
})

test('#484 por el chat, con nombres: el dominio que no está se dice en el momento; el podcast de siempre no cambia', async () => {
  const db = abrir(':memory:')
  const { d } = clase(db, 2)
  const p = pedirAudio(db, { dominio: 'electrónica' })
  assert.deepEqual([p.args.dominio, p.args.nivel, p.args.minutos], [d, null, 10])
  assert.throws(() => pedirAudio(db, { dominio: 'carpintería' }), /No encuentro «carpintería» en su Academia/)
  assert.throws(() => pedirAudio(db, { dominio: '%' }), /No encuentro/)
  const pedidos = guion()
  const a = await crearSegun(db, p.args)
  assert.equal(a.meta.nivel, 2, 'sin nivel pedido, el de la clase')
  pedidos.length = 0
  const comun = await crearSegun(db, { tipo: 'charla', pedido: 'mapas', minutos: 4, usarArchivo: false })
  assert.equal(comun.meta.formato, undefined)
  assert.ok(pedidos.every((x) => !/ESTE EPISODIO/.test(x.s)))
})
