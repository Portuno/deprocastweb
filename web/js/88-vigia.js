'use strict'
// La máquina → Estado: la salud de Deprocast en vivo (el vigía). Cada pieza con su estado, el gasto de hoy y del mes,
// los errores de las últimas 24 horas, y el aviso por WhatsApp cuando algo se rompe. Se refresca solo cada minuto.

let vigiaReloj = null
const VIGIA_ROTULO = { bien: 'bien', ojo: 'ojo', mal: 'mal' }

async function montarVigia() {
  $('#principal').innerHTML = `<div class="titulo"><h1>Estado</h1><p>Cómo está Deprocast ahora: cada pieza, el gasto y los errores. Si algo se rompe, te avisa por WhatsApp (una vez cada 12 horas por problema).</p></div>
    <div class="vg-control" id="vg-control"></div>
    <div id="vigia"><p class="tenue">Mirando…</p></div>`
  await Promise.all([pintarVigia(), pintarSilencio(), pintarGrabacion()])
  clearInterval(vigiaReloj)
  vigiaReloj = setInterval(() => { if (vista !== 'vigia') return clearInterval(vigiaReloj); if (!document.hidden) pintarVigia() }, 60_000)
}

// ─── que hable poco (Fragua #501) y los temas con los que dijo basta (Fragua #491) ───

const vgCaja = (id) => {
  const c = $('#vg-control')
  if (!c) return null
  if (!$('#' + id)) for (const x of ['vg-silencio', 'vg-grabacion']) if (!$('#' + x)) c.insertAdjacentHTML('beforeend', `<section class="vg-pieza" id="${x}"></section>`)
  return $('#' + id)
}
const vgCuando = (n) => new Date(n).toLocaleString('es-AR', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })

async function pintarSilencio(d) {
  try { d = d ?? await api('/silencio') } catch (e) { return error(e) }
  const c = vgCaja('vg-silencio')
  if (!c) return
  const abierto = c.querySelector('details')?.open
  c.innerHTML = `<div class="vg-cab"><b>Mastropiero</b><label class="fila g-1 chico"><input type="checkbox" id="vg-poco" ${d.hablaPoco ? 'checked' : ''}> Habla poco</label></div>
    <div class="vg-temas">${d.temas.map((t) => `<button class="chip" data-devolver="${t.id}" title="Volver a permitirlo">${esc(t.tema)} ✕</button>`).join('')}
      <form id="vg-callar"><input name="tema" maxlength="80" placeholder="No me hables más de…" aria-label="Un tema para callar"></form></div>
    <details ${abierto ? 'open' : ''}><summary class="chico">Lo que no te dijo · ${d.novedades.length}</summary>
      <ul class="vg-lista">${d.novedades.map((n) => `<li><small class="tenue">${vgCuando(n.en)} · ${esc(n.origen)}</small><div>${esc(n.texto.length > 400 ? n.texto.slice(0, 400) + '…' : n.texto)}</div></li>`).join('') || '<li class="tenue">Nada.</li>'}</ul></details>`
  const mandar = async (b) => { try { pintarSilencio(await api('/silencio', b)) } catch (e) { error(e) } }
  $('#vg-poco').onchange = (ev) => mandar({ hablaPoco: ev.target.checked })
  $('#vg-callar').onsubmit = (ev) => { ev.preventDefault(); const t = ev.target.tema.value.trim(); if (t) mandar({ callar: t }) }
  c.querySelectorAll('[data-devolver]').forEach((b) => (b.onclick = () => mandar({ devolver: Number(b.dataset.devolver) })))
}

// ─── lo que se graba (Fragua #495) ───

async function pintarGrabacion() {
  let d
  try { d = await api('/grabaciones') } catch (e) { return error(e) }
  const c = vgCaja('vg-grabacion')
  if (!c) return
  const abierto = c.querySelector('details')?.open
  const hora = (n) => new Date(n).toLocaleTimeString('es-AR', { hour: '2-digit', minute: '2-digit' })
  c.innerHTML = `<div class="vg-cab"><b>Grabación</b><span class="vg-chip ${d.pausada ? 'vg-ojo' : 'vg-bien'}">${d.pausada ? (d.hasta ? `en pausa hasta ${hora(d.hasta)}` : 'en pausa') : 'activa'}</span></div>
    <div class="fila g-1">${d.pausada ? '<button class="btn" data-pausa="no">Reanudar</button>' : '<button class="btn" data-pausa="">Pausar</button><button class="btn" data-pausa="60">1 hora</button>'}</div>
    <details ${abierto ? 'open' : ''}><summary class="chico">Lo guardado en 7 días · ${d.grabaciones.length}</summary>
      <ul class="vg-lista">${d.grabaciones.map((g) => `<li data-g="${esc(g.clave)}"><div class="vg-cab"><small class="tenue">${vgCuando(g.desde)}–${hora(g.hasta)} · ${esc(g.guarda.join(', '))}</small>
        <span class="fila g-1">${g.rollos.map((r, i) => `<button class="btn chico" data-rollo="${r}">Audio${g.rollos.length > 1 ? ` ${i + 1}` : ''}</button>`).join('')}<button class="btn chico" data-ver>Ver</button><button class="btn chico" data-borrar>Borrar</button></span></div>
        <div>${esc(g.titulo)}${g.comienzo ? `: «${esc(g.comienzo)}»` : ''}</div><div class="vg-dichos" hidden></div></li>`).join('') || '<li class="tenue">Nada.</li>'}</ul></details>`
  c.querySelectorAll('[data-pausa]').forEach((b) => (b.onclick = async () => { try { await api('/grabaciones/pausa', { pausar: b.dataset.pausa !== 'no', minutos: Number(b.dataset.pausa) || null }); pintarGrabacion() } catch (e) { error(e) } }))
  const borrar = async (g, cuerpo, que) => {
    if (!(await confirmar(que, { detalle: 'Se borra de Deprocast (texto, pieza, PDF y chat) y el audio va a la papelera de tu Drive. No se deshace.', si: 'Borrar', peligro: true }))) return
    try {
      const r = await api('/grabaciones/borrar', { clave: g, ...cuerpo })
      toast(`Borré ${esc(r.borrado.join(', ') || 'nada')}${r.fallo.length ? `<small>No pude: ${esc(r.fallo.join(', '))}</small>` : ''}`, r.fallo.length ? '' : 'suave')
      pintarGrabacion()
    } catch (e) { error(e) }
  }
  c.querySelectorAll('[data-g]').forEach((li) => {
    const g = li.dataset.g
    li.querySelectorAll('[data-rollo]').forEach((b) => (b.onclick = () => verRollo(Number(b.dataset.rollo))))
    li.querySelector('[data-borrar]').onclick = () => borrar(g, {}, '¿Borrar esta grabación?')
    li.querySelector('[data-ver]').onclick = async () => {
      const caja = li.querySelector('.vg-dichos')
      if (!caja.hidden) return (caja.hidden = true)
      try {
        const { dichos } = await api(`/grabaciones/ver?clave=${encodeURIComponent(g)}`)
        caja.innerHTML = dichos.map((x) => `<div class="vg-dicho"><small class="tenue">${new Date(x.en).toLocaleTimeString('es-AR')}${x.quien ? ' · ' + esc(x.quien) : ''}</small><span>${esc(x.texto)}</span><button class="btn chico" data-en="${x.en}" aria-label="Borrar esto" title="Borrar esto">✕</button></div>`).join('') || '<p class="tenue">Sin texto.</p>'
        caja.hidden = false
        caja.querySelectorAll('[data-en]').forEach((b) => (b.onclick = () => borrar(g, { desde: Number(b.dataset.en), hasta: Number(b.dataset.en) }, '¿Borrar solo esto?')))
      } catch (e) { error(e) }
    }
  })
}

async function pintarVigia() {
  let d
  try { d = await api('/vigia') } catch (e) { return error(e) }
  if (vista !== 'vigia' || !$('#vigia')) return
  const credito = (n) => Number(n).toLocaleString('es-AR', { maximumFractionDigits: 2 })
  const tokens = (n) => (n >= 1e6 ? `${(n / 1e6).toLocaleString('es-AR', { maximumFractionDigits: 1 })} M` : `${Math.round(n / 1000).toLocaleString('es-AR')} mil`)
  // La caché, sobre las llamadas que la anotan (antes del 18/11 el chat en streaming no la guardaba).
  const pc = (x) => (x.medida ? `${Math.round((x.cache / x.medida) * 100)} %` : 'sin medir')
  $('#vigia').innerHTML = `
    <div class="vg-resumen vg-${d.estado}"><b>${d.estado === 'bien' ? 'Todo anda' : d.estado === 'ojo' ? 'Anda, con cosas para mirar' : 'Hay algo roto'}</b>
      <span class="tenue chico">Mirado ${new Date(d.en).toLocaleTimeString('es-AR', { hour: '2-digit', minute: '2-digit' })} · se actualiza solo</span>
      <label class="fila g-1 chico"><input type="checkbox" id="vg-avisos" ${d.avisos ? 'checked' : ''}> Avisarme por WhatsApp</label></div>
    <div class="vg-piezas">${d.piezas.map((p) => `<div class="vg-pieza"><div class="vg-cab"><b>${esc(p.nombre)}</b><span class="vg-chip vg-${p.estado}">${VIGIA_ROTULO[p.estado]}</span></div>
      <p class="tenue chico">${esc(p.detalle)}</p>${p.problemas.length ? `<ul class="vg-problemas">${p.problemas.map((x) => `<li>${esc(x.texto)}</li>`).join('')}</ul>` : ''}</div>`).join('')}</div>
    <h3 class="tl-h">Gasto</h3>
    <div class="vg-tabla"><table><thead><tr><th></th><th class="n">Llamadas</th><th class="n">Tokens</th><th class="n">Caché</th><th class="n">Créditos</th></tr></thead><tbody>
      <tr><td>Hoy</td><td class="n">${d.gasto.hoy.llamadas.toLocaleString('es-AR')}</td><td class="n">${tokens(d.gasto.hoy.entrada + d.gasto.hoy.salida)}</td><td class="n">${pc(d.gasto.hoy)}</td><td class="n">${credito(d.gasto.hoy.creditos)}</td></tr>
      <tr><td>Hoy, el chat</td><td class="n">${d.gasto.chatHoy.llamadas.toLocaleString('es-AR')}</td><td class="n">${tokens(d.gasto.chatHoy.entrada + d.gasto.chatHoy.salida)}</td><td class="n">${pc(d.gasto.chatHoy)}</td><td class="n">${credito(d.gasto.chatHoy.creditos)}</td></tr>
      <tr><td>Este mes</td><td class="n">${d.gasto.mes.llamadas.toLocaleString('es-AR')}</td><td class="n">${tokens(d.gasto.mes.entrada + d.gasto.mes.salida)}</td><td class="n">${pc(d.gasto.mes)}</td><td class="n">${credito(d.gasto.mes.creditos)}</td></tr>
    </tbody></table></div>
    <h3 class="tl-h">Errores de las últimas 24 horas</h3>
    ${d.errores.length ? `<div class="vg-tabla"><table><thead><tr><th class="n">Veces</th><th>Qué</th><th>Dónde</th><th>Último</th></tr></thead><tbody>${d.errores.map((e) => `<tr class="${e.propio ? '' : 'tenue'}"><td class="n">${e.veces}</td><td>${esc(e.texto)}</td><td class="chico">${esc(e.donde)}</td><td class="chico">${esc(haceCuanto(e.ultima))}</td></tr>`).join('')}</tbody></table></div><p class="tenue chico">En gris, los que se recuperaron solos o vienen de servicios de afuera.</p>` : '<p class="tenue">Ninguno.</p>'}`
  $('#vg-avisos').onchange = async (ev) => { try { await api('/vigia/avisos', { prender: ev.target.checked }); toast(ev.target.checked ? 'Te aviso por WhatsApp si algo se rompe' : 'Sin avisos por WhatsApp', 'suave') } catch (e) { error(e) } }
}
