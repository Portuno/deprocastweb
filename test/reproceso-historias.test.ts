import { test } from 'node:test'
import assert from 'node:assert/strict'
import { abrir, ajuste, type Db } from '../src/db.ts'
import { insertar, asegurarFuente } from '../src/corpus.ts'
import { asegurarEntidad } from '../src/entidades.ts'
import { _probarEmbed } from '../src/semantica.ts'
import { _probarHistoria, historiaAlDia } from '../src/takeout/nube.ts'
import { _probarCronica } from '../src/linea.ts'
import { controlarReproceso, encolarReproceso, estadoReproceso } from '../src/reproceso.ts'

process.env.NAN_API_KEY = 'test'
process.env.MASTRO_REPROCESO_LOCAL = '1'
_probarEmbed(async (_db, textos) => ({ vectores: textos.map(() => [1, 0]), modelo: 'juguete' }))
_probarCronica(async () => ({}))

let n = 0
/** Una pieza ya destilada que nombra un proyecto. */
function mencion(db: Db, proyecto: string, hechoEn: number) {
  const id = insertar(db, { fuente: 'operador', titulo: `Nota ${++n}`, nivel: 'propia', origenId: `h:${n}`, contenido: `Nota número ${n}` })!
  db.prepare(`INSERT INTO takeout_destilado (pieza_id, lote, estado, salida, hecho_en) VALUES (?, 'reproceso', 'hecho', ?, ?)`)
    .run(id, JSON.stringify({ titulo: `Nota ${n}`, proyectos: [{ nombre: proyecto, estado_entonces: 'en marcha', ideas: [] }] }), hechoEn)
}
async function correr(db: Db) {
  const pedidas: string[] = []
  _probarHistoria(async (_db, _s, usuario) => { pedidas.push(/Proyecto: (\S+)/.exec(usuario)![1]); return { eras: [], hoy: 'Sigue. '.repeat(80), cambios: null, ideas_para_revisar: [], pregunta: '' } })
  controlarReproceso(db, 'empezar')
  while (estadoReproceso(db).trabajando) await new Promise((ok) => setTimeout(ok, 10))
  return pedidas
}
const armar = () => {
  const db = abrir(':memory:')
  for (const nombre of ['Faro', 'Huerta']) asegurarEntidad(db, { tipo: 'proyecto', nombre })
  return db
}

test('historias: la primera pasada las escribe; después solo el proyecto con algo nuevo, y no se alimentan solas', async () => {
  const db = armar()
  const antes = Date.now() - 60_000
  for (let i = 0; i < 15; i++) { mencion(db, 'Faro', antes); mencion(db, 'Huerta', antes) }
  assert.deepEqual((await correr(db)).sort(), ['Faro', 'Huerta'])
  assert.equal(encolarReproceso(db), 0, 'una historia no vuelve a entrar como material')
  assert.deepEqual(await correr(db), [], 'sin nada nuevo no se rehace ninguna')
  for (let i = 0; i < 25; i++) mencion(db, 'Faro', Date.now())
  assert.deepEqual(await correr(db), ['Faro'], 'solo la que cambió')
})

test('historias: una pasada cortada sigue por las que faltan', async () => {
  const db = armar()
  const antes = Date.now() - 60_000
  for (let i = 0; i < 15; i++) { mencion(db, 'Faro', antes); mencion(db, 'Huerta', antes) }
  await correr(db)
  // Como si el servidor se hubiera reiniciado con Faro hecho y Huerta sin hacer.
  db.prepare(`DELETE FROM ajustes WHERE clave = 'reproceso_historia_en'`).run()
  db.prepare(`DELETE FROM corpus WHERE titulo = 'Historia de Huerta'`).run()
  assert.deepEqual(await correr(db), ['Huerta'])
  assert.ok(Number(ajuste(db, 'reproceso_historia_en')) > 0)
})

test('historias: las escritas antes de este registro valen hasta el comienzo de su día', () => {
  const db = armar()
  asegurarFuente(db, { id: 'takeout-historia', nombre: 'Historia de proyectos', nivel: 'investigacion' })
  insertar(db, { fuente: 'takeout-historia', titulo: 'Historia de Faro', contenido: 'v1', fecha: '2026-12-20', origenId: 'historia:e:1' })
  const x = (dia: string) => ({ nombre: 'Faro', entidad: 1, ultima: new Date(`${dia}T12:00:00`).getTime() })
  assert.equal(historiaAlDia(db, x('2026-12-19')), true)
  assert.equal(historiaAlDia(db, x('2026-12-20')), false)
  assert.equal(historiaAlDia(db, { ...x('2026-12-19'), entidad: 2 }), false, 'sin historia todavía')
})
