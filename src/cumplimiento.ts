/**
 * Compliance primero (Fragua #454, del brief del 17/12/2026). Tres reglas que quedan como guardia en la liga y el scraper:
 * 1. Los agentes se identifican como agentes y usan APIs oficiales. Una cuenta de un agente publica sola solo si su
 *    perfil dice que es un agente («identificada») y va por un conector de API; y nada de cuentas en masa: una por agente
 *    y por red, y un tope de cuentas de agentes por red.
 * 2. Datos de personas: solo roles públicos de empresas (fundadores, directivos, administradores, cargos de registro).
 *    Ni fichas de empleados ni rastrear sus redes: un agente no busca personas por nombre ni lee perfiles personales, y
 *    a una ficha solo entran personas con un rol público (lo que él anota a mano en la pantalla es decisión suya).
 * 3. Donde hay programa de desarrolladores (Upland, por ejemplo, excluye a quien usa bots), se entra por ahí y no con
 *    automatización de la app: eso es la regla 1 aplicada a cada conector.
 * Lo que la guardia frena queda registrado (cumplimiento_bloqueos) para ver qué pidió cada agente.
 */
import type { Db } from './db.ts'

/** La regla que va en el prompt de cada agente de la liga. */
export const REGLA_AGENTES = 'Compliance: sos un agente y lo decís si te preguntan o si escribís a alguien; usás solo APIs oficiales, nunca cuentas falsas ni automatizar una app. De personas, solo roles públicos de empresas (fundadores, directivos): no armás fichas de empleados ni seguís sus redes.'

/** Cuántas cuentas de agentes puede haber por red (activas). */
export const TOPE_CUENTAS_AGENTES_POR_RED = 3

const PUBLICO = /(?<!\p{L})(co-?)?fundador(a|es|as)?|founder|ceo|cto|cfo|coo|cmo|presidente?a?|vicepresidente?a?|consejer[oa]s?|(miembro|vocal) del consejo|administrador(a|es)?( (único|unica|única|solidari[oa]|mancomunad[oa]))?|director(a|es)? (general|ejecutiv[oa]|financier[oa]|comercial|de [\p{L} ]+)|directiv[oa]s?|gerente general|managing director|socio(s)? (fundador|director|gerente|mayoritario)|propietari[oa]|due[ñn][oa]|apoderad[oa]|secretari[oa] del consejo|liquidador(a)?|chair(man|woman|person)?|board member|partner|titular(?!\p{L})/iu

/** ¿Es un rol público de empresa (de los que figuran en un registro o en la web de la empresa)? */
export function rolPublico(rol: string | null | undefined): boolean {
  return !!rol?.trim() && PUBLICO.test(rol)
}

/** Un agente de la liga trabajando (no Mastropiero contestándole a él): tiene misión o tope de lectura de su nivel. */
export const esAgente = (ctx: { mision?: unknown; lecturaMax?: number }) => !!ctx.mision || ctx.lecturaMax != null

/** El perfil de una persona en una red (no un post, una empresa, un artículo ni un empleo). */
export function esPerfilPersonal(url: string): boolean {
  let u: URL
  try { u = new URL(url) } catch { return false }
  const h = u.hostname.replace(/^www\.|^m\./, '')
  const partes = u.pathname.split('/').filter(Boolean)
  if (/(^|\.)linkedin\.com$/.test(h)) return partes[0] === 'in'
  if (h === 'instagram.com') return partes.length === 1 && !['p', 'reel', 'reels', 'explore', 'stories', 'tv'].includes(partes[0])
  if (h === 'facebook.com') return partes[0] === 'profile.php' || (partes.length === 1 && !['pages', 'groups', 'events', 'watch', 'marketplace', 'business'].includes(partes[0]))
  if (h === 'x.com' || h === 'twitter.com') return partes.length === 1 && !['search', 'explore', 'home', 'i', 'hashtag'].includes(partes[0])
  if (h === 'tiktok.com') return partes.length === 1 && partes[0].startsWith('@')
  return false
}

function anotarBloqueo(db: Db, quien: string, que: string, por: string, ahora = Date.now()) {
  try {
    db.exec('CREATE TABLE IF NOT EXISTS cumplimiento_bloqueos (id INTEGER PRIMARY KEY, quien TEXT, que TEXT, por TEXT, en INTEGER NOT NULL)')
    db.prepare('INSERT INTO cumplimiento_bloqueos (quien, que, por, en) VALUES (?, ?, ?, ?)').run(quien, que.slice(0, 300), por, ahora)
    db.prepare('DELETE FROM cumplimiento_bloqueos WHERE en < ?').run(ahora - 90 * 86_400_000)
  } catch { /* la guardia no rompe nada */ }
}
export function bloqueosRecientes(db: Db, limite = 30) {
  try { return db.prepare('SELECT quien, que, por, en FROM cumplimiento_bloqueos ORDER BY id DESC LIMIT ?').all(limite) as { quien: string; que: string; por: string; en: number }[] } catch { return [] }
}

/**
 * La guardia de las herramientas, antes de correr una (regla 2). Devuelve el motivo si no va, o null.
 * Solo frena a los agentes de la liga; a él (Mastropiero en su charla) no: lo que él pide sobre alguien es cosa suya.
 */
export function guardiaHerramienta(nombre: string, a: any, ctx: { db: Db; mision?: { agenteId?: string } | null; lecturaMax?: number }): string | null {
  if (!esAgente(ctx)) return null
  const quien = ctx.mision?.agenteId ?? 'agente'
  const motivo = (() => {
    if (nombre === 'buscar_en' && /^(linkedin|instagram|facebook|x)$/.test(String(a?.plataforma ?? '')) && /^\s*personas?\s*:/i.test(String(a?.consulta ?? '')) && !rolPublico(String(a.consulta))) {
      return 'Compliance (Fragua #454): un agente no busca personas en redes. Solo roles públicos de empresas: buscá «personas: fundador de …», «personas: CEO de …» o la empresa.'
    }
    const url = String(a?.url ?? '')
    if ((nombre === 'leer_pagina' || nombre === 'leer_link') && url && esPerfilPersonal(url)) {
      return 'Compliance (Fragua #454): un agente no lee perfiles personales en redes. Para una empresa, su página o la de la empresa en la red; para un directivo, lo que publica la empresa o un registro.'
    }
    if (nombre === 'explorar' && /^(x|instagram|facebook|linkedin)$/.test(String(a?.plataforma ?? ''))) {
      return 'Compliance (Fragua #454): un agente no rastrea cuentas de personas.'
    }
    return null
  })()
  if (motivo) anotarBloqueo(ctx.db, quien, `${nombre} ${JSON.stringify(a ?? {}).slice(0, 240)}`, motivo)
  return motivo
}

/** A una ficha solo entran personas con rol público (regla 2). «a mano»: lo anota él en la pantalla, y va. */
export function personaAdmitida(db: Db, p: { nombre: string; rol?: string | null; fuente?: string | null }): boolean {
  if (p.fuente === 'a mano') return true
  if (rolPublico(p.rol)) return true
  anotarBloqueo(db, p.fuente ?? 'ficha', `${p.nombre}${p.rol ? ` (${p.rol})` : ''}`, 'Compliance (Fragua #454): a una ficha solo entran roles públicos de empresas (fundadores, directivos, administradores).')
  return false
}

/**
 * La cuenta de un agente (regla 1): una por agente y por red, un tope por red, y publicar sola solo identificada como
 * agente y por un conector de API. Devuelve el motivo si no va, o null.
 */
export function guardiaCuentaAgente(db: Db, c: { id?: number | null; red: string; agenteId: string | null; modo: string; conector: string | null; identificada?: boolean; activa?: boolean }, conectoresApi: Record<string, unknown>): string | null {
  if (!c.agenteId) return null
  const otras = db.prepare('SELECT id, agente_id FROM cuentas WHERE red = ? AND agente_id IS NOT NULL AND activa = 1 AND id != ?').all(c.red, c.id ?? -1) as { id: number; agente_id: string }[]
  if (otras.some((o) => o.agente_id === c.agenteId)) return `Compliance (Fragua #454): ese agente ya tiene una cuenta en ${c.red}. Una por agente y por red: nada de cuentas en masa.`
  if (c.activa !== false && otras.length >= TOPE_CUENTAS_AGENTES_POR_RED) return `Compliance (Fragua #454): ya hay ${otras.length} cuentas de agentes en ${c.red} (el tope es ${TOPE_CUENTAS_AGENTES_POR_RED}). Nada de cuentas en masa.`
  if (c.modo === 'libre') {
    if (!c.identificada) return 'Compliance (Fragua #454): la cuenta de un agente publica sola solo si su perfil dice que es un agente (marcala «identificada» cuando lo diga).'
    if (!c.conector || !(c.conector in conectoresApi)) return 'Compliance (Fragua #454): la cuenta de un agente publica sola solo por la API oficial de la red (un conector con token), no a mano ni automatizando la app.'
  }
  return null
}
