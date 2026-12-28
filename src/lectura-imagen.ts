/**
 * Leer una imagen de verdad (Fragua #270 y #272). Antes, a una foto o captura le tocaba una descripción de 2 a 5
 * oraciones («captura con una lista de argumentos agrupados…»): sin las filas, sin qué ítem estaba en qué nivel, sin los
 * rótulos. Ahora:
 * - todo el texto visible, palabra por palabra, en orden de lectura;
 * - la estructura, si la tiene (tabla, tier list, columnas, niveles): cada grupo con su rótulo y sus elementos en orden;
 * - lo que no se lee con confianza, dicho parte por parte (nunca inventado ni omitido en silencio);
 * - entera hasta el final (Fragua #506): si el modelo avisa que no llegó, se le pide que siga desde donde quedó (hasta
 *   SEGUIR veces); si devolvió el JSON roto, lee otro modelo. Nada se corta en silencio: lo que pasa un tope termina en
 *   «[…sigue]», en una palabra entera;
 * - si la primera pasada trae poco texto en algo que debería tenerlo, una segunda con otro modelo, y queda la más completa;
 * - todo queda como pieza del corpus (nivel «propia», etiqueta «captura», con la imagen como fuente): buscable para
 *   siempre, en vez de perderse con el turno. Si no se pudo guardar, el que llama lo avisa en el momento.
 */
import crypto from 'node:crypto'
import { fechaLocal, type Db } from './db.ts'
import { asegurarFuente, insertar } from './corpus.ts'
import { leerJson } from './modelo.ts'
import { cortar } from './texto.ts'
import { M, nanVision } from './nan.ts'

export type Grupo = { nombre: string; items: string[] }
export type LecturaImagen = { clase: string; titulo: string; descripcion: string; texto: string; grupos: Grupo[]; ilegible: string[]; modelo: string | null }

const SISTEMA = `Leés una imagen que el operador le manda a su asistente (una captura de pantalla, una foto de un cartel, una página, una pizarra, una tabla, una tier list, un gráfico…). Tu trabajo es que no se pierda nada de lo que dice. JSON.
- "texto": TODO el texto visible, palabra por palabra, en su orden de lectura (de arriba abajo y de izquierda a derecha; en columnas, columna por columna), sin resumir, sin traducir y sin corregir. Si no hay texto, "".
- "grupos": si la imagen tiene estructura (filas y columnas, niveles de una tier list, categorías, secciones), cada grupo con su rótulo tal cual se ve (la letra del tier, el encabezado de la columna, el título de la sección) y sus elementos en el orden en que aparecen. Si un elemento es una imagen sin texto, describilo en dos o tres palabras entre corchetes. Una barra de pestañas, un menú o una lista de archivos también es un grupo: TODOS sus elementos, hasta el último. Si no tiene estructura, [].
- Si la propia pantalla muestra un rótulo cortado (una pestaña angosta: «Whats», «(1) G»), copiá lo que se ve seguido de «…» y decilo en "ilegible": no lo completes.
- "ilegible": cada parte que no podés leer con confianza, concreta («el rótulo de la tercera fila», «la nota al pie, borrosa», «el segundo ítem del tier C, tapado por la marca de agua»). Nunca inventes ni adivines: si dudás, va acá.
- "clase": texto | tabla | lista | ranking | grafico | documento | foto | otro.
- "titulo": corto, de qué es (máx. 8 palabras).
- "descripcion": una o dos oraciones de qué es la imagen (las listas van en "grupos", no acá).
- "completa": true si "texto" y "grupos" llegan hasta el final de la imagen; false si queda texto sin copiar.
Forma: {"clase": string, "titulo": string, "descripcion": string, "texto": string, "grupos": [{"nombre": string, "items": [string]}], "ilegible": [string], "completa": boolean}`

/** Las clases que deberían tener texto: si la primera pasada trae casi nada, se pide una segunda. */
const CON_TEXTO = /texto|tabla|lista|ranking|documento|grafico/
const MINIMO_TEXTO = 40

/** Cuántas veces se le pide que siga, si avisa que no llegó al final. */
const SEGUIR = 3
let vision = (db: Db, imagen: string, modelos?: string[], pedido = 'Leé esta imagen entera.') => nanVision({ db, clase: 'mastropiero', agenteId: 'lectura-imagen' }, { sistema: SISTEMA, texto: pedido, imagen, maxTokens: 6000, modelos })
export function _probarLectura(f: typeof vision) { vision = f }

/** ¿Quiso devolver el JSON y le salió roto o a medias? (Se guardaba así, como si fuera el texto de la imagen.) */
const rota = (crudo: string) => /^\s*(```(json)?\s*)?\{/.test(crudo) && !leerJson(crudo)
const incompleta = (crudo: string) => leerJson<any>(crudo)?.completa === false

function normalizar(crudo: string, modelo: string | null): LecturaImagen {
  const j = leerJson<any>(crudo)
  if (!j || typeof j !== 'object') return { clase: 'otro', titulo: 'Imagen', descripcion: '', texto: cortar(crudo, 60_000), grupos: [], ilegible: [], modelo }
  const lista = (x: unknown) => (Array.isArray(x) ? x : [])
  return {
    clase: String(j.clase ?? 'otro').slice(0, 20),
    titulo: String(j.titulo ?? 'Imagen').trim().slice(0, 80) || 'Imagen',
    descripcion: cortar(String(j.descripcion ?? ''), 4000),
    texto: cortar(String(j.texto ?? ''), 60_000),
    grupos: lista(j.grupos).map((g: any) => ({ nombre: cortar(String(g?.nombre ?? ''), 200), items: tope(lista(g?.items).map((i) => String(i).trim()).filter(Boolean), 1000) })).filter((g) => g.nombre || g.items.length).slice(0, 200),
    ilegible: lista(j.ilegible).map((x) => String(x).trim()).filter(Boolean).slice(0, 30),
    modelo,
  }
}
/** Hasta n elementos; si había más, el último dice cuántos faltan. */
const tope = (xs: string[], n: number) => (xs.length > n ? [...xs.slice(0, n), `[…y ${xs.length - n} más]`] : xs)

/** Suma lo que siguió leyendo: el texto a continuación (sin repetir el empalme) y cada grupo con el suyo. */
function sumar(a: LecturaImagen, b: LecturaImagen): LecturaImagen {
  // El modelo suele arrancar repitiendo el final que se le mostró: se busca el solape más largo.
  let solape = Math.min(a.texto.length, b.texto.length, 400)
  while (solape > 0 && !a.texto.endsWith(b.texto.slice(0, solape))) solape--
  const resto = b.texto.slice(solape)
  const grupos = a.grupos.map((g) => ({ ...g, items: [...g.items] }))
  for (const g of b.grupos) {
    const ya = grupos.find((x) => x.nombre === g.nombre)
    if (!ya) { grupos.push(g); continue }
    // El mismo grupo, seguido: si repite el comienzo, solo lo nuevo.
    let k = Math.min(ya.items.length, g.items.length)
    while (k > 0 && ya.items.slice(-k).join('\n') !== g.items.slice(0, k).join('\n')) k--
    ya.items.push(...g.items.slice(k))
  }
  return { ...a, texto: [a.texto, resto].filter(Boolean).join(solape ? '' : '\n'), grupos, ilegible: [...new Set([...a.ilegible, ...b.ilegible])] }
}
const tamano = (l: LecturaImagen) => l.texto.length + l.grupos.reduce((s, g) => s + g.nombre.length + g.items.join(' ').length, 0)

/** Lee la imagen (y, si trajo poco texto en algo que debería tenerlo, una segunda pasada con otro modelo). */
export async function leerImagen(db: Db, img: { datos: Buffer; mime: string }): Promise<LecturaImagen> {
  const dataUrl = `data:${img.mime};base64,${img.datos.toString('base64')}`
  const r1 = await vision(db, dataUrl)
  let l1 = normalizar(r1.texto, r1.modelo)
  const cortada = rota(r1.texto)
  let sigue = incompleta(r1.texto)
  for (let i = 0; sigue && i < SEGUIR; i++) {
    const g = l1.grupos.at(-1)
    const hasta = [l1.texto ? `El texto quedó en: «${l1.texto.slice(-300)}».` : '', g ? `El último grupo, «${g.nombre}», quedó en: «${g.items.slice(-3).join(' · ')}».` : ''].filter(Boolean).join(' ')
    const r = await vision(db, dataUrl, undefined, `Ya leíste una parte de esta imagen. ${hasta} Seguí desde ahí hasta el final, con la misma forma, sin repetir lo que ya está.`).catch(() => null)
    if (!r || rota(r.texto)) break
    const antes = tamano(l1)
    l1 = sumar(l1, normalizar(r.texto, r.modelo))
    sigue = incompleta(r.texto) && tamano(l1) > antes
  }
  if (sigue) l1.ilegible.push('el final de la imagen: la lectura no llegó')
  if (!cortada && !(CON_TEXTO.test(l1.clase) && tamano(l1) < MINIMO_TEXTO)) return l1
  const otro = r1.modelo === M.qwen ? M.deepseek : M.qwen
  const r2 = await vision(db, dataUrl, [otro]).catch(() => null)
  if (!r2) return l1
  const l2 = normalizar(r2.texto, r2.modelo)
  if (cortada) return rota(r2.texto) ? { ...l1, ilegible: ['la lectura llegó cortada: mandá la imagen de nuevo'] } : l2
  return tamano(l2) > tamano(l1) ? l2 : l1
}

/** La lectura en Markdown: lo que se guarda en el corpus y lo que ve el chat. */
export function lecturaComoTexto(l: LecturaImagen): string {
  return [
    l.descripcion,
    l.grupos.length ? `## Estructura\n${l.grupos.map((g) => `- **${g.nombre || '(sin rótulo)'}**: ${g.items.join(' · ') || '(vacío)'}`).join('\n')}` : '',
    l.texto ? `## Texto\n${l.texto}` : '',
    l.ilegible.length ? `## No se lee con confianza\n${l.ilegible.map((x) => `- ${x}`).join('\n')}` : '',
  ].filter(Boolean).join('\n\n')
}

/**
 * Guarda la lectura como pieza suya (la imagen como fuente). La misma imagen dos veces no se duplica. Devuelve el id de
 * la pieza (o el de la que ya estaba).
 */
export function guardarLectura(db: Db, l: LecturaImagen, img: { datos: Buffer; url?: string | null; canal: string; nota?: string | null }, ahora = Date.now()): number {
  asegurarFuente(db, { id: 'capturas', nombre: 'Capturas e imágenes', nivel: 'propia', descripcion: 'Lo que mandaste como imagen (capturas, fotos de carteles, páginas, tablas), leído entero.' })
  const huella = crypto.createHash('sha1').update(img.datos).digest('hex').slice(0, 16)
  const origenId = `imagen:${huella}`
  const contenido = [img.nota ? `> ${img.nota}` : '', lecturaComoTexto(l), img.url ? `Imagen: ${img.url}` : ''].filter(Boolean).join('\n\n')
  const id = insertar(db, {
    fuente: 'capturas', nivel: 'propia', tipo: 'materia', estado: 'disponible', titulo: `Imagen · ${fechaLocal(ahora)} · ${l.titulo}`, contenido,
    fecha: fechaLocal(ahora), etiquetas: ['captura', l.clase], origenId, datos: { url: img.url ?? null, canal: img.canal, modelo: l.modelo, ilegible: l.ilegible.length },
  }, ahora)
  return id ?? (db.prepare('SELECT id FROM corpus WHERE origen_id = ?').get(origenId) as { id: number }).id
}
