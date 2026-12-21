import { test } from 'node:test'
import assert from 'node:assert/strict'
import { abrir } from '../src/db.ts'
import { asegurarFuente, insertar, leerPieza } from '../src/corpus.ts'
import { _probarModelo } from '../src/modelo.ts'
import { editarLogos, forjarLogos, preguntarALogos } from '../src/logos.ts'
import { accesos, descifrar, protegerTexto } from '../src/boveda.ts'

const NOMINA = 'Nómina de D. Ramiro Ficticio Prueba. Trabajadora: Elena Inventada Ejemplo. Salario base 1.850,00 € y plus de 120 euros. Ramiro Ficticio Prueba firma el finiquito.'

test('Fragua #383: lo que entra a las fuentes del Logos Laboral se guarda sin nombres ni montos en claro', () => {
  const db = abrir(':memory:')
  asegurarFuente(db, { id: 'convenio', nombre: 'Convenio', nivel: 'primaria' })
  asegurarFuente(db, { id: 'otra', nombre: 'Otra', nivel: 'primaria' })
  forjarLogos(db, { rubro: 'laboral', fuentes: ['convenio'] })

  const id = insertar(db, { fuente: 'convenio', titulo: 'Nómina de Elena Inventada Ejemplo', contenido: NOMINA })!
  const p = leerPieza(db, id)!
  for (const dato of ['Ramiro Ficticio Prueba', 'Elena Inventada Ejemplo', '1.850,00', '120 euros']) {
    assert.ok(!p.contenido!.includes(dato), `«${dato}» quedó en claro`)
    assert.ok(!JSON.stringify(db.prepare('SELECT * FROM boveda').all()).includes(dato), 'la bóveda lo guarda cifrado')
  }
  assert.ok(!p.titulo.includes('Elena'))
  // El mismo nombre, la misma marca (en el título y dos veces en el texto); el resto del texto sigue buscable.
  const marcas = [...p.contenido!.matchAll(/⟦persona \d+⟧/g)].map((m) => m[0])
  assert.equal(new Set(marcas).size, 2)
  assert.equal(marcas.length, 3)
  assert.match(p.contenido!, /Salario base ⟦salario \d+⟧ y plus de ⟦salario \d+⟧/)
  assert.ok(p.titulo.includes(marcas[1]))
  assert.equal((db.prepare(`SELECT COUNT(*) AS n FROM corpus_fts WHERE corpus_fts MATCH 'finiquito'`).get() as { n: number }).n, 1)
  assert.equal((db.prepare(`SELECT COUNT(*) AS n FROM corpus_fts WHERE corpus_fts MATCH 'Ramiro'`).get() as { n: number }).n, 0)

  // Al leer vuelve el original, y queda anotado quién lo abrió.
  assert.equal(descifrar(db, p.contenido!, 'pantalla', `pieza #${id}`), NOMINA)
  assert.deepEqual(accesos(db).map((a) => [a.quien, a.para, a.datos]), [['pantalla', `pieza #${id}`, 5]])
  descifrar(db, p.contenido!, 'pantalla', `pieza #${id}`)
  assert.equal(accesos(db).length, 1, 'el mismo descifrado seguido se anota una vez')

  // Lo de otra fuente no se toca.
  const libre = leerPieza(db, insertar(db, { fuente: 'otra', titulo: 'Nota', contenido: NOMINA })!)!
  assert.equal(libre.contenido, NOMINA)
  // Su propio nombre (el jugador) no se cifra.
  db.prepare(`INSERT INTO entidades (tipo, nombre, meta, creada_en) VALUES ('persona', 'Elena Inventada Ejemplo', '{"operador":true}', 0)`).run()
  assert.ok(protegerTexto(db, 'otro-agente', 'Firma: Dña. Elena Inventada Ejemplo').texto.endsWith('Elena Inventada Ejemplo'))
})

test('Fragua #383: lo ya cargado se cifra al sumar la fuente al Logos, y al modelo le llegan solo las marcas', async () => {
  const db = abrir(':memory:')
  asegurarFuente(db, { id: 'nominas', nombre: 'Nóminas', nivel: 'primaria' })
  const id = insertar(db, { fuente: 'nominas', titulo: 'Nómina de marzo', contenido: NOMINA })!
  db.prepare(`INSERT INTO vectores (pieza_id, modelo, dims, vec, en) VALUES (?, 'm', 1, x'00', 0)`).run(id)
  assert.equal(leerPieza(db, id)!.contenido, NOMINA)

  forjarLogos(db, { rubro: 'laboral' })
  editarLogos(db, 'laboral', { fuentes: ['nominas'] })
  const p = leerPieza(db, id)!
  assert.ok(!p.contenido!.includes('Ramiro'))
  assert.equal(p.meta?.protegida && (p.meta.protegida as { datos: number }).datos, 5)
  assert.equal(db.prepare('SELECT 1 FROM vectores WHERE pieza_id = ?').get(id), undefined, 'el vector del texto en claro se borra')
  // Se rehace sola sin cifrar dos veces.
  editarLogos(db, 'laboral', { sabe: 'Nóminas' })
  assert.equal(leerPieza(db, id)!.contenido, p.contenido)

  const vistos: string[] = []
  _probarModelo(async (_l, o) => {
    vistos.push(o.mensajes.map((m) => String((m as { content: unknown }).content)).join('\n'))
    const marca = /⟦persona \d+⟧/.exec(vistos[0].slice(vistos[0].indexOf('Pasajes de tus fuentes')))![0]
    return { texto: JSON.stringify({ respuesta: `El finiquito lo firma ${marca} [#${id}].`, fuera_de_rubro: false }), llamadas: [], razonamiento: null, modelo: 'm', tokens: 1 }
  })
  const r = await preguntarALogos(db, 'laboral', 'Quién firma el finiquito')
  assert.ok(!vistos[0].includes('Ramiro') && !vistos[0].includes('1.850'), 'al modelo no le llegan nombres ni montos')
  assert.match(r.respuesta, /⟦persona \d+⟧/)
  assert.equal(descifrar(db, r.respuesta, 'pantalla'), `El finiquito lo firma Ramiro Ficticio Prueba [#${id}].`)

})
