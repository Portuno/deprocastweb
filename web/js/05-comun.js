'use strict'
// Lo compartido entre vistas y la carga perezosa: al arrancar baja solo el núcleo (Hoy, el chat, el HUD, el Directo, la
// liga); cada otra vista se pide la primera vez que se abre. El servidor manda en window.PEREZOSOS qué archivo tiene qué
// funciones (y qué otros archivos necesita); acá cada una de esas funciones queda como un «stub» que carga su archivo y
// la llama. Cuando el archivo carga, su declaración reemplaza al stub.

const cargandoScripts = new Map()

/** Carga un script de /js/ una vez (y antes, los que necesita), con su versión para la caché inmutable. */
function cargarScript(nombre) {
  if (cargandoScripts.has(nombre)) return cargandoScripts.get(nombre)
  const info = window.PEREZOSOS?.[nombre]
  const p = (async () => {
    for (const d of info?.necesita ?? []) await cargarScript(d)
    await new Promise((ok, mal) => {
      const s = document.createElement('script')
      s.src = `/js/${nombre}${info?.v ? `?v=${info.v}` : ''}`
      s.onload = ok
      s.onerror = () => mal(new Error(`No pude cargar ${nombre} (¿sin conexión?)`))
      document.head.append(s)
    })
  })()
  cargandoScripts.set(nombre, p)
  p.catch(() => cargandoScripts.delete(nombre)) // un error de red no queda pegado: se reintenta la próxima vez
  return p
}

/** Los stubs: misma firma, devuelven una promesa. Montar una vista dice cuál está abriendo mientras baja su archivo. */
for (const [archivo, info] of Object.entries(window.PEREZOSOS ?? {})) {
  for (const fn of info.funciones) {
    if (fn in window) continue
    const stub = function (...args) {
      if (fn.startsWith('montar') && $('#principal') && !document.querySelector(`script[src^="/js/${archivo}"]`)) $('#principal').innerHTML = `<p class="tenue cargando-vista" role="status">Abriendo ${esc(typeof nombreDeVista === 'function' ? nombreDeVista(VISTA_PADRE?.[vista] ?? vista) : '')}…</p>`
      const n = montando?.n
      return cargarScript(archivo).then(() => {
        if (window[fn] === stub) throw new Error(`${fn} no está en ${archivo}`)
        // Si mientras bajaba el archivo él se fue a otra sección (o la volvió a abrir), este montaje ya no va: pisaría el nuevo.
        if (fn.startsWith('montar') && montando?.n !== n) return
        return window[fn](...args)
      })
    }
    stub.archivo = archivo // para traer el archivo de antemano (precargarVista)
    window[fn] = stub
  }
}

// ─── compartido (antes vivía en una vista; lo usan otras al instante) ──────

const TIPO_ENT = {
  persona: { glifo: '◐', nombre: 'Personas' }, proyecto: { glifo: '◆', nombre: 'Proyectos' }, agrupacion: { glifo: '⬡', nombre: 'Agrupaciones' }, empresa: { glifo: '▣', nombre: 'Empresas' },
  dominio: { glifo: '▦', nombre: 'Dominios' }, lugar: { glifo: '⌖', nombre: 'Lugares' }, concepto: { glifo: '✧', nombre: 'Conceptos' },
}

const haceCuanto = (ms) => {
  const min = Math.round((Date.now() - ms) / 60000)
  return min < 60 ? `hace ${Math.max(1, min)} min` : min < 1440 ? `hace ${Math.round(min / 60)} h` : `hace ${Math.round(min / 1440)} d`
}

const hoyISO = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}` }
const corrDia = (f, n) => { const [a, m, d] = f.split('-').map(Number); const x = new Date(a, m - 1, d + n, 12); return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}` }

// ─── la escala 1–12 por teclado (la Criba y el feed) ───
// Con el teclado numérico (Fragua #449): 1–9 son 1–9, 0 es 10, el punto (o la coma, según el teclado) es 11 y Enter es 12.
const TECLAS_PESO = { '1': 1, '2': 2, '3': 3, '4': 4, '5': 5, '6': 6, '7': 7, '8': 8, '9': 9, '0': 10, q: 11, w: 12, '.': 11, ',': 11, Decimal: 11, Enter: 12, Backspace: 0, x: 0 }
// Por la tecla física del teclado numérico: anda igual con Bloq Num apagado (ahí e.key dice «End» o «ArrowDown»).
const CODIGOS_NUMPAD = { Numpad1: 1, Numpad2: 2, Numpad3: 3, Numpad4: 4, Numpad5: 5, Numpad6: 6, Numpad7: 7, Numpad8: 8, Numpad9: 9, Numpad0: 10, NumpadDecimal: 11, NumpadComma: 11, NumpadEnter: 12 }
/** El valor 1–12 de una tecla (0 = descartar, solo en la criba), o null. */
function valorDeTecla(e, { conDescartar = true } = {}) {
  if (e.code in CODIGOS_NUMPAD) return CODIGOS_NUMPAD[e.code]
  if (!(e.key in TECLAS_PESO)) return null
  const v = TECLAS_PESO[e.key]
  return v === 0 && !conDescartar ? null : v
}
const TECLA_DE = (n) => (n === 10 ? '0' : n === 11 ? '. (o q)' : n === 12 ? 'Enter (o w)' : String(n))

// ─── audio a demanda (Fragua #484) ───
const NIVELES_AUDIO = ['Niño de 10', 'Instituto', 'Universitario', 'Aplicado', 'Experto', 'Frontera']
/** Una clase o un debate en audio, que llega solo a su canal. de: { sesion } o { cuaderno }. */
function pedirAudioA(titulo, de, { minutos, nivel, alPedir } = {}) {
  const largos = [...new Set([5, 10, 20, 30, 40, minutos])].sort((a, b) => a - b)
  abrirModal(`<button class="btn btn-chico cerrar" data-cerrar>✕</button><h2>${esc(titulo)}</h2>
    <form id="audio-form">
      ${nivel ? `<label class="campo">Nivel<select name="nivel">${NIVELES_AUDIO.map((n, i) => `<option value="${i + 1}" ${i + 1 === nivel ? 'selected' : ''}>${i + 1} · ${n}</option>`).join('')}</select></label>` : ''}
      <label class="campo">Dura<select name="minutos">${largos.map((m) => `<option value="${m}" ${m === minutos ? 'selected' : ''}>${m} minutos</option>`).join('')}</select></label>
      <div class="fila mt-3"><button class="btn btn-primario">📨 Mandámelo</button></div>
    </form>`)
  $('#audio-form').onsubmit = async (ev) => {
    ev.preventDefault()
    const b = $('button.btn-primario', ev.target)
    b.disabled = true
    try {
      await api('/audio', { ...de, ...Object.fromEntries(new FormData(ev.target)) })
      cerrarModal()
      toast('Grabándolo<small>Te llega cuando esté. También queda en el Taller.</small>', 'suave')
      alPedir?.()
    } catch (e) { b.disabled = false; error(e) }
  }
}
