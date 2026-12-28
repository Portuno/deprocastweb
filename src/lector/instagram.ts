/**
 * Un post de Instagram entero (Fragua #481). La página del post muestra a quien no tiene cuenta solo la primera imagen;
 * el embed público (lo que usa cualquier página que incrusta un post) trae el texto completo y todas las láminas del
 * carrusel, sin cuenta ni cookie. Si un día deja de traerlas, queda la vista previa de siempre.
 * Acá se saca qué hay; leer el texto de cada lámina (con la visión) es de leerLaminas.
 */
import type { Db } from '../db.ts'
import { decodificar } from './html.ts'
import { lecturaComoTexto, leerImagen } from '../lectura-imagen.ts'

export type Lamina = { url: string; video: boolean }
export type PostInstagram = { codigo: string; autor: string | null; texto: string; laminas: Lamina[] }
type Pedir = (url: string, init?: RequestInit) => Promise<Response>

export const ES_POST_INSTAGRAM = /^https?:\/\/(?:www\.|m\.)?instagram\.com\/(?:share\/)?(?:[\w.]+\/)?(?:p|reels?|tv)\/([\w-]+)/i
/** Con un navegador fingido el embed llega vacío (lo arma JavaScript); diciendo qué somos, llega completo. */
const VISTA = { headers: { 'user-agent': 'Mozilla/5.0 (compatible; Deprocast/1.0; vista previa de links)' } }

const deCdn = (u: unknown): u is string => { try { return typeof u === 'string' && /(^|\.)(cdninstagram\.com|fbcdn\.net)$/i.test(new URL(u).hostname) } catch { return false } }

/** Lo que trae el HTML del embed: el JSON de adentro (con el carrusel) o, si no vino, la imagen y el texto que muestra. */
export function postDeEmbed(html: string, codigo: string): PostInstagram | null {
  const crudo = /"contextJSON":"((?:[^"\\]|\\.)*)"/.exec(html)?.[1]
  let m: any = null
  if (crudo) try { m = JSON.parse(JSON.parse(`"${crudo}"`))?.gql_data?.shortcode_media ?? null } catch { /* cambió la forma: queda lo que se ve */ }
  if (m) {
    const nodos: any[] = m.edge_sidecar_to_children?.edges?.map((e: any) => e?.node).filter(Boolean) ?? []
    const laminas = (nodos.length ? nodos : [m]).filter((n) => deCdn(n.display_url)).map((n) => ({ url: n.display_url as string, video: !!n.is_video }))
    const texto = String(m.edge_media_to_caption?.edges?.[0]?.node?.text ?? '').trim()
    if (laminas.length || texto) return { codigo, autor: m.owner?.username ?? null, texto, laminas }
  }
  const img = /<img[^>]+class="EmbeddedMediaImage"[^>]*>/.exec(html)?.[0]
  const src = img ? decodificar(/\bsrc="([^"]+)"/.exec(img)?.[1] ?? '') : ''
  const pie = /class="Caption"[^>]*>([\s\S]*?)<div class="CaptionComments"/.exec(html)?.[1] ?? /class="Caption"[^>]*>([\s\S]*?)<\/div>/.exec(html)?.[1] ?? ''
  const autor = /class="CaptionUsername"[^>]*>([^<]+)</.exec(html)?.[1]?.trim() ?? null
  const texto = decodificar(pie.replace(/<a class="CaptionUsername"[\s\S]*?<\/a>/, '').replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]+>/g, '')).trim()
  return deCdn(src) || texto ? { codigo, autor, texto, laminas: deCdn(src) ? [{ url: src, video: false }] : [] } : null
}

/** El post de un link (también los «share», que redirigen), o null si Instagram no lo muestra. */
export async function leerPost(url: string, pedir: Pedir): Promise<PostInstagram | null> {
  let u = url
  if (/\/share\//i.test(u)) { const r = await pedir(u, VISTA).catch(() => null); if (!r?.url || /\/share\//i.test(r.url)) return null; u = r.url }
  const codigo = ES_POST_INSTAGRAM.exec(u)?.[1]
  if (!codigo) return null
  const r = await pedir(`https://www.instagram.com/p/${codigo}/embed/captioned/`, VISTA).catch(() => null)
  return r?.ok ? postDeEmbed(await r.text().catch(() => ''), codigo) : null
}

export function tituloDePost(p: PostInstagram): string {
  const linea = p.texto.split('\n').map((x) => x.trim()).find(Boolean) ?? ''
  return `${p.autor ? `@${p.autor}` : 'Instagram'}${linea ? `: ${linea.length > 90 ? `${linea.slice(0, 90).replace(/\s+\S*$/, '')}…` : linea}` : ''}`
}

const MAX_LAMINAS = 20
const MAX_BYTES = 12 * 1024 * 1024
/** Cuántas láminas se leen a la vez: el modelo tarda, y todas juntas chocan con su límite. */
const A_LA_VEZ = 3

/** El texto de cada lámina (de a tres), en su orden. La que no se pudo leer lo dice: nunca falta en silencio. */
export async function leerLaminas(db: Db, laminas: Lamina[], pedir: Pedir): Promise<{ markdown: string; leidas: number }> {
  const xs = laminas.slice(0, MAX_LAMINAS)
  const partes: string[] = new Array(xs.length).fill('')
  let leidas = 0
  let i = 0
  const una = async (l: Lamina): Promise<string> => {
    if (l.video) return '_(es un video: no lo miré)_'
    try {
      const r = await pedir(l.url)
      const mime = (r.headers.get('content-type') ?? 'image/jpeg').split(';')[0]
      if (!r.ok || !mime.startsWith('image/')) return `_(no pude bajar la imagen: ${r.status})_`
      const datos = Buffer.from(await r.arrayBuffer())
      if (datos.length > MAX_BYTES) return '_(la imagen es demasiado pesada)_'
      const t = lecturaComoTexto(await leerImagen(db, { datos, mime })).replace(/^## /gm, '#### ')
      leidas++
      return t || '_(sin texto)_'
    } catch (e) { return `_(no la pude leer: ${(e instanceof Error ? e.message : String(e)).slice(0, 160)})_` }
  }
  await Promise.all(Array.from({ length: A_LA_VEZ }, async () => { while (i < xs.length) { const k = i++; partes[k] = await una(xs[k]) } }))
  const markdown = partes.map((t, k) => (laminas.length > 1 ? `### Lámina ${k + 1} de ${laminas.length}\n${t}` : `### La imagen\n${t}`)).join('\n\n')
  return { markdown, leidas }
}
