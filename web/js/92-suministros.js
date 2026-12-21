'use strict'
// Vida → Suministros (Fragua #382): la despensa de preparación. Arriba, los días que aguanta la casa; después cada estrato
// con su cobertura y sus huecos, lo que toca rotar y los ítems. Modo sigilo: todo se ve tapado hasta que se abre, cada
// vez que se entra (no queda en capturas sin querer).

let sumAbierto = false

async function montarSuministros() {
  sumAbierto = false
  $('#principal').innerHTML = `<div class="titulo"><h1>Suministros</h1>
      <div class="fila"><button class="btn btn-chico" id="sum-ver">Mostrar</button></div></div>
    <div id="sum" class="sum sum-sigilo" aria-hidden="true"><p class="tenue">Trayendo…</p></div>`
  $('#sum-ver').onclick = () => {
    sumAbierto = !sumAbierto
    $('#sum').classList.toggle('sum-sigilo', !sumAbierto)
    $('#sum').setAttribute('aria-hidden', String(!sumAbierto))
    $('#sum-ver').textContent = sumAbierto ? 'Tapar' : 'Mostrar'
  }
  await pintarSuministros()
}

async function pintarSuministros() {
  let d
  try { d = await api('/suministros') } catch (e) { return error(e) }
  const p = d.panorama
  const pct = (x) => `${Math.round(x * 100)} %`
  const opciones = (o, sel) => Object.entries(o).map(([k, n]) => `<option value="${k}" ${k === sel ? 'selected' : ''}>${esc(n)}</option>`).join('')
  const avisos = [
    ...p.rotar.map((r) => `<li class="${r.vencido ? 'mal' : ''}">${r.vencido ? 'Vencido' : 'Rotar'}: <b>${esc(r.nombre)}</b> <small>${esc(r.vence)}</small></li>`),
    ...p.sinRedundancia.map((r) => `<li>Una sola fuente de ${esc(r.categoria.toLowerCase())}: <b>${esc(r.depende)}</b></li>`),
    ...p.bajoMinimo.map((r) => `<li>Bajo el mínimo: <b>${esc(r.nombre)}</b> <small>${r.cantidad}/${r.minimo} · en compras</small></li>`),
  ]
  const porEstrato = Object.keys(d.estratos).map((e) => [e, d.items.filter((s) => s.estrato === e)])
  $('#sum').innerHTML = `
    <section class="sum-cab">
      <div class="sum-dias"><strong>${p.autonomia.dias}</strong><span>días</span></div>
      <div class="tenue chico">${p.autonomia.porComida} por comida · ${p.autonomia.porAgua} por agua</div>
      <label class="chico">Personas <input id="sum-personas" type="number" min="1" max="50" value="${p.personas}" class="sum-w4"></label>
    </section>
    <section class="sum-estratos">${p.estratos.map((e) => `<article class="tarjeta sum-estrato">
      <header><b>${esc(e.nombre)}</b><span class="estado-chip ${e.cobertura >= 1 ? 'ok' : e.cobertura > 0 ? '' : 'mal'}">${pct(e.cobertura)}</span></header>
      <div class="sum-barra"><span data-ancho="${Math.round(e.cobertura * 100)}"></span></div>
      <small class="tenue">${e.items} ítems${e.costo ? ` · ${e.costo.toLocaleString('es-AR')}` : ''}</small>
      ${e.huecos.length ? `<small>Falta: ${e.huecos.map(esc).join(', ')}</small>` : ''}
    </article>`).join('')}</section>
    ${avisos.length ? `<ul class="sum-avisos">${avisos.join('')}</ul>` : ''}
    ${d.gasto?.meses?.length || d.gasto?.subas?.length ? `<section class="sum-gasto">
      ${d.gasto.meses.length ? `<h3 class="sub">Gasto por mes</h3><table class="sum-tabla"><tbody>${d.gasto.meses.map((m) => `<tr>
        <td><b>${esc(m.mes)}</b></td><td class="sum-num">${m.total.toLocaleString('es-AR')}</td>
        <td class="tenue chico">${m.categorias.map((c) => `${esc(c.nombre)} ${c.total.toLocaleString('es-AR')}`).join(' · ')}</td></tr>`).join('')}</tbody></table>` : ''}
      ${d.gasto.subas.length ? `<h3 class="sub">Subieron</h3><ul class="sum-avisos">${d.gasto.subas.slice(0, 12).map((x) => `<li><b>${esc(x.nombre)}</b> ${x.antes.toLocaleString('es-AR')} → ${x.ahora.toLocaleString('es-AR')} <small>+${x.pct} % · ${esc(x.en)}</small></li>`).join('')}</ul>` : ''}
    </section>` : ''}
    <form id="sum-nuevo" class="fila sum-nuevo">
      <input name="nombre" placeholder="Qué" required maxlength="120" class="sum-nombre">
      <select name="categoria">${opciones(d.categorias, 'comida')}</select>
      <select name="estrato">${opciones(d.estratos, '2_semanas')}</select>
      <input name="cantidad" type="number" step="any" min="0" placeholder="Cant." class="sum-w5">
      <input name="unidad" placeholder="Unidad" class="sum-w6">
      <input name="kcal" type="number" step="any" min="0" placeholder="kcal/u" class="sum-w55">
      <input name="litros" type="number" step="any" min="0" placeholder="L/u" class="sum-w45">
      <input name="minimo" type="number" step="any" min="0" placeholder="Mín." class="sum-w45">
      <input name="vence" type="date">
      <input name="costo" type="number" step="any" min="0" placeholder="$/u" class="sum-w5">
      <button class="btn btn-primario">Sumar</button>
    </form>
    ${porEstrato.filter(([, xs]) => xs.length).map(([e, xs]) => `<h3 class="sub">${esc(d.estratos[e])}</h3>
      <table class="sum-tabla"><tbody>${xs.map((s) => `<tr data-id="${s.id}">
        <td><b>${esc(s.nombre)}</b> <small class="tenue">${esc(d.categorias[s.categoria] ?? s.categoria)}</small></td>
        <td class="sum-cant"><button class="btn btn-chico" data-mas="-1">−</button><span>${s.cantidad}${s.unidad ? ` ${esc(s.unidad)}` : ''}</span><button class="btn btn-chico" data-mas="1">＋</button></td>
        <td class="tenue chico">${s.minimo != null ? `mín. ${s.minimo}` : ''}</td>
        <td class="chico">${s.vence ? esc(s.vence) : ''}</td>
        <td><button class="btn btn-chico" data-borrar title="Borrar">✕</button></td>
      </tr>`).join('')}</tbody></table>`).join('') || '<p class="vacio">Vacía.</p>'}`
  $$('[data-ancho]', $('#sum')).forEach((el) => { el.style.width = `${Math.max(0, Math.min(100, Number(el.dataset.ancho)))}%` })
  $('#sum-personas').onchange = async (e) => { try { await api('/suministros/personas', { personas: Number(e.target.value) }); pintarSuministros() } catch (x) { error(x) } }
  $('#sum-nuevo').onsubmit = async (e) => {
    e.preventDefault()
    const f = Object.fromEntries([...new FormData(e.target)].filter(([, v]) => v !== ''))
    try { const r = await api('/suministros', f); if (r.aCompras) toast('Bajo el mínimo: a compras', 'suave'); pintarSuministros() } catch (x) { error(x) }
  }
  $$('[data-mas]', $('#sum')).forEach((b) => (b.onclick = async () => {
    const tr = b.closest('tr')
    const s = d.items.find((x) => x.id === Number(tr.dataset.id))
    try { const r = await api('/suministros', { id: s.id, cantidad: Math.max(0, s.cantidad + Number(b.dataset.mas)) }); if (r.aCompras) toast('Bajo el mínimo: a compras', 'suave'); pintarSuministros() } catch (x) { error(x) }
  }))
  $$('[data-borrar]', $('#sum')).forEach((b) => (b.onclick = async () => { try { await api(`/suministros/${b.closest('tr').dataset.id}/borrar`, {}); pintarSuministros() } catch (x) { error(x) } }))
}
