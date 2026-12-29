'use strict'
// Hoy → Charlas con IAs: lo que habló por voz con una IA, grabado en dos pistas (él y la máquina). Se escuchan juntas o
// de a una, se lee quién dijo qué, y si hay más de una IA se dice cuál es cada voz.

const chIa = { d: null, espera: null }
const chReloj = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`
const chCuando = (ms) => new Date(ms).toLocaleString('es-AR', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })
const chNombres = (c) => [...new Set(Object.values(c.voces).filter(Boolean))].join(' y ') || c.ia || 'IA sin identificar'
const chEstado = (c) => (c.estado === 'subiendo' ? 'Subiendo' : c.estado === 'procesando' ? 'Transcribiendo' : c.estado === 'fallo' ? 'Falló' : c.sinIdentificar ? 'Sin identificar' : '')
const chChip = (c) => (chEstado(c) ? `<span class="tipo-chip ${c.estado === 'fallo' || c.sinIdentificar ? 'chia-ojo' : ''}">${chEstado(c)}</span>` : '')

async function montarCharlasIa(param) {
  clearTimeout(chIa.espera)
  chIa.d = null
  $('#principal').innerHTML = `<div class="cabecera"><div class="cabecera-texto"><h1>Charlas con IAs</h1></div>${param ? '<a class="btn" href="#charlasia">Todas</a>' : ''}</div><div id="chia"><p class="tenue" role="status">Cargando…</p></div>`
  await (param ? traerCharlaIa(Number(param)) : traerCharlasIa())
}
/** Mientras se transcribe, se vuelve a mirar sola. */
function chOtraVez(c, f) {
  clearTimeout(chIa.espera)
  if (c.some((x) => x.estado === 'procesando' || x.estado === 'subiendo')) chIa.espera = setTimeout(() => cuandoSeVea(() => { if (vista === 'charlasia') f() }), 5000)
}

async function traerCharlasIa() {
  let d
  try { d = await api('/charlas-ia') } catch (e) { return error(e) }
  const cont = $('#chia')
  if (vista !== 'charlasia' || vistaParam || !cont) return
  cont.innerHTML = d.charlas.length
    ? `<div class="chia-lista">${d.charlas.map((c) => `<a class="chia-fila" href="#charlasia/${c.id}"><b>${esc(chNombres(c))}</b><span>${esc(c.para)}</span>${chChip(c)}<small class="tenue">${esc(chCuando(c.inicio))} · ${chReloj((c.fin - c.inicio) / 1000)}</small></a>`).join('')}</div>`
    : '<p class="tenue">Todavía no hay ninguna. Se graban desde tu Linux:</p><pre>npm run grabar-charla</pre>'
  chOtraVez(d.charlas, traerCharlasIa)
}

async function traerCharlaIa(id) {
  let c
  try { c = await api(`/charlas-ia/${id}`) } catch (e) { return error(e) }
  if (vista !== 'charlasia' || Number(vistaParam) !== id || !$('#chia')) return
  chIa.d = c
  pintarCharlaIa()
  chOtraVez([c], () => traerCharlaIa(id))
}

function pintarCharlaIa() {
  const c = chIa.d, voces = Object.keys(c.voces)
  const quien = (t) => (t.quien === 'el' ? 'Vos' : t.quien === 'otro' ? 'Otra voz' : c.voces[t.voz] || (voces.length > 1 ? `Voz ${t.voz}` : 'IA sin identificar'))
  const { microfono: mic, sistema: sis } = c.audios
  $('#chia').innerHTML = `
    <div class="chia-ficha"><h2>${esc(chNombres(c))} ${chChip(c)}</h2><small class="tenue">${esc(chCuando(c.inicio))} · ${chReloj((c.fin - c.inicio) / 1000)}</small>
      <dl><dt>Para qué</dt><dd>${esc(c.para) || '—'}</dd><dt>Qué esperás</dt><dd>${esc(c.espero) || '—'}</dd></dl></div>
    ${c.estado === 'fallo' ? `<p class="mal">${esc(c.error ?? '')} <button class="btn btn-chico" id="chia-otra">Reintentar</button></p>` : ''}
    ${mic && sis ? `<div class="chia-audio"><audio id="chia-mic" preload="metadata" src="${esc(mic.url)}"></audio><audio id="chia-sis" preload="metadata" src="${esc(sis.url)}"></audio>
      <button class="btn btn-primario" id="chia-play">Escuchar</button><input type="range" id="chia-barra" min="0" max="${(c.fin - c.inicio) / 1000}" step="0.1" value="0" aria-label="Por dónde va"><span class="tenue" id="chia-va">0:00</span>
      <label class="chico"><input type="checkbox" id="chia-oir-mic" checked> Vos</label><label class="chico"><input type="checkbox" id="chia-oir-sis" checked> IA</label></div>` : ''}
    ${c.sinIdentificar ? `<form class="chia-quien" id="chia-quien"><b>¿Quién es?</b>${voces.map((v) => `<label><button type="button" class="btn btn-chico" data-muestra="${v}">▶</button> ${voces.length > 1 ? `Voz ${v}` : 'La IA'} <input class="campo-suelto" name="${v}" value="${esc(c.voces[v] ?? '')}" maxlength="80"></label>`).join('')}<button class="btn btn-primario">Guardar</button></form>` : ''}
    <div class="chia-turnos">${c.turnos.map((t, i) => `<div class="chia-turno" data-quien="${t.quien}"><button class="chia-hora" data-ir="${t.desde}">${chReloj(t.desde)}</button>
      <select data-turno="${i}" aria-label="Quién lo dijo">${(t.quien === 'ia' ? [...new Set([...voces, 'ABCD'[voces.length] ?? 'D'])].map((v) => [v, voces.includes(v) ? quien({ quien: 'ia', voz: v }) : 'Es otra IA', v === t.voz]) : [['el', 'Vos', t.quien === 'el'], ['otro', 'Otra voz', t.quien === 'otro']])
    .map(([v, n, on]) => `<option value="${v}" ${on ? 'selected' : ''}>${esc(n)}</option>`).join('')}</select><p>${esc(t.texto)}</p></div>`).join('') || (c.estado === 'lista' ? '<p class="tenue">No se oyó hablar a nadie.</p>' : '')}</div>
    <div class="fila chia-pie">${c.piezaSuya ? `<button class="btn btn-chico" data-pieza-ia="${c.piezaSuya}">Lo tuyo en el corpus</button>` : ''}${c.piezaIa ? `<button class="btn btn-chico" data-pieza-ia="${c.piezaIa}">Lo de la IA</button>` : ''}
      ${mic ? `<a class="btn btn-chico" href="${esc(mic.url)}" download>Bajar tu pista</a>` : ''}${sis ? `<a class="btn btn-chico" href="${esc(sis.url)}" download>Bajar la de la IA</a>` : ''}<button class="btn btn-chico btn-peligro" id="chia-borrar">Borrar</button></div>`
  if (mic && sis) engancharAudioIa()
  const cambiar = async (pedido) => {
    // Lo que venía sonando sigue por donde iba después de corregir.
    const va = $('#chia-mic')?.currentTime ?? 0
    try { chIa.d = await pedido } catch (e) { error(e) }
    pintarCharlaIa()
    if (va && $('#chia-barra')) { $('#chia-mic').currentTime = $('#chia-sis').currentTime = va }
  }
  if ($('#chia-quien')) $('#chia-quien').onsubmit = (e) => { e.preventDefault(); cambiar(api(`/charlas-ia/${c.id}/voces`, Object.fromEntries(new FormData(e.target)))) }
  $$('[data-turno]').forEach((s) => (s.onchange = () => cambiar(api(`/charlas-ia/${c.id}/turno`, { i: Number(s.dataset.turno), de: s.value }))))
  $$('[data-pieza-ia]').forEach((b) => (b.onclick = () => modalPieza(Number(b.dataset.piezaIa))))
  if ($('#chia-otra')) $('#chia-otra').onclick = async () => { try { await api(`/charlas-ia/${c.id}/reintentar`, {}); traerCharlaIa(c.id) } catch (e) { error(e) } }
  $('#chia-borrar').onclick = async () => {
    if (!(await confirmar('¿Borrar esta charla?', { detalle: 'Se van las dos pistas (las de Drive, a su papelera), la transcripción y lo que quedó en el corpus.' }))) return
    try {
      const r = await api(`/charlas-ia/${c.id}/borrar`, {})
      if (r.fallo.length) return toast(`No se borró: ${esc(r.fallo.join(', '))}`, 'error')
      irA('charlasia')
    } catch (e) { error(e) }
  }
}

/** Las dos pistas como una sola: el micrófono manda y el sistema lo sigue. */
function engancharAudioIa() {
  const mic = $('#chia-mic'), sis = $('#chia-sis'), play = $('#chia-play'), barra = $('#chia-barra')
  let hasta = null
  const tocar = () => Promise.all([mic.play(), sis.play()]).catch((e) => { mic.pause(); sis.pause(); error(e) })
  const ir = (s) => { mic.currentTime = sis.currentTime = s }
  mic.onplay = () => (play.textContent = 'Pausar')
  mic.onpause = () => { sis.pause(); play.textContent = 'Escuchar' }
  mic.ontimeupdate = () => {
    if (Math.abs(sis.currentTime - mic.currentTime) > 0.15 && !sis.seeking) sis.currentTime = mic.currentTime
    barra.value = mic.currentTime
    $('#chia-va').textContent = chReloj(mic.currentTime)
    if (hasta != null && mic.currentTime >= hasta) { hasta = null; mic.pause() }
  }
  play.onclick = () => { hasta = null; if (mic.paused) tocar(); else mic.pause() }
  barra.oninput = () => ir(Number(barra.value))
  $('#chia-oir-mic').onchange = (e) => (mic.muted = !e.target.checked)
  $('#chia-oir-sis').onchange = (e) => (sis.muted = !e.target.checked)
  $$('[data-ir]').forEach((b) => (b.onclick = () => { hasta = null; ir(Number(b.dataset.ir)); tocar() }))
  // Una muestra de esa voz: su turno más largo, hasta seis segundos.
  $$('[data-muestra]').forEach((b) => (b.onclick = () => {
    const t = chIa.d.turnos.filter((x) => x.voz === b.dataset.muestra).sort((x, y) => y.hasta - y.desde - (x.hasta - x.desde))[0]
    if (t) { ir(t.desde); hasta = Math.min(t.hasta, t.desde + 6); tocar() }
  }))
}
