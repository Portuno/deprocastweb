/**
 * El registro de la taxonomía leído como texto (Fragua #404). La regla de Fragua #321: cada enumeración de tipos que
 * aparece en src/ entra en src/taxonomia.ts (importada desde su módulo) o en NO_SON_TAXONOMIA con su motivo. Esto lo
 * revisa sin cargar ningún módulo (solo lee archivos), así la forja lo corre sobre su copia antes del typecheck y los
 * tests, y si falta una entrada se lo dice al herrero con el nombre exacto, en vez de fallar al final con un assert.
 */
import fs from 'node:fs'
import path from 'node:path'

/** Lo que cuenta como enumeración de tipos: una constante exportada con uno de estos prefijos que es lista u objeto. */
export const PATRON_ENUMERACION = /^export const ((?:TIPOS|ESTADOS|NIVELES|CLASES|ROLES|ELEMENTOS|VINCULOS|ETAPAS|CATEGORIAS|CAPAS|FINALES|HORIZONTES|CALIDADES|FUENTES|MODOS|PLATAFORMAS|METRICAS|CANALES|DESTINOS|ESCALAS)\w*)\b[^=]*= *[[{]/gm

/** Un motivo de NO_SON_TAXONOMIA tiene que decir algo (no vacío, no «x»). */
const MOTIVO_MINIMO = 8

/** Lo que registra taxonomia.ts: las importadas (src/modulo.ts:CONSTANTE) y las que declara que no son taxonomía, con su motivo. */
export function leerRegistro(textoTaxonomia: string): { registradas: Set<string>; noSon: Map<string, string> } {
  const registradas = new Set<string>()
  for (const m of textoTaxonomia.matchAll(/import \{([^}]+)\} from '\.\/([^']+)'/g)) {
    for (const n of m[1].split(',')) if (n.trim()) registradas.add(`src/${m[2]}:${n.trim().split(/\s+as\s+/)[0]}`)
  }
  const noSon = new Map<string, string>()
  const bloque = /export const NO_SON_TAXONOMIA[^{]*\{([\s\S]*?)\n\}/.exec(textoTaxonomia)?.[1] ?? ''
  for (const m of bloque.matchAll(/'(src\/[^']+)'\s*:\s*(?:'((?:[^'\\]|\\.)*)'|"((?:[^"\\]|\\.)*)"|`([^`]*)`)/g)) noSon.set(m[1], (m[2] ?? m[3] ?? m[4] ?? '').trim())
  return { registradas, noSon }
}

/** Las enumeraciones que declara un archivo (con su clave src/ruta.ts:NOMBRE). */
export function enumeracionesDe(rel: string, texto: string): string[] {
  return [...texto.matchAll(PATRON_ENUMERACION)].map((m) => `${rel}:${m[1]}`)
}

export type Suelta = { clave: string; que: 'sin_registro' | 'sin_motivo'; texto: string }

/**
 * Las enumeraciones que no cumplen la regla, en la carpeta `raiz` (la del repo o la copia de la forja). Con `archivos`
 * mira solo esos (los que tocó una forja); sin, todo src/.
 */
export function enumeracionesSueltas(raiz: string, archivos?: string[]): Suelta[] {
  const src = path.join(raiz, 'src')
  const tax = path.join(src, 'taxonomia.ts')
  if (!fs.existsSync(tax)) return []
  const { registradas, noSon } = leerRegistro(fs.readFileSync(tax, 'utf8'))
  const lista = (archivos ?? fs.readdirSync(src, { recursive: true }).map((f) => `src/${String(f).replace(/\\/g, '/')}`))
    .map((f) => f.replace(/\\/g, '/'))
    .filter((f) => f.startsWith('src/') && f.endsWith('.ts') && fs.existsSync(path.join(raiz, f)))
  const sueltas: Suelta[] = []
  for (const rel of lista) {
    for (const clave of enumeracionesDe(rel, fs.readFileSync(path.join(raiz, rel), 'utf8'))) {
      if (registradas.has(clave)) continue
      const motivo = noSon.get(clave)
      if (motivo == null) sueltas.push({ clave, que: 'sin_registro', texto: `${clave} es una enumeración nueva y no está en el registro: importala en src/taxonomia.ts y describila en taxonomia() (familia, valores, tabla, herramientas), o sumala a NO_SON_TAXONOMIA con el motivo («'${clave}': 'por qué no clasifica material'»).` })
      else if (motivo.length < MOTIVO_MINIMO) sueltas.push({ clave, que: 'sin_motivo', texto: `${clave} está en NO_SON_TAXONOMIA sin un motivo que diga algo («${motivo}»): escribí por qué no clasifica material.` })
    }
  }
  return sueltas
}

/** Para la forja: el problema en una línea por enumeración, o null si está todo registrado. */
export function problemaDeTaxonomia(raiz: string, archivos: string[]): string | null {
  const s = enumeracionesSueltas(raiz, archivos)
  return s.length ? `Registro de la taxonomía (Fragua #321, lo que exige el test «ninguna enumeración de tipos queda afuera del registro»):\n${s.map((x) => `- ${x.texto}`).join('\n')}` : null
}
