/**
 * Los edificios de Deprocast: lugares con función propia que conviven con el resto (los órganos del organismo, las
 * ciudades de la civilización). Cada uno tiene su entrada (una página propia o una sección), su estado en una palabra
 * y, si quiere, su manera de hablar con los demás. Hoy: la Academia (el saber, con página propia) y La Fragua (donde
 * el sistema se mejora a sí mismo). Los que se construyen en otro lado figuran «en obra» hasta que se traigan.
 */
import type { Db } from '../db.ts'

export type Edificio = { id: string; nombre: string; lema: string; ico: string; entrada: string | null; estado: string; detalle: string }

export async function listarEdificios(db: Db): Promise<Edificio[]> {
  const { estadoEdificio } = await import('./academia.ts')
  const a = estadoEdificio(db)
  const fragua = (db.prepare(`SELECT COUNT(*) AS n FROM fragua WHERE estado IN ('haciendo', 'lista')`).get() as { n: number }).n
  return [
    { id: 'academia', nombre: 'Academia', lema: 'El saber: 12 casas, 72 dominios, 6 niveles', ico: 'graduation-cap', entrada: '/academia/', ...a },
    { id: 'fragua', nombre: 'La Fragua', lema: 'Donde Deprocast se mejora a sí mismo', ico: 'hammer', entrada: '#fragua', estado: fragua ? 'trabajando' : 'abierta', detalle: fragua ? `${fragua} en el yunque` : 'Sin mejoras en curso' },
    { id: 'panteon', nombre: 'El Panteón', lema: 'Tus apps y APIs, y cómo las usás', ico: 'hexagon', entrada: null, estado: 'en obra', detalle: 'Se construye aparte' },
  ]
}
