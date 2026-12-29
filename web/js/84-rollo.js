'use strict'
// Un rollo: una tanda de sonido en bruto (hasta 80 minutos) con lo que se percibe en ella. Se abre desde el Archivo y desde
// Estado → Grabación. Tocar una hora lleva el audio ahí; tocar una voz le pone nombre.

const rollo = { d: null, espera: null }
const RO_ESTADO = { transcribir: 'Transcribiendo', oir: 'Escuchando', leer: 'Leyendo' }
const roReloj = (s) => { const x = Math.max(0, Math.floor(s)), h = Math.floor(x / 3600), m = Math.floor(x / 60) % 60; return `${h ? `${h}:${String(m).padStart(2, '0')}` : m}:${String(x % 60).padStart(2, '0')}` }
const roIr = (s) => `<button class="ro-hora" data-ro-ir="${s}">${roReloj(s)}</button>`
const roAnimo = (xs, n) => xs.slice(0, n).map((e) => `<span class="ro-emo" data-primaria="${esc(e.primaria)}" title="${esc(e.primaria)}">${esc(e.emocion)} ${e.pct}%</span>`).join('')

async function verRollo(id) {
  clearTimeout(rollo.espera)
  try { rollo.d = await api(`/rollos/${id}`) } catch (e) { return error(e) }
  pintarRollo()
}

function pintarRollo() {
  const d = rollo.d
  // Lo que venía sonando sigue por donde iba después de corregir una voz.
  const antes = $('#ro-audio'), va = antes?.dataset.src === d.audio ? { en: antes.currentTime, suena: !antes.paused } : null
  const alto = $('.ro-turnos')?.scrollTop ?? 0
  const voz = new Map(d.voces.map((v) => [v.id, v]))
  // Lo dicho y lo que se oyó, en una sola línea de tiempo.
  const linea = [...d.turnos.map((t) => ({ s: t.d, t })), ...d.sonidos.map((o) => ({ s: o.desde, o }))].sort((a, b) => a.s - b.s)
  const fila = ({ t, o }) => o
    ? `<div class="ro-turno ro-sonido" data-ro-en="${o.desde}">${roIr(o.desde)}<span></span><p>${esc(o.que)} · ${roReloj(Math.max(1, o.hasta - o.desde))}</p></div>`
    : `<div class="ro-turno" data-ro-en="${t.d}">${roIr(t.d)}<b>${esc(voz.get(t.v)?.rotulo ?? 'Alguien')}</b><p>${esc(t.t)} ${roAnimo(t.e, 3)}</p></div>`
  abrirModal(`<button class="btn btn-chico cerrar" data-cerrar>✕</button>
    <div class="ro">
      <small class="mis-etq">${esc(d.que)} · ${esc(new Date(d.desde).toLocaleString('es-AR', { dateStyle: 'medium', timeStyle: 'short' }))} · ${roReloj((d.hasta - d.desde) / 1000)}</small>
      <h2>${esc(d.conversaciones[0]?.titulo ?? d.que)}${d.conversaciones.length > 1 ? ` <span class="tenue">+${d.conversaciones.length - 1}</span>` : ''} ${d.estado !== 'listo' ? `<span class="tipo-chip">${RO_ESTADO[d.estado]}</span>` : d.falta ? `<span class="tipo-chip">Falta ${esc(d.falta)}</span>` : ''}</h2>
      ${d.audio ? `<audio id="ro-audio" controls preload="metadata" data-src="${esc(d.audio)}" src="${esc(d.audio)}"${d.canales ? ` title="${esc(d.canales)}"` : ''}></audio>` : ''}
      ${d.voces.length ? `<div class="ro-voces">${d.voces.map((v) => `<div class="ro-voz"><button class="ro-nombre" data-ro-voz="${esc(v.id)}" ${v.id === 'agente' || v.id === 'el' ? 'disabled' : ''} title="${esc(v.porque)}">${esc(v.rotulo)}</button><small class="tenue">${roReloj(v.segundos)}</small><span>${roAnimo(v.emociones, 4)}</span></div>`).join('')}</div>` : ''}
      ${d.conversaciones.length ? `<div class="ro-charlas">${d.conversaciones.map((c) => `<section>${roIr(c.desde)}<div><b>${esc(c.titulo)}</b>${c.resumen ? `<p>${esc(c.resumen)}</p>` : ''}${c.indice.length ? `<ol>${c.indice.map((x) => `<li>${roIr(x.s)} ${esc(x.titulo)}</li>`).join('')}</ol>` : ''}</div></section>`).join('')}</div>` : ''}
      <div class="ro-turnos">${linea.map(fila).join('') || (d.estado === 'listo' ? '<p class="tenue">No se oyó nada.</p>' : '')}</div>
      <div class="ar-acc">${d.audio ? `<a class="btn" href="${esc(d.audio)}" download="${esc(d.titulo)}.ogg">Bajar audio</a>` : ''}${d.documento ? `<a class="btn" href="${esc(d.documento)}" download="${esc(d.titulo)}.md">Bajar documento</a>` : ''}</div>
    </div>`, { alCerrar: () => clearTimeout(rollo.espera) })
  $('#modal').classList.add('modal-rollo')
  $('.ro-turnos').scrollTop = alto
  const a = $('#ro-audio')
  if (a && va?.en) { a.currentTime = va.en; if (va.suena) a.play().catch(() => {}) }
  $$('[data-ro-ir]').forEach((b) => (b.onclick = () => {
    const s = Number(b.dataset.roIr)
    if (a) { a.currentTime = s; a.play().catch(error) }
    // Desde el índice, la transcripción también va hasta ahí.
    if (!b.closest('.ro-turnos')) [...$$('[data-ro-en]')].find((x) => Number(x.dataset.roEn) >= s)?.scrollIntoView({ block: 'nearest' })
  }))
  if (a) a.ontimeupdate = () => {
    let ahora = null
    for (const x of $$('.ro-turno:not(.ro-sonido)')) { if (Number(x.dataset.roEn) <= a.currentTime + 0.1) ahora = x; else break }
    $$('.ro-turno.on').forEach((x) => x !== ahora && x.classList.remove('on'))
    ahora?.classList.add('on')
  }
  $$('[data-ro-voz]:not(:disabled)').forEach((b) => (b.onclick = () => nombrarRollo(b)))
  clearTimeout(rollo.espera)
  if (d.estado !== 'listo') rollo.espera = setTimeout(async () => {
    try { const n = await api(`/rollos/${d.id}`); if ($('.ro') && rollo.d.id === d.id && !$('.ro-poner')) { rollo.d = n; pintarRollo() } } catch { /* se borró */ }
  }, 15_000)
}

/** El nombre de una voz: queda para esta grabación y, desde ahí, se la reconoce en las próximas. */
function nombrarRollo(b) {
  const v = rollo.d.voces.find((x) => x.id === b.dataset.roVoz)
  const f = document.createElement('form')
  f.className = 'ro-poner'
  f.innerHTML = `<input class="campo-suelto" name="nombre" maxlength="60" placeholder="¿Quién es?" aria-label="Quién es" value="${esc(v.nombre ?? '')}"><button class="btn btn-chico btn-primario">Guardar</button><button type="button" class="btn btn-chico" data-yo>Soy yo</button>`
  b.replaceWith(f)
  f.nombre.focus()
  f.nombre.select()
  const mandar = async (x) => {
    f.querySelectorAll('button').forEach((y) => (y.disabled = true))
    try { rollo.d = await api(`/rollos/${rollo.d.id}/voz`, { voz: v.id, ...x }) } catch (e) { error(e) }
    pintarRollo()
  }
  f.onsubmit = (e) => { e.preventDefault(); const nombre = f.nombre.value.trim(); if (nombre) mandar({ nombre }); else pintarRollo() }
  f.querySelector('[data-yo]').onclick = () => mandar({ yo: true })
}
