/* INGECO shell — estado, llamadas al backend, render. Sin frameworks. */
'use strict';

const CONFIG = {
  BACKEND_URL: 'https://ingeco-plataforma.vercel.app/api/app',
  GOOGLE_CLIENT_ID: '1080058000144-q7r1ncjmglg515j0a5rd2dhqu7bt0fpt.apps.googleusercontent.com',
  GOOGLE_HD: 'grupoingeco.com.ar',
  SHELL_URL: 'https://app.ingecosa.com.ar/',   // URL canónica registrada como redirect_uri en el cliente OAuth
  REFRESCO_MS: 3 * 60 * 1000,
  VERSION: '1.0.0'
};

// ───────────────────────── Estado ─────────────────────────
const S = {
  token: localStorage.getItem('ingeco_token') || '',
  perfil: null,            // {legajo, nombre_visible, sector, modulos:[...], es_admin}
  avisos: null, sinLeer: {}, totalSinLeer: 0,
  moduloActual: null,
  chat: [],                // [{rol:'usuario'|'bot', texto}]
  admin: { usuarios: [], modulos: [], sectores: [], tab: 'personas' },
  instalarEvt: null,
  lectorToken: localStorage.getItem('ingeco_lector') || '',
  com: { catalogo: null, lista: null },
  timer: null
};

const $ = id => document.getElementById(id);
const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const dispositivo = () => (navigator.userAgent.match(/\(([^)]+)\)/) || [, navigator.userAgent])[1].slice(0, 80);

// ───────────────────────── API ─────────────────────────
// Tiempo límite por llamada: si el servidor no contesta, se corta y se avisa en vez de quedar trabado.
// El bot y las cargas grandes tardan de verdad (el bot, hasta ~1 min); el resto responde en 1–5 s.
const TIEMPO_API = { bot_preguntar: 150000, admin_importar: 120000, admin_exportar: 120000, com_crear: 90000, login_google: 40000 };
const TIEMPO_API_DEF = 25000;

const ACCIONES_LENTAS = ['bot_preguntar', 'ayuda'];

/** Cartel fijo arriba cuando el servidor avisa que está en mantenimiento; se va solo cuando vuelve a responder. */
function cartelMantenimiento(texto) {
  let c = document.getElementById('cartel-mantenimiento');
  if (!texto) { if (c) c.remove(); return; }
  if (!c) {
    c = document.createElement('div');
    c.id = 'cartel-mantenimiento';
    c.setAttribute('role', 'status');
    c.style.cssText = 'position:fixed;left:0;right:0;top:0;z-index:9999;padding:12px 16px;padding-top:calc(12px + env(safe-area-inset-top));' +
      'background:#12305c;color:#fff;font:600 15px/1.35 system-ui,sans-serif;text-align:center;box-shadow:0 2px 10px rgba(0,0,0,.25)';
    document.body.appendChild(c);
  }
  c.textContent = '🛠 ' + texto;
}

async function api(accion, payload, opts) {
  opts = opts || {};
  if (!opts.silencioso) mostrarCargando(true);
  const t0 = Date.now();
  const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
  const timer = ctrl ? setTimeout(() => ctrl.abort(), TIEMPO_API[accion] || TIEMPO_API_DEF) : null;
  let tipo = 'red', detalle = '';
  try {
    // Las preguntas al bot pueden tardar un minuto: van a una dirección aparte para no frenar al resto.
    const url = CONFIG.BACKEND_URL + (ACCIONES_LENTAS.indexOf(accion) >= 0 ? '-lento' : '');
    const pedir = () => fetch(url, {
      method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify({ accion, token: S.token, payload: payload || {} }),
      signal: ctrl ? ctrl.signal : undefined
    });
    let r = await pedir();
    tipo = 'respuesta';
    let j = await r.json();   // una página de error (HTML) cae al catch como 'respuesta'
    // "El sistema está ocupado" (503) dura un instante: se prueba una vez más antes de mostrar el error.
    if (r.status === 503 && j && !j.mantenimiento) { await new Promise(ok => setTimeout(ok, 1200)); r = await pedir(); j = await r.json(); }
    if (!r.ok) detalle = 'HTTP ' + r.status;
    cartelMantenimiento(j && j.mantenimiento ? j.error : '');
    if (j.relogin) { cerrarSesionLocal(); mostrarVista('login'); toast(j.error, 'mal'); }
    if (accion !== 'reportar_fallas') enviarFallasPendientes();
    return j;
  } catch (e) {
    if (ctrl && ctrl.signal.aborted) tipo = 'timeout';
    if (!detalle) detalle = String((e && e.message) || e);
    if (accion !== 'reportar_fallas') anotarFalla({ accion, tipo, ms: Date.now() - t0, detalle });
    return {
      ok: false, offline: true, tipo_falla: tipo,
      error: tipo === 'timeout' ? 'El servidor no responde. Probá de nuevo en un rato.' : 'Sin conexión. Fijate la señal y probá de nuevo.'
    };
  } finally { clearTimeout(timer); if (!opts.silencioso) mostrarCargando(false); }
}

// ───────────────────────── Registro de fallas de conexión ─────────────────────────
// Cada llamada que no obtuvo respuesta se anota en el celular con un sondeo hecho en ese momento:
// ¿hay internet en general (Cloudflare)? ¿responde Google (el backend)? ¿responde el servidor de la App
// (GitHub Pages)? Cuando vuelve la conexión, el lote se manda al backend (hoja FALLAS_RED).
// Así, después de una caída se sabe si fue el internet de la oficina, Google o GitHub.
const FALLAS_KEY = 'ingeco_fallas';
function leerFallas() { try { return JSON.parse(localStorage.getItem(FALLAS_KEY) || '[]'); } catch (e) { return []; } }
function guardarFallas(l) { try { localStorage.setItem(FALLAS_KEY, JSON.stringify(l.slice(-200))); } catch (e) { } }

async function responde(url, ms) {
  const c = typeof AbortController === 'function' ? new AbortController() : null;
  const tm = c ? setTimeout(() => c.abort(), ms) : null;
  try { await fetch(url, { mode: 'no-cors', cache: 'no-store', signal: c ? c.signal : undefined }); return true; }
  catch (e) { return false; }
  finally { clearTimeout(tm); }
}

let ultimoSondeo = 0;
async function sondearConexion() {
  const t = Date.now();
  const [internet, google, github] = await Promise.all([
    responde('https://www.cloudflare.com/cdn-cgi/trace?t=' + t, 8000),
    responde(CONFIG.BACKEND_URL + '?accion=ping&t=' + t, 12000),
    responde(new URL('manifest.json?sondeo=' + t, location.href).href, 8000)   // el SW deja pasar ?sondeo directo a la red
  ]);
  return { internet, google, github };
}

async function anotarFalla(f) {
  f = Object.assign({ t: Date.now(), online: navigator.onLine, conexion: (navigator.connection && navigator.connection.effectiveType) || '' }, f);
  // Como mucho un sondeo por minuto (perfil y bandeja fallan juntas cada 3 min).
  if (Date.now() - ultimoSondeo > 60000) {
    ultimoSondeo = Date.now();
    try { Object.assign(f, await sondearConexion()); } catch (e) { }
  }
  const l = leerFallas(); l.push(f); guardarFallas(l);
}

let enviandoFallas = false;
function enviarFallasPendientes() {
  if (enviandoFallas || !S.token) return;
  const lote = leerFallas().slice(0, 50);
  if (!lote.length) return;
  enviandoFallas = true;
  api('reportar_fallas', { fallas: lote, dispositivo: dispositivo() }, { silencioso: true })
    .then(r => { if (r.ok) guardarFallas(leerFallas().filter(f => !lote.some(x => x.t === f.t && x.accion === f.accion))); })
    .finally(() => { enviandoFallas = false; });
}

/** El service worker anota cuándo tuvo que abrir la App con la copia guardada porque GitHub no respondía. */
async function traerFallasDelShell() {
  try {
    if (!('caches' in window)) return;
    const c = await caches.open('ingeco-diag');
    const r = await c.match('__fallas');
    if (!r) return;
    const l = await r.json();
    await c.delete('__fallas');
    if (Array.isArray(l) && l.length) guardarFallas(leerFallas().concat(l));
  } catch (e) { }
}

// ───────────────────────── UI básica ─────────────────────────
function mostrarCargando(v) { $('cargando').hidden = !v; }
let toastTimer;
function toast(msg, tipo) {
  const t = $('toast'); t.textContent = msg; t.className = 'toast ' + (tipo || ''); t.hidden = false;
  clearTimeout(toastTimer); toastTimer = setTimeout(() => { t.hidden = true; }, 3500);
}
function modal(html, alAbrir) {
  $('modal-contenido').innerHTML = html; $('modal').hidden = false;
  if (alAbrir) alAbrir($('modal-contenido'));
}
function cerrarModal() { $('modal').hidden = true; $('modal-contenido').innerHTML = ''; }
$('modal').addEventListener('click', e => { if (e.target === $('modal')) cerrarModal(); });

function confirmar(titulo, texto, textoBoton, peligro) {
  return new Promise(res => {
    modal(`<h3>${esc(titulo)}</h3><p>${esc(texto)}</p>
      <div class="modal-acciones"><button class="secundario" id="m-no">Cancelar</button><button class="${peligro ? 'peligro' : 'primario'}" id="m-si">${esc(textoBoton || 'Confirmar')}</button></div>`,
      c => { c.querySelector('#m-no').onclick = () => { cerrarModal(); res(false); }; c.querySelector('#m-si').onclick = () => { cerrarModal(); res(true); }; });
  });
}

const VISTAS = ['login', 'inicio', 'modulo', 'bandeja', 'ayuda', 'admin', 'avisos', 'lector', 'desarrollo'];
// Sistemas que en la compu se abren a pantalla completa, sin el menú de la App.
// MANTENIMIENTO (21-dic-2026): el panel tiene su propio menú lateral y se veía con dos barras.
const PANTALLA_COMPLETA = new Set(['COMPRAS_TERMINAL', 'PEDIDOS_TERMINAL', 'MANTENIMIENTO', 'LOCALES_TERMINAL']);
const esPantallaCompleta = m => !!m && (PANTALLA_COMPLETA.has(m.codigo) || /compras-terminal\.|mantenimiento\.ingecosa|locales\.ingecosa|\/mantenimiento\//.test(m.url || ''));
function mostrarVista(v) {
  const enApp = ['inicio', 'modulo', 'bandeja', 'ayuda', 'admin', 'avisos', 'lector', 'desarrollo'].includes(v);
  $('app').hidden = !enApp;
  const cambiar = () => VISTAS.forEach(x => { $('v-' + x).hidden = x !== v; });
  if (document.startViewTransition && !document.querySelector('#v-' + v + ':not([hidden])') && enApp) { const vt = document.startViewTransition(cambiar); [vt.ready, vt.finished, vt.updateCallbackDone].forEach(pr => pr.catch(() => {})); } else cambiar();
  $('btn-volver').hidden = v === 'inicio' || v === 'lector';
  $('btn-consultar').hidden = true;
  $('btn-refrescar').hidden = !['inicio', 'bandeja', 'lector', 'avisos'].includes(v);
  if (v !== 'modulo') { $('modulo-frame').src = 'about:blank'; S.moduloActual = null; }
  const titulos = { inicio: 'Inicio', bandeja: 'Avisos', ayuda: 'Ayuda', admin: 'Administración', avisos: 'Enviar avisos', lector: 'Avisos INGECO', desarrollo: 'En desarrollo' };
  document.body.classList.toggle('modo-lector', v === 'lector');
  document.body.classList.toggle('en-inicio', v === 'inicio');
  document.body.classList.toggle('en-modulo', v === 'modulo');
  // En la compu, Pedidos Terminal, Locales y el panel de mantenimiento ocupan toda la pantalla (tiene su propio menú): se vuelve con la flecha de arriba.
  const lleno = v === 'modulo' && esPantallaCompleta(S.moduloActual);
  document.body.classList.toggle('modulo-lleno', lleno);
  $('nav').hidden = v === 'lector' || lleno || (v === 'modulo' && !matchMedia('(min-width: 900px)').matches);
  if (S.perfil) { $('nav-enviar').hidden = !S.perfil.modulos.some(m => m.codigo === 'AVISOS'); $('nav-admin').hidden = !S.perfil.es_admin; $('nav-dev').hidden = !S.perfil.desarrollador; }
  document.querySelectorAll('#nav button').forEach(b => b.classList.toggle('activa', b.dataset.nav === '#' + v));
  pintarMenuCompu();
  if (titulos[v]) $('barra-titulo').textContent = titulos[v];
  if (v === 'login') { $('login-error').textContent = ''; iniciarGoogle(); }
  window.scrollTo(0, 0);
}

// ───────────────────────── Router por hash ─────────────────────────
function irA(hash) { if (location.hash !== hash) location.hash = hash; else enrutar(); }
function enrutar() {
  const [ruta, arg, ...resto] = location.hash.replace(/^#/, '').split('/');
  if (ruta === 'sesion' && arg) {
    // Vuelta del login por redirección: el backend ya creó la sesión.
    S.token = decodeURIComponent(arg); localStorage.setItem('ingeco_token', S.token);
    history.replaceState(null, '', location.pathname + '#inicio');
    api('perfil').then(r => { if (r.ok) { guardarPerfil(r); entrar(); } else { cerrarSesionLocal(); mostrarVista('login'); $('login-error').textContent = r.error || 'No se pudo entrar'; } });
    return;
  }
  if (ruta === 'error') { history.replaceState(null, '', location.pathname); mostrarVista('login'); $('login-error').textContent = decodeURIComponent(arg || 'No se pudo entrar'); return; }
  if (ruta === 'ver') { if (arg) { S.lectorToken = arg; localStorage.setItem('ingeco_lector', arg); } verLector(); return; }
  if (!S.token || !S.perfil) {
    // Link profundo a un módulo (p. ej. aprobar OC desde WhatsApp): se recuerda y se abre después del login.
    if (ruta === 'modulo') try { sessionStorage.setItem('ingeco_destino', location.hash); } catch (e) { }
    if (S.lectorToken) verLector(); return;
  }
  switch (ruta) {
    case 'modulo': abrirModulo(decodeURIComponent(arg || ''), resto.length ? decodeURIComponent(resto.join('/')) : ''); break;
    case 'bandeja': verBandeja(); break;
    case 'ayuda': verAyuda(arg ? decodeURIComponent(arg) : (S.moduloActual && S.moduloActual.codigo)); break;
    case 'admin': if (S.perfil.es_admin) verAdmin(); else irA('#inicio'); break;
    case 'avisos': verAvisos(arg ? decodeURIComponent(arg) : null); break;
    case 'desarrollo': if (S.perfil.desarrollador) verDesarrollo(); else irA('#inicio'); break;
    default: verInicio();
  }
}
window.addEventListener('hashchange', enrutar);
// Desde una app en desarrollo, la flecha vuelve a su pestaña.
$('btn-volver').onclick = () => irA(S.moduloActual && S.moduloActual.etapa === 'desarrollo' ? '#desarrollo' : '#inicio');
document.querySelectorAll('#nav button[data-nav]').forEach(b => b.onclick = () => { vibrar(); irA(b.dataset.nav); });
$('btn-refrescar').onclick = async () => { vibrar(); const b = $('btn-refrescar'); b.style.transform = 'rotate(360deg)'; b.style.transition = 'transform .5s'; setTimeout(() => { b.style.transition = ''; b.style.transform = ''; }, 500); if (S.token) await refrescar(false); else if (S.lectorToken) verLector(); };
function vibrar() { try { if (navigator.vibrate) navigator.vibrate(8); } catch (e) { } }
function pintarOffline(off, tipo) {
  $('banner-offline').hidden = !off;
  if (off) $('banner-offline').querySelector('span').textContent = tipo === 'timeout'
    ? 'El servidor no responde. Te mostramos lo último que llegó; reintentamos solos cada 3 minutos.'
    : 'Sin conexión. Te mostramos lo último que llegó.';
}
window.addEventListener('online', () => { pintarOffline(false); if (S.token) refrescar(true); });
window.addEventListener('offline', () => pintarOffline(true));

// ───────────────────────── Login con Google (OpenID, redirección a la propia app) ─────────────────────────
// Sin popup ni página intermedia: Google vuelve a esta misma URL con #id_token=… y lo canjeamos por sesión.
function iniciarGoogle() {
  $('btn-google').onclick = () => {
    const nonce = Math.random().toString(36).slice(2) + Date.now().toString(36);
    try { sessionStorage.setItem('ingeco_nonce', nonce); } catch (e) { }
    const p = new URLSearchParams({
      client_id: CONFIG.GOOGLE_CLIENT_ID, redirect_uri: /^(localhost|127\.0\.0\.1)$/.test(location.hostname) ? location.origin + location.pathname : CONFIG.SHELL_URL,
      response_type: 'id_token', response_mode: 'fragment', scope: 'openid email profile',
      nonce, prompt: 'select_account', hd: CONFIG.GOOGLE_HD
    });
    location.href = 'https://accounts.google.com/o/oauth2/v2/auth?' + p.toString();
  };
}
async function procesarRetornoGoogle() {
  const h = new URLSearchParams(location.hash.slice(1));
  const idToken = h.get('id_token');
  if (!idToken) { if (h.get('error')) { history.replaceState(null, '', location.pathname); mostrarVista('login'); $('login-error').textContent = 'Google no autorizó el ingreso (' + h.get('error') + ').'; return true; } return false; }
  history.replaceState(null, '', location.pathname);
  mostrarVista('login'); $('login-error').textContent = 'Entrando…';
  const r = await api('login_google', { credential: idToken, dispositivo: dispositivo() });
  if (!r.ok) { $('login-error').textContent = r.error; return true; }
  S.token = r.token; localStorage.setItem('ingeco_token', r.token);
  guardarPerfil(r);
  let destino = '';
  try { destino = sessionStorage.getItem('ingeco_destino') || ''; sessionStorage.removeItem('ingeco_destino'); } catch (e) { }
  location.hash = destino || '#inicio';
  entrar();
  return true;
}


function guardarPerfil(r) {
  S.perfil = {
    legajo: r.legajo, nombre_visible: r.nombre_visible, sector: r.sector, modulos: r.modulos || [], es_admin: !!r.es_admin, desarrollador: !!r.desarrollador, bot: r.bot || { habilitado: false },
    pase: r.pase || '', pase_exp: r.pase_exp || 0
  };
  localStorage.setItem('ingeco_perfil', JSON.stringify(S.perfil));
  // El perfil trae un ticket listo por módulo: abrir cualquiera no espera al servidor.
  if (r.tickets) { S.ticketsEnPerfil = true; Object.keys(r.tickets).forEach(c => { tkPool[c] = { tk: r.tickets[c], t: Date.now() }; }); }
  if (window.IngeBot) IngeBot.iniciar(S.perfil);
}
function cerrarSesionLocal() {
  S.token = ''; S.perfil = null; S.avisos = []; S.pendAprobar = [];
  localStorage.removeItem('ingeco_token'); localStorage.removeItem('ingeco_perfil');
  clearInterval(S.timer);
  if (window.IngeBot) IngeBot.apagar();
}
$('avatar').onclick = $('nav-usuario').onclick = () => $('btn-salir').click();
$('btn-salir').onclick = async () => {
  if (!await confirmar('Cerrar sesión', 'Para volver a entrar vas a necesitar tu cuenta de Google de INGECO.', 'Cerrar sesión')) return;
  await desuscribirPush();
  await api('cerrar_sesion');
  cerrarSesionLocal(); mostrarVista('login'); location.hash = '';
};

function entrar() {
  // Bandeja guardada: la campana y el bloque Hoy aparecen al instante; refrescar() la pone al día.
  if (!S.avisos) { try { const c = JSON.parse(localStorage.getItem('ingeco_bandeja') || 'null'); if (c) { S.avisos = c.avisos; S.sinLeer = c.sinLeer; S.totalSinLeer = c.total; } } catch (e) { } }
  pintarCampana();
  mostrarVista('inicio');
  enrutar();
  refrescar();
  clearInterval(S.timer);
  S.timer = setInterval(() => { if (document.visibilityState === 'visible') refrescar(true); }, CONFIG.REFRESCO_MS);
  setTimeout(gestionarPush, 1500);
  setTimeout(precargarTickets, 2000);
}
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && S.token && S.perfil) { refrescar(true); precargarTickets(); } });

/** Perfil + bandeja en una pasada (dos llamadas en paralelo). */
async function refrescar(silencioso) {
  const [p, b] = await Promise.all([api('perfil', {}, { silencioso: true }), api('bandeja', { limite: 100 }, { silencioso: true })]);
  if (p.ok) guardarPerfil(p);
  if (b.ok) { S.avisos = b.avisos; S.sinLeer = b.sin_leer || {}; S.totalSinLeer = b.total_sin_leer || 0; try { localStorage.setItem('ingeco_bandeja', JSON.stringify({ avisos: S.avisos, sinLeer: S.sinLeer, total: S.totalSinLeer })); } catch (e) { } }
  else if (b.offline && !(S.avisos || []).length) { try { const c = JSON.parse(localStorage.getItem('ingeco_bandeja') || 'null'); if (c) { S.avisos = c.avisos; S.sinLeer = c.sinLeer; S.totalSinLeer = c.total; } } catch (e) { } }
  pintarCampana();
  if (!$('v-inicio').hidden) verInicio();
  if (!$('v-bandeja').hidden) verBandeja();
  pintarOffline(!!b.offline, b.tipo_falla);
  if (!silencioso && b.offline) toast(b.error, 'mal');
  if (!$('v-desarrollo').hidden) verDesarrollo();
}

function pintarCampana() {
  const n = S.totalSinLeer;
  $('campana-n').hidden = !n; $('campana-n').textContent = n > 99 ? '99+' : n;
}

// ───────────────────────── Inicio ─────────────────────────
// Íconos de trazo por sistema (24×24). Se eligen por código y, si no hay, por palabras del nombre.
const ICONOS = {
  presupuestador: '<path d="M14 3H6a1 1 0 0 0-1 1v16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V8z"/><path d="M14 3v5h5"/><path d="M8 12h3M8 16h3M14 12h2M14 16h2M15 11v2"/>',
  dashboard: '<path d="M4 20V10M10 20V4M16 20v-7M22 20H2"/>',
  flota: '<path d="M14.5 6.5a4.5 4.5 0 0 0-6 5.3L3 17.3 6.7 21l5.5-5.5a4.5 4.5 0 0 0 5.3-6l-2.8 2.8-2.4-.6-.6-2.4z"/>',
  compras: '<path d="M6 3h12v18l-3-2-3 2-3-2-3 2z"/><path d="M9 8h6M9 12h6M9 16h3"/>',
  combustible: '<path d="M5 21V5a2 2 0 0 1 2-2h6a2 2 0 0 1 2 2v16M3 21h14M7 7h6v4H7z"/><path d="M15 9h2a2 2 0 0 1 2 2v6a1.5 1.5 0 0 0 3 0v-7l-2-2"/>',
  tarja: '<circle cx="12" cy="13" r="8"/><path d="M12 9v4l3 2M9 2h6M12 2v3"/>',
  ropa: '<path d="M8 4l4 2 4-2 4 3-2 3-2-1v12H8V9L6 10 4 7z"/>',
  pavimax: '<path d="M9 3h6l-1 3h-4zM8 6h8c3.5 3 4.5 6 4.5 9a6 6 0 0 1-6 6h-5a6 6 0 0 1-6-6c0-3 1-6 4.5-9z"/>',
  planta: '<path d="M3 21V10l5 3v-3l5 3v-3l5 3v8zM3 21h18M7 17h2M11 17h2M15 17h2"/>',
  asfalto: '<rect x="4" y="5" width="16" height="14" rx="3"/><path d="M4 12c3-2 5 2 8 0s5-2 8 0M8 19v2M16 19v2M9 2h6"/>',
  traslados: '<path d="M3 7h11v9H3zM14 10h4l3 3v3h-7"/><circle cx="7" cy="18" r="2"/><circle cx="17" cy="18" r="2"/><path d="M6 4l-2 3 2 3"/>',
  trituracion: '<path d="M12 3l8 4.5v9L12 21l-8-4.5v-9z"/><path d="M12 3v9m0 0l8-4.5M12 12l-8-4.5M12 12l3 9M12 12l-5 7"/>',
  licitaciones: '<path d="M14 3H6a1 1 0 0 0-1 1v16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V8z"/><path d="M14 3v5h5M8 12h8M8 16h5"/><circle cx="16" cy="17" r="2.5"/>',
  locales: '<path d="M4 10l1.5-5h13L20 10M4 10a2.5 2.5 0 0 0 5 0 2.5 2.5 0 0 0 5 0 2.5 2.5 0 0 0 5 0M5 10v10h14V10M10 20v-6h4v6"/>',
  autovias: '<circle cx="7" cy="16" r="4"/><path d="M11 16h9v-5h-6l-2-4H8v4M3 21h18"/>',
  expedientes: '<path d="M3 7a1 1 0 0 1 1-1h5l2 2h9a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1z"/><path d="M7 14h3l2-2 2 3 2-1h1"/>',
  demarcacion: '<rect x="3" y="4" width="13" height="5" rx="1"/><path d="M16 6.5h4v5h-8v3"/><rect x="10" y="14.5" width="4" height="6.5" rx="1"/>',
  baches: '<path d="M12 21s-6-5.5-6-11a6 6 0 0 1 12 0c0 5.5-6 11-6 11z"/><path d="M9 10l2 1 1-2 2 2 1-1"/>',
  avisos: '<path d="M3 11l18-7-7 18-2.5-7.5z"/>',
  admin: '<circle cx="12" cy="12" r="3"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3M4.9 4.9l2.1 2.1M17 17l2.1 2.1M4.9 19.1L7 17M17 7l2.1-2.1"/>',
  administracion: '<rect x="4" y="5" width="16" height="15" rx="2"/><path d="M4 10h16M8 3v4M16 3v4M9 15l2 2 4-4"/>',
  generico: '<rect x="4" y="4" width="7" height="7" rx="1.5"/><rect x="13" y="4" width="7" height="7" rx="1.5"/><rect x="4" y="13" width="7" height="7" rx="1.5"/><rect x="13" y="13" width="7" height="7" rx="1.5"/>'
};
const ICONO_POR_CODIGO = { INGECOV: 'flota', COMPRAS: 'compras', COMBUSTIBLE: 'combustible', TARJA: 'tarja', ROPA: 'ropa', PAVIMAX: 'pavimax', PAVIMAX_OP: 'planta', TRASLADOS: 'traslados', TRITURACION: 'trituracion', LICITACIONES: 'licitaciones', LOCALES_TERMINAL: 'locales', PEDIDOS_TERMINAL: 'compras', AUTOVIAS: 'autovias', ASFALTO: 'asfalto', EXPEDIENTES: 'expedientes', DASHBOARD: 'dashboard', DEMARCACION: 'demarcacion', DEMARCACION_MON: 'demarcacion', BACHES: 'baches', AVISOS: 'avisos', ADMIN: 'admin', ADMINISTRACION: 'administracion', PRESUPUESTADOR: 'presupuestador' };
const ICONO_POR_NOMBRE = [[/flota|manten/i, 'flota'], [/compra|pedido|orden/i, 'compras'], [/combust|gasoil/i, 'combustible'], [/tarja|hora/i, 'tarja'], [/ropa|indument/i, 'ropa'], [/operario|planta/i, 'planta'], [/pavimax/i, 'pavimax'], [/traslad/i, 'traslados'], [/tritur|árido/i, 'trituracion'], [/licitac/i, 'licitaciones'], [/local|alquiler/i, 'locales'], [/autov|bacheo/i, 'autovias'], [/asfalt/i, 'asfalto'], [/expedient/i, 'expedientes'], [/demarc/i, 'demarcacion'], [/bache|waze/i, 'baches']];
function claveIcono(m) {
  const cod = String(m.codigo || '').toUpperCase();
  let k = ICONO_POR_CODIGO[cod];
  if (!k) { const r = ICONO_POR_NOMBRE.find(([re]) => re.test(m.nombre || '')); k = r ? r[1] : 'generico'; }
  return k;
}
const colorDe = m => 'k-' + claveIcono(m);
function iconoDe(m) {
  const k = claveIcono(m);
  return `<svg viewBox="0 0 24 24" aria-hidden="true">${ICONOS[k]}</svg>`;
}
// Marca a la que pertenece cada sistema: define el grupo, el logo y el color.
const MARCAS = [
  { id: 'pavimax', nombre: 'PAVIMAX', logo: 'logo-pavimax.png', es: m => /^PAVIMAX/i.test(m.codigo) || /pavimax/i.test(m.nombre) },
  { id: 'terminal', nombre: 'Terminal de Tucumán', logo: 'logo-terminal.png', es: m => /TERMINAL/i.test(m.codigo) || /terminal/i.test(m.nombre) },
  { id: 'ingeco', nombre: 'INGECO', logo: 'logo.png', es: () => true }
];
const marcaDe = m => MARCAS.find(x => x.es(m));
const SALUDO = () => { const h = new Date().getHours(); return h < 12 ? 'Buen día' : h < 19 ? 'Buenas tardes' : 'Buenas noches'; };
const esCompu = () => matchMedia('(min-width: 900px)').matches;
const usoLocal = () => { try { return JSON.parse(localStorage.getItem('ingeco_uso') || '{}') || {}; } catch (e) { return {}; } };
const modulosDeInicio = () => S.perfil.modulos.filter(m => m.codigo !== 'ADMIN' && m.codigo !== 'AVISOS' && m.codigo !== 'BOT' && m.etapa !== 'desarrollo');

/** Menú de la compu: sistemas más usados en este navegador y quién está conectado. */
function pintarMenuCompu() {
  if (!S.perfil) return;
  const nombre = String(S.perfil.nombre_visible || '').trim();
  $('nav-nombre').textContent = nombre;
  $('nav-avatar').textContent = nombre.split(' ').map(x => x[0]).filter(Boolean).slice(0, 2).join('').toUpperCase();
  const usados = Tablero.masUsados(modulosDeInicio(), usoLocal(), 4);
  const abierto = S.moduloActual && S.moduloActual.codigo;
  $('nav-usados').hidden = !usados.length;
  $('nav-usados').innerHTML = '<small>Tus más usados</small>' + usados.map(m => `<button type="button" data-cod="${esc(m.codigo)}" class="${m.codigo === abierto ? 'activa' : ''}" title="${esc(m.nombre)}"><span class="ico ${colorDe(m)}">${iconoDe(m)}</span><span class="txt">${esc(m.nombre)}</span></button>`).join('');
  $('nav-usados').querySelectorAll('button').forEach(b => b.onclick = () => irA('#modulo/' + encodeURIComponent(b.dataset.cod)));
}

/** "Te está esperando": avisos para aprobar y avisos sin leer. */
function pintarEspera() {
  const filas = [], pend = S.pendAprobar || [], n = S.totalSinLeer;
  if (pend.length) filas.push(['#avisos/' + encodeURIComponent(pend[0].id), `${pend.length} aviso${pend.length > 1 ? 's' : ''} para aprobar`, `${pend[0].emisor}: ${pend[0].titulo}`]);
  if (n) { const a = (S.avisos || []).find(x => !x.leido); filas.push(['#bandeja', `${n} aviso${n > 1 ? 's' : ''} sin leer`, a ? a.titulo : 'Ver la bandeja']); }
  $('espera').innerHTML = S.avisos === null ? '<div class="skel" style="height:60px"></div>'
    : filas.length ? filas.map(([h, t, d]) => `<button type="button" class="feed-item nuevo" data-ir="${esc(h)}"><span class="pt"></span><div><b>${esc(t)}</b><small>${esc(d)}</small></div></button>`).join('')
      : '<div class="al-dia"><svg class="i" viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12l5 5L20 7"/></svg><div><b>Sin avisos nuevos</b><small>Ya leíste todo lo que llegó a la App</small></div></div>';
  $('espera').querySelectorAll('[data-ir]').forEach(b => b.onclick = () => irA(b.dataset.ir));
}

function pintarCifras() {
  if (!esCompu()) return;
  const p = S.perfil;
  Tablero.traer(p.modulos.map(m => m.codigo), p.pase).then(d => {
    if (S.perfil !== p) return;   // cambió la persona o sus permisos: ya hay otro pedido en camino
    const cs = Tablero.cifras(d.lista, d.clima, usoLocal()), abre = new Set(modulosDeInicio().filter(m => m.url).map(m => m.codigo));
    $('cifras').hidden = !cs.length;
    $('cifras').innerHTML = cs.map(c => { const adentro = `<b>${esc(c.valor)}</b><span>${esc(c.rotulo)}</span>`; return abre.has(c.sistema) ? `<button type="button" data-cod="${esc(c.sistema)}" title="Abrir ${esc(nombreModulo(c.sistema))}">${adentro}</button>` : `<div>${adentro}</div>`; }).join('');
    $('cifras').querySelectorAll('button').forEach(b => b.onclick = () => irA('#modulo/' + encodeURIComponent(b.dataset.cod)));
  });
}

function filtrarSistemas() {
  const mods = modulosDeInicio(), hallados = new Set(Tablero.filtrar(mods, $('buscar-sistema').value).map(m => m.codigo));
  $('tarjetas').querySelectorAll('.tile').forEach(t => { t.hidden = !hallados.has(t.dataset.cod); });
  $('tarjetas').querySelectorAll('.tiles').forEach(g => { const vacio = !g.querySelector('.tile:not([hidden])'); g.parentElement.hidden = vacio; });
  $('sin-resultados').hidden = !mods.length || hallados.size > 0;
}
$('buscar-sistema').oninput = filtrarSistemas;
$('buscar-sistema').onkeydown = e => {
  if (e.key === 'Escape') { e.target.value = ''; filtrarSistemas(); }
  if (e.key !== 'Enter' || !e.target.value.trim()) return;
  const t = $('tarjetas').querySelector('.tile:not([hidden])');
  if (t) { e.target.value = ''; filtrarSistemas(); t.click(); }
};
// Si la ventana pasa de angosta a ancha con el Inicio abierto, faltan las cifras.
matchMedia('(min-width: 900px)').addEventListener('change', () => { if (S.perfil && !$('v-inicio').hidden) pintarCifras(); });

function verInicio() {
  mostrarVista('inicio');
  pintarEspera();
  pintarCifras();
  const p = S.perfil;
  const nombre = String(p.nombre_visible || '').trim();
  $('saludo').textContent = SALUDO() + ', ' + nombre.split(' ')[0];
  const f = new Date().toLocaleDateString('es-AR', { weekday: 'long', day: 'numeric', month: 'long' }); $('fecha-hoy').textContent = f.charAt(0).toUpperCase() + f.slice(1);
  $('avatar').textContent = nombre.split(' ').map(x => x[0]).filter(Boolean).slice(0, 2).join('').toUpperCase();
  // Bloque "Hoy": lo que te espera
  const sinLeer = (S.avisos || []).filter(a => !a.leido).slice(0, 3);
  const n = S.totalSinLeer;
  const hoy = $('hoy');
  if (S.avisos === null) hoy.innerHTML = '<div class="skel" style="height:64px;background:rgba(255,255,255,.12)"></div>';
  else if (!n) { hoy.className = 'hoy calma'; hoy.innerHTML = '<div class="n"><svg class="i" viewBox="0 0 24 24"><path d="M5 12l5 5L20 7"/></svg></div><div class="t"><b>Estás al día</b><span>No tenés avisos sin leer</span></div>'; }
  else {
    hoy.className = 'hoy';
    hoy.innerHTML = `<div class="n">${n}</div><div class="t"><b>aviso${n > 1 ? 's' : ''} sin leer</b><span>${esc(sinLeer[0].titulo)}${n > 1 ? ' y más' : ''}</span></div>`;
    hoy.onclick = () => irA('#bandeja');
  }
  const puedeEnviar = p.modulos.some(m => m.codigo === 'AVISOS');
  $('hero-acciones').innerHTML = [
    ['#bandeja', '<path d="M6 16V11a6 6 0 1 1 12 0v5l1.5 2h-15zM10 20a2 2 0 0 0 4 0"/>', 'Bandeja', n],
    puedeEnviar ? ['#avisos', '<path d="M3 11l18-7-7 18-2.5-7.5z"/>', 'Enviar aviso', 0] : null,
    ['#ayuda', '<circle cx="12" cy="12" r="9"/><path d="M9.5 9.5a2.5 2.5 0 1 1 3.5 2.3c-.7.3-1 .9-1 1.7M12 17h.01"/>', 'Ayuda', 0]
  ].filter(Boolean).map(([h, d, t, b]) => `<button data-nav="${h}"><span class="ico"><svg viewBox="0 0 24 24">${d}</svg>${b ? `<i>${b}</i>` : ''}</span>${t}</button>`).join('');
  $('hero-acciones').querySelectorAll('button').forEach(b => b.onclick = () => irA(b.dataset.nav));
  // Últimos avisos (feed corto)
  const ult = (S.avisos || []).slice().sort((a, b) => new Date(b.fecha) - new Date(a.fecha)).slice(0, 4);
  $('ultimos-wrap').hidden = !ult.length;
  $('ultimos').innerHTML = ult.map(a => `<div class="feed-item ${a.leido ? '' : 'nuevo'}" data-id="${esc(a.id)}"><span class="pt"></span><div><b>${esc(a.titulo)}</b><small>${esc(nombreModulo(a.modulo))} · ${fechaDia(a.fecha)} ${hora(a.fecha)}</small></div></div>`).join('');
  $('ultimos').querySelectorAll('.feed-item').forEach(el => el.onclick = () => { const a = S.avisos.find(x => x.id === el.dataset.id); marcarLeido(a); if (a.url_destino) abrirDestino(a); else irA('#bandeja'); });
  // Pendientes de aprobación (solo aprobadores)
  const pend = $('pend-aprobar');
  const esAprobador = p.es_admin || p.modulos.some(m => m.codigo === 'AVISOS' && String(m.rol).toUpperCase() === 'APROBADOR');
  pend.hidden = true;
  if (esAprobador) api('com_listar', {}, { silencioso: true }).then(r => {
    if (!r.ok) return;
    S.pendAprobar = r.pendientes; pintarEspera();
    if (!r.pendientes.length) return;
    pend.hidden = false;
    pend.innerHTML = `<svg class="i" viewBox="0 0 24 24"><path d="M4 20h4l10-10-4-4L4 16zM13 7l4 4"/></svg><div><b>${r.pendientes.length} aviso${r.pendientes.length > 1 ? 's' : ''} para aprobar</b><br><small>${esc(r.pendientes[0].emisor)}: ${esc(r.pendientes[0].titulo)}</small></div><span style="margin-left:auto;font-size:1.3rem;opacity:.6">›</span>`;
    pend.onclick = () => irA('#avisos/' + encodeURIComponent(r.pendientes[0].id));
  });
  // Las apps en desarrollo no van en Inicio: viven en su pestaña hasta que pasan a oficial.
  const mods = modulosDeInicio();
  const grupos = [MARCAS[2], MARCAS[0], MARCAS[1]].map(mk => ({ mk, mods: mods.filter(m => marcaDe(m) === mk) })).filter(g => g.mods.length);
  $('tarjetas').innerHTML = grupos.map(g => `
    <div class="grupo"><div class="marca ${g.mk.id}"><img src="${g.mk.logo}" alt="${esc(g.mk.nombre)}"></div>
    <div class="tiles ${g.mk.id}">${g.mods.map(m => `
      <button class="tile" data-cod="${esc(m.codigo)}" title="${esc(m.descripcion_corta || '')}">
        <span class="ico ${colorDe(m)}">${iconoDe(m)}${S.sinLeer[m.codigo] ? `<i class="badge">${S.sinLeer[m.codigo]}</i>` : ''}</span>
        <span class="lbl">${esc(m.nombre)}</span>
      </button>`).join('')}</div></div>`).join('');
  $('sin-modulos').hidden = mods.length > 0 || p.es_admin;
  filtrarSistemas();
  $('tarjetas').querySelectorAll('.tile').forEach(t => t.onclick = () => {
    vibrar();
    const m = p.modulos.find(x => x.codigo === t.dataset.cod);
    if (m.codigo === 'ADMIN') return irA('#admin');
    if (m.codigo === 'AVISOS') return irA('#avisos');
    if (m.tipo === 'interno') return irA(m.url || '#inicio');
    irA('#modulo/' + encodeURIComponent(m.codigo));
  });
  $('banner-instalar').hidden = !(S.instalarEvt || esIosSinInstalar()) || localStorage.getItem('ingeco_instalar_cerrado') === '1';
  if (esIosSinInstalar()) { $('instalar-texto').textContent = 'En iPhone: tocá Compartir y después "Agregar a inicio".'; $('btn-instalar').hidden = true; }
}

// ───────────────────────── En desarrollo (solo quien desarrolla) ─────────────────────────
// Las apps con etapa "desarrollo" las ve solo perfil.desarrollador (lo decide el servidor) y se abren como
// cualquier módulo. "Pasar a oficial" les saca la etapa: pasan a Inicio para quien tenga el tilde en Admin.
const SVG_I = d => `<svg class="i" viewBox="0 0 24 24">${d}</svg>`;
function hostDe(url) { try { return new URL(url).host; } catch (e) { return url || 'sin dirección'; } }
function verDesarrollo() {
  mostrarVista('desarrollo');
  const devs = S.perfil.modulos.filter(m => m.etapa === 'desarrollo');
  $('dev-vacio').hidden = devs.length > 0;
  $('dev-lista').innerHTML = devs.map(m => `
    <div class="dev-app" data-cod="${esc(m.codigo)}">
      <button class="cab" data-abrir type="button">
        <span class="ico ${colorDe(m)}">${iconoDe(m)}</span>
        <span class="txt"><b>${esc(m.nombre)}</b><small>${esc(m.descripcion_corta || hostDe(m.url))}</small><span class="dev-chip">En desarrollo</span></span>
      </button>
      <div class="acciones">
        <button class="primario abrir" data-abrir type="button">${SVG_I('<path d="M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5"/>')}Abrir</button>
        <button class="secundario" data-oficial type="button">${SVG_I('<path d="M5 12l5 5L20 7"/>')}Pasar a oficial</button>
        <button class="secundario" data-sacar type="button">${SVG_I('<path d="M6 6l12 12M18 6L6 18"/>')}Sacar</button>
      </div>
    </div>`).join('');
  $('dev-lista').querySelectorAll('.dev-app').forEach(el => {
    const m = devs.find(x => x.codigo === el.dataset.cod);
    el.querySelectorAll('[data-abrir]').forEach(b => b.onclick = () => { vibrar(); irA('#modulo/' + encodeURIComponent(m.codigo)); });
    el.querySelector('[data-oficial]').onclick = async () => {
      if (!await confirmar('Pasar a oficial', `${m.nombre} sale de "En desarrollo" y aparece en Inicio. Vos la seguís viendo; al resto le das acceso con el tilde en Admin → Personas.`, 'Pasar a oficial')) return;
      const r = await api('dev_oficial', { codigo: m.codigo }); if (!r.ok) return toast(r.error, 'mal');
      toast(m.nombre + ' ya es oficial', 'ok'); await refrescar(true); verDesarrollo();
    };
    el.querySelector('[data-sacar]').onclick = async () => {
      if (!await confirmar('Sacar de En desarrollo', `${m.nombre} deja de aparecer acá. No se borra nada: la podés volver a sumar con la misma dirección.`, 'Sacar')) return;
      const r = await api('dev_sacar', { codigo: m.codigo }); if (!r.ok) return toast(r.error, 'mal');
      toast('Listo', 'ok'); await refrescar(true); verDesarrollo();
    };
  });
}
$('btn-dev-sumar').onclick = () => modal(`<h3>Sumar una app en desarrollo</h3><form id="f-dev" class="form">
    <label class="campo"><span>Nombre</span><input id="d-nombre" required placeholder="Ej.: Administración INGECO"></label>
    <label class="campo"><span>Dirección de la app</span><input id="d-url" type="url" inputmode="url" required placeholder="https://…"></label>
    <label class="campo"><span>Para qué sirve (opcional)</span><input id="d-desc"></label>
    <label class="campo"><span>Cómo se abre</span><select id="d-tipo"><option value="iframe">Dentro de la App</option><option value="link">En una pestaña aparte (si dentro no carga)</option></select></label>
    <div class="modal-acciones"><button type="button" class="secundario" id="d-cancelar">Cancelar</button><button type="submit" class="primario">Sumar</button></div></form>`,
  c => {
    c.querySelector('#d-cancelar').onclick = cerrarModal;
    c.querySelector('#f-dev').onsubmit = async e => {
      e.preventDefault();
      const r = await api('dev_sumar', { nombre: c.querySelector('#d-nombre').value, url: c.querySelector('#d-url').value.trim(), descripcion_corta: c.querySelector('#d-desc').value, tipo: c.querySelector('#d-tipo').value });
      if (!r.ok) return toast(r.error, 'mal');
      cerrarModal(); toast('App sumada a En desarrollo', 'ok'); await refrescar(true); verDesarrollo();
    };
  });

// ───────────────────────── Módulo ─────────────────────────
function conExtra(url, extra) {
  if (!extra) return url;
  try { const u = new URL(url, location.href); new URLSearchParams(extra).forEach((v, k) => u.searchParams.set(k, v)); return u.toString(); }
  catch (e) { return url + (url.includes('?') ? '&' : '?') + extra; }
}
function urlConTicket(url, ticket) {
  try { const u = new URL(url, location.href); u.searchParams.set('tk', ticket); return u.toString(); }
  catch (e) { return url + (url.includes('?') ? '&' : '?') + 'tk=' + encodeURIComponent(ticket); }
}
// Pase firmado (17-nov-2026): la identidad de la persona firmada por el backend, que guard.js verifica en
// el navegador sin consultar a nadie. Va al final del hash para que no quede en registros de servidores;
// guard.js lo saca de la URL apenas carga. Solo para los sistemas estáticos (los que incluyen guard.js).
const PASE_MARGEN_MS = 4 * 3600 * 1000;   // con menos de 4 h de vida no se usa: se espera el perfil nuevo
function paseSirve(m) {
  if (!S.perfil.pase || S.perfil.pase_exp - Date.now() < PASE_MARGEN_MS) return false;
  try {
    const h = new URL(m.url, location.href).hostname;
    if (h === 'localhost' || h === '127.0.0.1') return true;
    return h !== 'compras.ingecosa.com.ar' && (/\.ingecosa\.com\.ar$/.test(h) || /\.github\.io$/.test(h));
  } catch (e) { return false; }
}
function urlConPase(url, pase) {
  try { const u = new URL(url, location.href); u.hash = u.hash && u.hash !== '#' ? u.hash + '~ig=' + pase : 'ig=' + pase; return u.toString(); }
  catch (e) { return url; }
}
// Tickets precargados para los sistemas más usados: abrirlos no espera los ~3 s del backend.
// El backend los acepta 5 minutos; acá se usan hasta los 4.
const TK_VIDA_MS = 4 * 60 * 1000;
const tkPool = {};
function contarUso(cod) {
  try { const u = JSON.parse(localStorage.getItem('ingeco_uso') || '{}'); u[cod] = (u[cod] || 0) + 1; localStorage.setItem('ingeco_uso', JSON.stringify(u)); } catch (e) { }
}
// Cada apertura queda registrada en el servidor (hoja ENTRADAS) para saber cuánto se usa cada sistema.
// No se espera la respuesta: si falla, el sistema abre igual.
function registrarEntrada(cod, origen) {
  if (S.token) api('entrada', { modulo: cod, origen, dispositivo: dispositivo() }, { silencioso: true });
}
function modulosFrecuentes() {
  let u = {}; try { u = JSON.parse(localStorage.getItem('ingeco_uso') || '{}'); } catch (e) { }
  return ((S.perfil && S.perfil.modulos) || []).filter(m => m.url && u[m.codigo]).sort((a, b) => u[b.codigo] - u[a.codigo]).slice(0, 3).map(m => m.codigo);
}
function precargarTickets() {
  // Con el backend nuevo los tickets llegan dentro de `perfil` (cada 3 min): no hace falta pedirlos aparte.
  if (!S.token || document.visibilityState !== 'visible' || S.ticketsEnPerfil) return;
  modulosFrecuentes().forEach(async cod => {
    const p = tkPool[cod];
    if (p && (p.pendiente || Date.now() - p.t < TK_VIDA_MS)) return;
    tkPool[cod] = { pendiente: true };
    const r = await api('ticket', { modulo: cod }, { silencioso: true });
    if (r.ok) tkPool[cod] = { tk: r.ticket, t: Date.now() }; else delete tkPool[cod];
  });
}
/** Ticket ya precargado y todavía vigente (se gasta al usarlo), o null. No espera al servidor. */
function ticketListo(codigo) {
  const p = tkPool[codigo];
  if (!(p && p.tk && Date.now() - p.t < TK_VIDA_MS)) return null;
  delete tkPool[codigo]; setTimeout(reponerTickets, 1500);
  return p.tk;
}
/** Después de gastar un ticket, trae otra tanda para que la próxima apertura tampoco espere. */
function reponerTickets() {
  if (!S.ticketsEnPerfil) return precargarTickets();
  if (!S.token || document.visibilityState !== 'visible') return;
  api('perfil', {}, { silencioso: true }).then(p => { if (p.ok) guardarPerfil(p); });
}
/** Pide un ticket de un solo uso para abrir el módulo. Un link copiado no sirve fuera de la app. */
async function ticketPara(codigo) {
  const listo = ticketListo(codigo);
  if (listo) return listo;
  const r = await api('ticket', { modulo: codigo });
  if (!r.ok) { toast(r.error || 'No se pudo abrir', 'mal'); return null; }
  return r.ticket;
}
/** `extra` = parámetros que el link profundo le pasa al módulo ("aprobar=1234,1240"). */
async function abrirModulo(codigo, extra) {
  const m = S.perfil.modulos.find(x => x.codigo === codigo);
  if (!m) { toast('No tenés acceso a ese módulo. Pedíselo a Marcos.', 'mal'); return irA('#inicio'); }
  if (!m.url) { toast('Ese módulo todavía no está conectado.', 'mal'); return irA('#inicio'); }
  contarUso(m.codigo);
  registrarEntrada(m.codigo, extra ? 'link' : 'inicio');
  // Con pase firmado el sistema abre sin esperar al servidor. El ticket precargado, si hay, va también
  // (lo usan Compras, Ropa y cualquier sistema que todavía tenga el guard.js anterior).
  const pase = paseSirve(m) ? S.perfil.pase : '';
  let tk = ticketListo(m.codigo);
  if (!tk && !pase) { tk = await ticketPara(m.codigo); if (!tk) return irA('#inicio'); }
  const urlConToken = u => { let x = conExtra(u, extra); if (tk) x = urlConTicket(x, tk); return pase ? urlConPase(x, pase) : x; };
  // Las web apps de Apps Script no se dejan embeber cuando el usuario está logueado en Workspace
  // (Google las redirige a /a/macros/<dominio>/ con X-Frame-Options SAMEORIGIN): siempre pestaña completa.
  if (m.tipo === 'link' || /script\.google\.com/.test(m.url)) {
    // Pestaña aparte (en la app instalada abre encima): al cerrarla se vuelve a la app tal cual estaba.
    history.replaceState(null, '', '#inicio');
    if (!window.open(urlConToken(m.url), '_blank')) location.href = urlConToken(m.url);
    return enrutar();
  }
  S.moduloActual = m;
  mostrarVista('modulo');
  $('barra-titulo').textContent = m.nombre;
  $('btn-consultar').hidden = !m.responsable_celular;
  const f = $('modulo-frame');
  $('progreso').className = 'progreso activo';
  f.src = urlConToken(m.url);
  f.onload = () => { $('progreso').className = 'progreso listo'; setTimeout(() => { $('progreso').className = 'progreso'; }, 700); };
  // Los avisos de este módulo se consideran vistos al abrirlo.
  if (S.sinLeer[m.codigo]) { const ids = S.avisos.filter(a => a.modulo === m.codigo && !a.leido).map(a => a.id); api('marcar_leido', { ids }, { silencioso: true }).then(() => refrescar(true)); }
}
$('btn-consultar').onclick = () => {
  const m = S.moduloActual; if (!m || !m.responsable_celular) return;
  const txt = `Hola, soy ${S.perfil.nombre_visible}. Tengo una consulta sobre ${m.nombre}: `;
  window.open('https://wa.me/' + m.responsable_celular.replace(/\D/g, '') + '?text=' + encodeURIComponent(txt), '_blank');
};
// Mensajes desde el iframe: pedir token, pedir ayuda, mostrar toast
window.addEventListener('message', e => {
  const d = e.data || {};
  if (d.tipo === 'ingeco_pedir_ticket' && S.moduloActual) ticketPara(S.moduloActual.codigo).then(tk => { if (tk) e.source.postMessage({ tipo: 'ingeco_ticket', ticket: tk, modulo: S.moduloActual.codigo }, '*'); });
  if (d.tipo === 'ingeco_ayuda') { if (window.IngeBot && S.perfil && S.perfil.bot && S.perfil.bot.habilitado) IngeBot.abrir(S.moduloActual ? S.moduloActual.codigo : ''); else irA('#ayuda/' + encodeURIComponent(S.moduloActual ? S.moduloActual.codigo : '')); }
  if (d.tipo === 'ingeco_toast') toast(String(d.texto || ''), d.clase || '');
  if (d.tipo === 'ingeco_volver') irA('#inicio');
});

// ───────────────────────── Bandeja ─────────────────────────
function fechaDia(f) {
  const d = new Date(f), hoy = new Date(); const ayer = new Date(hoy); ayer.setDate(hoy.getDate() - 1);
  const mismo = (a, b) => a.toDateString() === b.toDateString();
  if (mismo(d, hoy)) return 'Hoy'; if (mismo(d, ayer)) return 'Ayer';
  return d.toLocaleDateString('es-AR', { weekday: 'long', day: 'numeric', month: 'short' });
}
const hora = f => new Date(f).toLocaleTimeString('es-AR', { hour: '2-digit', minute: '2-digit' });

let filtroBandeja = '';
function verBandeja() {
  mostrarVista('bandeja');
  if (S.avisos === null) { $('bandeja-lista').innerHTML = '<div class="skel" style="height:84px"></div><div class="skel" style="height:84px;margin-top:10px"></div><div class="skel" style="height:84px;margin-top:10px"></div>'; $('bandeja-chips').innerHTML = ''; return; }
  const modulos = [...new Set(S.avisos.map(a => a.modulo))];
  const chips = [['', 'Todos'], ['__nuevos', 'Sin leer' + (S.totalSinLeer ? ' (' + S.totalSinLeer + ')' : '')]].concat(modulos.length > 1 ? modulos.map(m => [m, nombreModulo(m)]) : []);
  $('bandeja-chips').innerHTML = chips.map(([v, t]) => `<button data-f="${esc(v)}" class="${v === filtroBandeja ? 'activa' : ''}">${esc(t)}</button>`).join('');
  $('bandeja-chips').querySelectorAll('button').forEach(b => b.onclick = () => { filtroBandeja = b.dataset.f; verBandeja(); });
  const lista = S.avisos.filter(a => filtroBandeja === '__nuevos' ? !a.leido : (!filtroBandeja || a.modulo === filtroBandeja))
    .sort((a, b) => (a.leido - b.leido) || (new Date(b.fecha) - new Date(a.fecha)));
  $('bandeja-vacia').hidden = lista.length > 0;
  $('btn-todo-leido').hidden = !S.totalSinLeer;
  let html = '', dia = '';
  lista.forEach(a => {
    const d = (a.leido ? 'Leídos · ' : '') + fechaDia(a.fecha);
    if (d !== dia) { dia = d; html += `<div class="dia">${esc(d)}</div>`; }
    const m = S.perfil.modulos.find(x => x.codigo === a.modulo);
    html += `<div class="aviso ${a.leido ? '' : 'nuevo'} ${a.prioridad === 'critica' ? 'critico' : ''}" data-id="${esc(a.id)}">
      <div class="cuerpo">
        <div class="titulo">${esc(a.titulo)}</div>
        <div class="texto">${esc(a.cuerpo)}</div>
        <div class="meta"><span class="mod">${esc(nombreModulo(a.modulo))}</span>${hora(a.fecha)}</div>
      </div>
      <div class="acciones">
        ${a.url_destino ? `<button data-abrir="${esc(a.id)}" aria-label="Abrir"><svg class="i" viewBox="0 0 24 24"><path d="M7 17L17 7M9 7h8v8"/></svg></button>` : ''}
        ${m && m.responsable_celular ? `<button data-wa="${esc(a.id)}" aria-label="Consultar por WhatsApp"><svg class="i" viewBox="0 0 24 24"><path d="M21 12a8 8 0 0 1-11.6 7.2L4 21l1.8-5.4A8 8 0 1 1 21 12z"/></svg></button>` : ''}
      </div></div>`;
  });
  $('bandeja-lista').innerHTML = html;
  $('bandeja-lista').querySelectorAll('.aviso').forEach(el => {
    el.onclick = e => {
      const a = S.avisos.find(x => x.id === el.dataset.id);
      if (e.target.dataset.wa) {
        const m = S.perfil.modulos.find(x => x.codigo === a.modulo);
        window.open('https://wa.me/' + m.responsable_celular.replace(/\D/g, '') + '?text=' + encodeURIComponent(`Hola, soy ${S.perfil.nombre_visible}. Consulta sobre el aviso "${a.titulo}": `), '_blank');
        return;
      }
      marcarLeido(a);
      if (a.url_destino) abrirDestino(a);
    };
  });
}
function nombreModulo(cod) { const m = S.perfil.modulos.find(x => x.codigo === cod); return m ? m.nombre : cod; }
async function marcarLeido(a) {
  if (a.leido) return;
  a.leido = true; S.totalSinLeer = Math.max(0, S.totalSinLeer - 1); S.sinLeer[a.modulo] = Math.max(0, (S.sinLeer[a.modulo] || 1) - 1);
  pintarCampana();
  await api('marcar_leido', { id: a.id }, { silencioso: true });
}
async function abrirDestino(a) {
  const u = String(a.url_destino);
  if (u.startsWith('#')) return irA(u);
  const m = S.perfil.modulos.find(x => x.codigo === a.modulo);
  if (!m) { window.open(u, '_blank'); return; }
  registrarEntrada(m.codigo, 'aviso');
  const tk = await ticketPara(m.codigo); if (!tk) return;
  const urlConToken = x => urlConTicket(x, tk);
  if (m.tipo !== 'link' && !/script\.google\.com/.test(u)) {
    // Abrir el módulo embebido en la URL exacta del ítem.
    S.moduloActual = m; mostrarVista('modulo'); $('barra-titulo').textContent = m.nombre; $('btn-consultar').hidden = !m.responsable_celular;
    $('modulo-frame').src = urlConToken(u); location.hash = '#modulo/' + encodeURIComponent(m.codigo);
  } else location.href = urlConToken(u);
}
$('btn-todo-leido').onclick = async () => {
  (S.avisos || []).forEach(a => { a.leido = true; }); S.totalSinLeer = 0; S.sinLeer = {};
  pintarCampana(); verBandeja(); toast('Listo', 'ok');
  const r = await api('marcar_leido', { todos: true }, { silencioso: true });
  if (!r.ok) { toast(r.error, 'mal'); refrescar(true); }
};

// ───────────────────────── Ayuda (bot) ─────────────────────────
function formatoGuia(t) {
  // Texto plano con `código` → <code>, y URLs → links.
  return esc(t).replace(/`([^`]+)`/g, '<code>$1</code>').replace(/(https?:\/\/[^\s<]+)/g, '<a href="$1" target="_blank" rel="noopener">$1</a>');
}
const GUIA_INSTALAR = `<div class="guia-mod">La app en el celular</div>
<details class="guia" id="guia-instalar"><summary>Instalar INGECO como app (Android e iPhone)</summary><div class="cuerpo">INGECO es una app web: no se baja de Play Store ni de App Store, se instala desde el navegador en un minuto y después se abre con su ícono, a pantalla completa y con avisos.

<b>Android (Chrome)</b>
1. Abrí <a href="https://app.ingecosa.com.ar/" target="_blank" rel="noopener">app.ingecosa.com.ar</a> en Chrome.
2. Si aparece el cartel "Agregá INGECO a la pantalla de inicio", tocá <b>Instalar</b> y listo.
3. Si no aparece: tocá los tres puntos ⋮ (arriba a la derecha) → <b>"Agregar a pantalla principal"</b> o <b>"Instalar app"</b> → <b>Instalar</b>.
4. El ícono de INGECO queda junto a las demás apps. Abrila siempre desde ahí.

<b>iPhone / iPad (Safari)</b>
1. Abrí la misma dirección en <b>Safari</b> (en iPhone solo funciona desde Safari, no desde Chrome ni desde un link de WhatsApp).
2. Tocá el botón <b>Compartir</b> (el cuadrado con la flecha hacia arriba, abajo en el centro).
3. Deslizá la lista y tocá <b>"Agregar a inicio"</b> (o "Agregar a pantalla de inicio").
4. Tocá <b>Agregar</b> arriba a la derecha. El ícono queda en la pantalla de inicio.
5. Entrá una vez desde el ícono e iniciá sesión con tu cuenta de INGECO; a partir de ahí queda logueada.

<b>Si algo no sale</b>
• Si el link se abrió desde WhatsApp o Instagram, tocá "Abrir en el navegador" primero.
• Si ya la tenías instalada y se ve vieja, cerrala del todo y volvé a abrirla: se actualiza sola.
• Los avisos push se activan desde la app, con el botón "Activar avisos" de la pantalla de inicio.</div></details>`;
async function verGuias(moduloCtx) {
  const g = $('guias');
  g.innerHTML = '<div class="skel" style="height:56px"></div><div class="skel" style="height:56px;margin-top:10px"></div>';
  const r = await api('instructivos_mios', {}, { silencioso: true });
  if (!r.ok) { g.innerHTML = GUIA_INSTALAR + '<p class="vacio">No se pudieron cargar las guías.</p>'; return; }
  const porMod = {}; r.items.forEach(i => { (porMod[i.modulo] = porMod[i.modulo] || { nombre: i.modulo_nombre, items: [] }).items.push(i); });
  const orden = (moduloCtx ? [moduloCtx.toUpperCase()] : []).concat(r.orden.filter(m => m !== (moduloCtx || '').toUpperCase()));
  g.innerHTML = GUIA_INSTALAR + (orden.filter(m => porMod[m]).map(m => `<div class="guia-mod">${esc(porMod[m].nombre)}</div>` +
    porMod[m].items.map((i, k) => `<details class="guia" ${moduloCtx && m === moduloCtx.toUpperCase() && k === 0 ? 'open' : ''}><summary>${esc(i.seccion || 'Instructivo')}</summary><div class="cuerpo">${formatoGuia(i.texto)}</div></details>`).join('')).join('')
    || '<p class="vacio"><span class="big">📘</span>Todavía no hay guías cargadas para tus sistemas.</p>');
  if (location.hash.indexOf('instalar') >= 0) { const d = $('guia-instalar'); if (d) { d.open = true; d.scrollIntoView(); } }
}
async function verAyuda(moduloCtx) {
  mostrarVista('ayuda');
  const hab = !!(S.perfil && S.perfil.bot && S.perfil.bot.habilitado);
  $('btn-preguntar-ingebot').hidden = !hab;
  $('btn-preguntar-ingebot').onclick = () => { if (window.IngeBot) IngeBot.abrir(moduloCtx || ''); };
  $('btn-mostrar-ingebot').hidden = !(hab && localStorage.getItem('ingebot_oculto'));
  $('btn-mostrar-ingebot').onclick = () => { if (window.IngeBot) IngeBot.mostrar(); $('btn-mostrar-ingebot').hidden = true; };
  verGuias(moduloCtx);
}

// ───────────────────────── Push ─────────────────────────
function b64aUint8(b64) {
  const pad = '='.repeat((4 - b64.length % 4) % 4);
  const raw = atob((b64 + pad).replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from([...raw].map(c => c.charCodeAt(0)));
}
async function gestionarPush() {
  if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) return;
  const perm = Notification.permission;
  $('banner-push').hidden = perm === 'granted' || localStorage.getItem('ingeco_push_no') === '1';
  $('campana-punto').hidden = perm === 'granted';
  if (perm === 'granted') await suscribirPush();
}
async function suscribirPush() {
  try {
    const reg = await navigator.serviceWorker.ready;
    let sub = await reg.pushManager.getSubscription();
    if (!sub) {
      const v = await api('vapid', {}, { silencioso: true });
      if (!v.ok || !v.clave) return;
      sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64aUint8(v.clave) });
    }
    const r = await api('suscribir_push', { suscripcion: sub.toJSON(), dispositivo: dispositivo() }, { silencioso: true });
    if (r.ok) { $('banner-push').hidden = true; $('campana-punto').hidden = true; }
  } catch (e) { console.warn('push', e); }
}
async function desuscribirPush() {
  try {
    const reg = await navigator.serviceWorker.ready;
    const sub = await reg.pushManager.getSubscription();
    if (sub) { await api('desuscribir_push', { endpoint: sub.endpoint }, { silencioso: true }); await sub.unsubscribe(); }
  } catch (e) { }
}
$('btn-activar-push').onclick = async () => {
  const p = await Notification.requestPermission();
  if (p === 'granted') { await suscribirPush(); toast('Avisos activados', 'ok'); }
  else { localStorage.setItem('ingeco_push_no', '1'); $('banner-push').hidden = true; toast('Podés activarlos después desde la campana.'); }
};
document.querySelector('#nav [data-nav="#bandeja"]').addEventListener('click', () => { if ('Notification' in window && Notification.permission !== 'granted' && !$('campana-punto').hidden && !$('banner-push').hidden) $('btn-activar-push').click(); });

// ───────────────────────── Instalación PWA ─────────────────────────
function esIosSinInstalar() { return /iphone|ipad|ipod/i.test(navigator.userAgent) && !window.navigator.standalone; }
window.addEventListener('beforeinstallprompt', e => { e.preventDefault(); S.instalarEvt = e; if (!$('v-inicio').hidden) verInicio(); });
$('btn-instalar').onclick = async () => { if (!S.instalarEvt) return; S.instalarEvt.prompt(); await S.instalarEvt.userChoice; S.instalarEvt = null; $('banner-instalar').hidden = true; };
$('btn-cerrar-instalar').onclick = () => { localStorage.setItem('ingeco_instalar_cerrado', '1'); $('banner-instalar').hidden = true; };

// ───────────────────────── ADMIN ─────────────────────────
async function verAdmin() {
  mostrarVista('admin');
  const r = await api('admin_usuarios');
  if (!r.ok) return toast(r.error, 'mal');
  S.admin.usuarios = r.usuarios; S.admin.modulos = r.modulos; S.admin.sectores = r.sectores; S.admin.areas = r.areas || []; S.admin.obras = r.obras || [];
  const d = r.diagnostico;
  $('admin-diag').hidden = d.ok;
  if (!d.ok) $('admin-diag').innerHTML = '<b>Revisar la planilla:</b> ' + d.problemas.map(p => esc(p.hoja + ': ' + p.problema)).join(' · ');
  pintarTabAdmin();
}
document.querySelectorAll('.tabs button').forEach(b => b.onclick = () => { S.admin.tab = b.dataset.tab; pintarTabAdmin(); });
function pintarTabAdmin() {
  document.querySelectorAll('.tabs button').forEach(b => b.classList.toggle('activa', b.dataset.tab === S.admin.tab));
  ['personas', 'modulos', 'instructivos', 'areas', 'bot', 'uso', 'aviso'].forEach(t => $('tab-' + t).hidden = t !== S.admin.tab);
  ({ personas: pintarGrilla, modulos: pintarModulosAdmin, instructivos: pintarInstructivos, areas: pintarAreas, bot: pintarBot, uso: pintarUso, aviso: pintarFormAviso })[S.admin.tab]();
}

// — Personas: grilla legajo × módulo —
function pintarGrilla() {
  const q = $('admin-buscar').value.trim().toLowerCase();
  const mods = S.admin.modulos;
  const us = S.admin.usuarios.filter(u => !q || String(u.nombre_visible).toLowerCase().includes(q) || String(u.sector).toLowerCase().includes(q));
  $('admin-grilla').innerHTML = `<table class="grilla"><thead><tr><th>Persona</th>${mods.map(m => `<th title="${esc(m.nombre)}">${esc(m.icono)}<br>${esc(m.codigo)}</th>`).join('')}</tr></thead><tbody>
    ${us.map(u => `<tr class="${u.activo ? '' : 'inactivo'}"><td><button class="nombre-btn" data-ficha="${esc(u.legajo)}">${esc(u.nombre_visible)}</button><br><small>${u.tipo === 'lector' ? '🔗 ' : ''}${esc((u.areas || []).join(', ') || u.sector || '')}${u.ultimo_ingreso ? '' : ' · nunca entró'}</small></td>
      ${mods.map(m => { const p = u.modulos.find(x => x.modulo === m.codigo); return `<td><input type="checkbox" data-legajo="${esc(u.legajo)}" data-mod="${esc(m.codigo)}" ${p ? 'checked' : ''} ${u.activo ? '' : 'disabled'} title="${p ? esc(p.rol) : ''}"></td>`; }).join('')}</tr>`).join('')}
  </tbody></table>`;
  $('admin-grilla').querySelectorAll('input[type=checkbox]').forEach(c => c.onchange = async () => {
    c.disabled = true;
    const r = await api('admin_set_permiso', { legajo: c.dataset.legajo, modulo: c.dataset.mod, activo: c.checked }, { silencioso: true });
    c.disabled = false;
    if (!r.ok) { c.checked = !c.checked; toast(r.error, 'mal'); return; }
    const u = S.admin.usuarios.find(x => String(x.legajo) === c.dataset.legajo);
    if (c.checked) u.modulos.push({ modulo: c.dataset.mod, rol: 'USUARIO' }); else u.modulos = u.modulos.filter(x => x.modulo !== c.dataset.mod);
    toast('Guardado', 'ok');
  });
  $('admin-grilla').querySelectorAll('[data-ficha]').forEach(b => b.onclick = () => verFicha(b.dataset.ficha));
}
$('admin-buscar').oninput = pintarGrilla;

function selectSector(id, valor) {
  return `<select id="${id}"><option value="">Sin sector</option>${S.admin.sectores.map(s => `<option ${s === valor ? 'selected' : ''}>${esc(s)}</option>`).join('')}<option value="__nuevo">+ Otro sector…</option></select>`;
}
function conSectorNuevo(c, id) {
  const sel = c.querySelector('#' + id);
  sel.onchange = () => { if (sel.value === '__nuevo') { const n = prompt('Nombre del sector'); if (n) { sel.add(new Option(n, n, true, true)); } else sel.value = ''; } };
}

$('btn-nueva-persona').onclick = () => {
  modal(`<h3>Nueva persona</h3><form id="f-alta" class="form">
    <label class="campo"><span>Nombre y apellido</span><input id="a-nombre" required autocapitalize="words"></label>
    <label class="campo"><span>Email de INGECO</span><input id="a-email" type="email" required placeholder="nombre@grupoingeco.com.ar" autocapitalize="none"></label>
    <label class="campo"><span>Sector</span>${selectSector('a-sector')}</label>
    <label class="campo"><span>Celular (con característica, sin 0 ni 15)</span><input id="a-celular" type="tel" inputmode="numeric" placeholder="3815551234"></label>
    <div class="campo"><span>Áreas</span><div class="chips" id="a-areas">${chipsAreas([])}</div></div>
    <label class="campo"><span>Obra actual</span>${selectObra('a-obra', '')}</label>
    <div class="campo"><span>Módulos</span><div class="chips">${S.admin.modulos.map(m => `<label><input type="checkbox" value="${esc(m.codigo)}">${esc(m.icono)} ${esc(m.nombre)}</label>`).join('')}</div></div>
    <div class="modal-acciones"><button type="button" class="secundario" id="a-cancelar">Cancelar</button><button type="submit" class="primario">Crear acceso</button></div></form>`,
    c => {
      conSectorNuevo(c, 'a-sector');
      c.querySelector('#a-cancelar').onclick = cerrarModal;
      c.querySelector('#f-alta').onsubmit = async e => {
        e.preventDefault();
        const r = await api('admin_alta', {
          nombre: c.querySelector('#a-nombre').value, email: c.querySelector('#a-email').value, sector: c.querySelector('#a-sector').value,
          celular: c.querySelector('#a-celular').value, modulos: [...c.querySelectorAll('.chips:not(#a-areas) input:checked')].map(i => i.value),
          areas: [...c.querySelectorAll('#a-areas input:checked')].map(i => i.value), obra: c.querySelector('#a-obra').value
        });
        if (!r.ok) return toast(r.error, 'mal');
        mostrarAcceso(r.nombre_visible, r.email, r.wa_link);
        verAdmin();
      };
    });
};
function mostrarAcceso(nombre, email, waLink) {
  modal(`<h3>Acceso creado para ${esc(nombre)}</h3><p>Entra con su cuenta de Google <b>${esc(email)}</b>. No hace falta PIN ni contraseña nueva.</p>
    <div class="modal-acciones">${waLink ? `<a class="primario" style="display:flex;align-items:center;justify-content:center;text-decoration:none" href="${esc(waLink)}" target="_blank" rel="noopener">Enviar acceso por WhatsApp</a>` : ''}<button class="secundario" id="p-cerrar">Cerrar</button></div>`,
    c => c.querySelector('#p-cerrar').onclick = cerrarModal);
}

async function verFicha(legajo) {
  const r = await api('admin_ficha', { legajo });
  if (!r.ok) return toast(r.error, 'mal');
  const u = r.usuario;
  modal(`<h3>${esc(u.nombre_visible)}</h3><p class="sub">Legajo ${esc(u.legajo)} · alta ${u.fecha_alta ? new Date(u.fecha_alta).toLocaleDateString('es-AR') : ''}${u.ultimo_ingreso ? ' · último ingreso ' + new Date(u.ultimo_ingreso).toLocaleDateString('es-AR') : ' · nunca entró'} ${u.activo ? '' : '· <b>DADO DE BAJA</b>'}</p>
    <form id="f-ficha" class="form">
      <label class="campo"><span>Sector</span>${selectSector('f-sector', u.sector)}</label>
      <label class="campo"><span>Celular</span><input id="f-celular" type="tel" inputmode="numeric" value="${esc(u.celular)}"></label>
      ${u.tipo === 'lector' ? '' : `<label class="campo"><span>Email de INGECO</span><input id="f-email" type="email" value="${esc(u.email || '')}" autocapitalize="none"></label>`}
      <div class="campo"><span>Áreas</span><div class="chips" id="f-areas">${chipsAreas(u.areas || [])}</div></div>
      <label class="campo"><span>Obra actual</span>${selectObra('f-obra', u.obra || '')}</label>
      ${u.tipo === 'lector' ? '' : `<label class="campo"><span>Rol para enviar avisos</span><select id="f-rol-avisos"><option value="">No envía</option><option value="EMISOR" ${u.rol_avisos === 'EMISOR' ? 'selected' : ''}>Emisor (sus áreas)</option><option value="EMISOR_GLOBAL" ${u.rol_avisos === 'EMISOR_GLOBAL' ? 'selected' : ''}>Emisor global (toda la empresa)</option><option value="APROBADOR" ${u.rol_avisos === 'APROBADOR' ? 'selected' : ''}>Aprobador</option></select></label>`}
      <button type="submit" class="primario">Guardar cambios</button>
    </form>
    ${u.tipo === 'lector' ? `<p><b>Acceso por link personal</b> ${u.link_lector ? '(activo)' : '(revocado)'}</p><div class="modal-acciones">${u.wa_link && u.link_lector ? `<a class="secundario" style="display:flex;align-items:center;justify-content:center;text-decoration:none" href="${esc(u.wa_link)}" target="_blank" rel="noopener">Reenviar link</a>` : ''}<button class="secundario" id="f-nuevo-link">Link nuevo</button>${u.link_lector ? '<button class="peligro" id="f-revocar">Revocar</button>' : ''}</div>` : ''}
    <p><b>Módulos:</b> ${r.modulos.map(m => `<span class="chip">${esc(m.icono)} ${esc(m.nombre)} · ${esc(m.rol)}</span>`).join('') || 'ninguno'}</p>
    <p><b>Sesiones activas (${r.sesiones.length}):</b><br>${r.sesiones.map(s => `<small>${esc(s.dispositivo || 'dispositivo')} · último uso ${s.ultimo_uso ? new Date(s.ultimo_uso).toLocaleDateString('es-AR') : '-'}</small>`).join('<br>') || '<small>ninguna</small>'}</p>
    <p><small>Celulares con avisos push: ${r.suscripciones}</small></p>
    <div class="modal-acciones">${u.wa_link ? `<a class="secundario" style="display:flex;align-items:center;justify-content:center;text-decoration:none" href="${esc(u.wa_link)}" target="_blank" rel="noopener">Enviar acceso por WhatsApp</a>` : ''}<button class="secundario" id="f-sesiones">Cerrar sesiones</button></div>
    <div class="modal-acciones"><button class="${u.activo ? 'peligro' : 'primario'}" id="f-baja">${u.activo ? 'Dar de baja' : 'Reactivar'}</button><button class="secundario" id="f-cerrar">Cerrar</button></div>`,
    c => {
      conSectorNuevo(c, 'f-sector');
      c.querySelector('#f-cerrar').onclick = cerrarModal;
      c.querySelector('#f-ficha').onsubmit = async e => {
        e.preventDefault();
        const datos = { legajo, sector: c.querySelector('#f-sector').value, celular: c.querySelector('#f-celular').value, areas: [...c.querySelectorAll('#f-areas input:checked')].map(i => i.value), obra: c.querySelector('#f-obra').value };
        if (c.querySelector('#f-email')) datos.email = c.querySelector('#f-email').value;
        const x = await api('admin_editar', datos);
        if (!x.ok) return toast(x.error, 'mal');
        const selRol = c.querySelector('#f-rol-avisos');
        if (selRol && selRol.value !== (u.rol_avisos || '')) {
          const y = await api('admin_set_permiso', { legajo, modulo: 'AVISOS', rol: selRol.value, activo: !!selRol.value });
          if (!y.ok) return toast(y.error, 'mal');
        }
        toast('Guardado', 'ok'); cerrarModal(); verAdmin();
      };
      const bl = c.querySelector('#f-nuevo-link'); if (bl) bl.onclick = async () => {
        if (!await confirmar('Link nuevo', 'El link anterior deja de funcionar. Hay que mandarle el nuevo.', 'Generar')) return;
        const x = await api('admin_link_lector', { legajo }); if (!x.ok) return toast(x.error, 'mal');
        mostrarLink(u.nombre_visible, x.link, x.wa_link);
      };
      const br = c.querySelector('#f-revocar'); if (br) br.onclick = async () => {
        if (!await confirmar('Revocar acceso', 'Deja de ver avisos y de recibir push hasta que le generes un link nuevo.', 'Revocar', true)) return;
        const x = await api('admin_revocar_lector', { legajo }); toast(x.ok ? 'Revocado' : x.error, x.ok ? 'ok' : 'mal'); cerrarModal(); verAdmin();
      };
      c.querySelector('#f-sesiones').onclick = async () => {
        if (!await confirmar('Cerrar sesiones', 'Va a tener que volver a entrar con nombre y PIN en todos sus celulares.', 'Cerrar sesiones')) return;
        const x = await api('admin_cerrar_sesiones', { legajo }); toast(x.ok ? 'Sesiones cerradas' : x.error, x.ok ? 'ok' : 'mal'); cerrarModal();
      };
      c.querySelector('#f-baja').onclick = async () => {
        const reactivar = !u.activo;
        if (!reactivar && !await confirmar('Dar de baja', 'No va a poder entrar más, aunque tenga cuenta de Google. Se conserva su historial.', 'Dar de baja', true)) return;
        const x = await api('admin_baja', { legajo, reactivar }); toast(x.ok ? 'Listo' : x.error, x.ok ? 'ok' : 'mal'); cerrarModal(); verAdmin();
      };
    });
}

$('btn-importar').onclick = () => {
  modal(`<h3>Importar personas</h3><p class="sub">Pegá filas copiadas de una planilla: <b>nombre y apellido, email de INGECO, sector, celular</b> (separadas por tabulación o punto y coma). Se crean sin módulos; después tildás los permisos en la grilla.</p>
    <textarea id="imp-texto" rows="8" placeholder="Juan Pérez&#9;jperez@grupoingeco.com.ar&#9;Taller&#9;3815551234"></textarea>
    <div class="modal-acciones"><button class="secundario" id="imp-cancelar">Cancelar</button><button class="primario" id="imp-ok">Importar</button></div>`,
    c => {
      c.querySelector('#imp-cancelar').onclick = cerrarModal;
      c.querySelector('#imp-ok').onclick = async () => {
        const r = await api('admin_importar', { texto: c.querySelector('#imp-texto').value });
        if (!r.ok) return toast(r.error, 'mal');
        modal(`<h3>Importación</h3><p>${r.creados.length} personas creadas${r.errores.length ? ', ' + r.errores.length + ' con error' : ''}.</p>
          <div class="lista">${r.creados.map(p => `<div class="item"><div class="t">${esc(p.nombre_visible)} <small>${esc(p.email)}</small></div>${p.wa_link ? `<a href="${esc(p.wa_link)}" target="_blank" rel="noopener">Enviar acceso por WhatsApp</a>` : '<small>sin celular</small>'}</div>`).join('')}
          ${r.errores.map(e => `<div class="item"><div class="d">Línea ${e.linea}: ${esc(e.error)}</div></div>`).join('')}</div>
          <div class="modal-acciones"><button class="primario" id="imp-cerrar">Listo</button></div>`, cc => cc.querySelector('#imp-cerrar').onclick = () => { cerrarModal(); verAdmin(); });
      };
    });
};

function chipsAreas(sel) {
  return (S.admin.areas || []).map(a => `<label><input type="checkbox" value="${esc(a.codigo)}" ${sel.indexOf(a.codigo) >= 0 ? 'checked' : ''}>${esc(a.nombre)}</label>`).join('') || '<small>Sin áreas: cargalas en la pestaña "Áreas y obras"</small>';
}
function selectObra(id, valor) {
  return `<select id="${id}"><option value="">Sin obra</option>${(S.admin.obras || []).map(o => `<option value="${esc(o.codigo)}" ${o.codigo === valor ? 'selected' : ''}>${esc(o.nombre)}</option>`).join('')}</select>`;
}
function mostrarLink(nombre, link, waLink) {
  modal(`<h3>Acceso para ${esc(nombre)}</h3><p>Link personal (solo lectura de avisos, sin cuenta):</p><p style="word-break:break-all"><a href="${esc(link)}" target="_blank" rel="noopener">${esc(link)}</a></p>
    <div class="modal-acciones">${waLink ? `<a class="primario" style="display:flex;align-items:center;justify-content:center;text-decoration:none" href="${esc(waLink)}" target="_blank" rel="noopener">Enviar por WhatsApp</a>` : ''}<button class="secundario" id="l-cerrar">Cerrar</button></div>`,
    c => c.querySelector('#l-cerrar').onclick = cerrarModal);
}
$('btn-nuevo-lector').onclick = () => {
  modal(`<h3>Persona sin cuenta (solo lee avisos)</h3><form id="f-lector" class="form">
    <label class="campo"><span>Nombre y apellido</span><input id="l-nombre" required autocapitalize="words"></label>
    <label class="campo"><span>Celular (para mandarle el link)</span><input id="l-celular" type="tel" inputmode="numeric" placeholder="3815551234"></label>
    <div class="campo"><span>Áreas</span><div class="chips" id="l-areas">${chipsAreas([])}</div></div>
    <label class="campo"><span>Obra actual</span>${selectObra('l-obra', '')}</label>
    <div class="modal-acciones"><button type="button" class="secundario" id="l-cancelar">Cancelar</button><button type="submit" class="primario">Crear link</button></div></form>`,
    c => {
      c.querySelector('#l-cancelar').onclick = cerrarModal;
      c.querySelector('#f-lector').onsubmit = async e => {
        e.preventDefault();
        const r = await api('admin_alta_lector', { nombre: c.querySelector('#l-nombre').value, celular: c.querySelector('#l-celular').value, areas: [...c.querySelectorAll('#l-areas input:checked')].map(i => i.value), obra: c.querySelector('#l-obra').value });
        if (!r.ok) return toast(r.error, 'mal');
        mostrarLink(r.nombre_visible, r.link, r.wa_link); verAdmin();
      };
    });
};
$('btn-exportar').onclick = async () => {
  const anio = prompt('¿Qué año exportar?', String(new Date().getFullYear())); if (!anio) return;
  const r = await api('admin_exportar', { anio }); if (!r.ok) return toast(r.error, 'mal');
  modal(`<h3>Exportación lista</h3><p>Se creó una planilla en tu Drive con los avisos y comunicados de ${esc(anio)}.</p><div class="modal-acciones"><a class="primario" style="display:flex;align-items:center;justify-content:center;text-decoration:none" href="${esc(r.url)}" target="_blank" rel="noopener">Abrir planilla</a><button class="secundario" id="x-cerrar">Cerrar</button></div>`, c => c.querySelector('#x-cerrar').onclick = cerrarModal);
};

// — Áreas y obras —
function pintarAreas() {
  $('admin-areas').innerHTML = (S.admin.areas || []).map(a => `<div class="item"><div class="t">${esc(a.nombre)} <small>(${esc(a.codigo)} · ${S.admin.usuarios.filter(u => u.activo && (u.areas || []).indexOf(a.codigo) >= 0).length} personas)</small></div>
    <div class="acciones"><button class="chico" data-area-off="${esc(a.codigo)}">Desactivar</button></div></div>`).join('') || '<p class="vacio">Sin áreas todavía.</p>';
  $('admin-areas').querySelectorAll('[data-area-off]').forEach(b => b.onclick = async () => {
    if (!await confirmar('Desactivar área', 'Deja de aparecer para elegir destinatarios. Las personas conservan la etiqueta.', 'Desactivar')) return;
    const a = S.admin.areas.find(x => x.codigo === b.dataset.areaOff);
    await api('admin_guardar_area', { codigo: a.codigo, nombre: a.nombre, orden: a.orden, activo: false }); verAdmin();
  });
  $('admin-obras').innerHTML = (S.admin.obras || []).map(o => `<span class="chip">${esc(o.nombre)}</span>`).join('') || '<small>Sin obras cargadas.</small>';
}
$('btn-area').onclick = async () => {
  const nombre = $('area-nueva').value.trim(); if (!nombre) return;
  const r = await api('admin_guardar_area', { nombre, orden: (S.admin.areas || []).length + 1 });
  if (!r.ok) return toast(r.error, 'mal');
  $('area-nueva').value = ''; toast('Área creada', 'ok'); verAdmin();
};
$('btn-obras').onclick = async () => {
  const texto = $('obras-texto').value.trim(); if (!texto) return;
  const r = await api('admin_guardar_obras', { texto }); if (!r.ok) return toast(r.error, 'mal');
  $('obras-texto').value = ''; toast(r.procesadas + ' obras procesadas (' + r.nuevas + ' nuevas)', 'ok'); verAdmin();
};

// — Módulos —
async function pintarModulosAdmin() {
  const r = await api('admin_modulos'); if (!r.ok) return toast(r.error, 'mal');
  $('admin-modulos').innerHTML = r.modulos.map(m => `<div class="item"><div class="t">${esc(m.icono)} ${esc(m.nombre)} <small>(${esc(m.codigo)} · ${esc(m.tipo)} · orden ${esc(m.orden)}${String(m.activo).toLowerCase().startsWith('s') ? '' : ' · INACTIVO'})</small></div>
    <div class="d">${esc(m.descripcion_corta || '')}<br><small>${esc(m.url || 'sin URL')}</small></div>
    <div class="acciones"><button class="chico" data-edit="${esc(m.codigo)}">Editar</button></div></div>`).join('');
  $('admin-modulos').querySelectorAll('[data-edit]').forEach(b => b.onclick = () => formModulo(r.modulos.find(m => m.codigo === b.dataset.edit)));
}
$('btn-nuevo-modulo').onclick = () => formModulo({});
$('btn-guia-sistemas').onclick = () => irA('#ayuda/ADMIN');
function formModulo(m) {
  const activo = m.activo === undefined ? true : String(m.activo).toLowerCase().startsWith('s');
  modal(`<h3>${m.codigo ? 'Editar módulo' : 'Nuevo módulo'}</h3><form id="f-mod" class="form">
    <label class="campo"><span>Código (sin espacios)</span><input id="m-codigo" value="${esc(m.codigo || '')}" ${m.codigo ? 'readonly' : ''} required style="text-transform:uppercase"></label>
    <label class="campo"><span>Nombre</span><input id="m-nombre" value="${esc(m.nombre || '')}" required></label>
    <label class="campo"><span>Descripción corta</span><input id="m-desc" value="${esc(m.descripcion_corta || '')}"></label>
    <label class="campo"><span>URL</span><input id="m-url" value="${esc(m.url || '')}" placeholder="https://…"></label>
    <label class="campo"><span>Cómo se abre</span><select id="m-tipo"><option value="iframe" ${m.tipo === 'iframe' ? 'selected' : ''}>Embebido dentro de la app (iframe)</option><option value="link" ${m.tipo === 'link' ? 'selected' : ''}>Link (misma pestaña)</option><option value="interno" ${m.tipo === 'interno' ? 'selected' : ''}>Interno de la app</option></select></label>
    <label class="campo"><span>Ícono (emoji)</span><input id="m-icono" value="${esc(m.icono || '📋')}" maxlength="4"></label>
    <label class="campo"><span>Orden</span><input id="m-orden" type="number" value="${esc(m.orden || 10)}"></label>
    <label class="campo"><span>Responsable (legajo)</span><select id="m-resp"><option value="">Nadie</option>${S.admin.usuarios.filter(u => u.activo).map(u => `<option value="${esc(u.legajo)}" ${String(u.legajo) === String(m.responsable_legajo) ? 'selected' : ''}>${esc(u.nombre_visible)}</option>`).join('')}</select></label>
    <label class="campo"><span>Celular del responsable (para el botón Consultar)</span><input id="m-cel" type="tel" value="${esc(m.responsable_celular || '')}"></label>
    <label class="check"><input id="m-activo" type="checkbox" ${activo ? 'checked' : ''}> Activo (visible en el inicio)</label>
    <div class="modal-acciones"><button type="button" class="secundario" id="m-cancelar">Cancelar</button><button type="submit" class="primario">Guardar</button></div></form>`,
    c => {
      c.querySelector('#m-cancelar').onclick = cerrarModal;
      c.querySelector('#m-resp').onchange = () => { const u = S.admin.usuarios.find(x => String(x.legajo) === c.querySelector('#m-resp').value); if (u && u.celular && !c.querySelector('#m-cel').value) c.querySelector('#m-cel').value = u.celular; };
      c.querySelector('#f-mod').onsubmit = async e => {
        e.preventDefault();
        const r = await api('admin_guardar_modulo', {
          codigo: c.querySelector('#m-codigo').value, nombre: c.querySelector('#m-nombre').value, descripcion_corta: c.querySelector('#m-desc').value,
          url: c.querySelector('#m-url').value, tipo: c.querySelector('#m-tipo').value, icono: c.querySelector('#m-icono').value, orden: c.querySelector('#m-orden').value,
          responsable_legajo: c.querySelector('#m-resp').value, responsable_celular: c.querySelector('#m-cel').value, activo: c.querySelector('#m-activo').checked
        });
        if (!r.ok) return toast(r.error, 'mal');
        toast('Módulo guardado', 'ok'); cerrarModal(); verAdmin();
      };
    });
}

// — Instructivos —
async function pintarInstructivos() {
  const sel = $('instr-modulo');
  const actual = sel.value;
  sel.innerHTML = '<option value="APP">APP (la app en general)</option>' + S.admin.modulos.map(m => `<option value="${esc(m.codigo)}">${esc(m.nombre)}</option>`).join('');
  sel.value = actual || 'APP';
  const r = await api('admin_instructivos', { modulo: sel.value }); if (!r.ok) return toast(r.error, 'mal');
  $('admin-instr').innerHTML = r.instructivos.map(i => `<div class="item"><div class="t">${esc(i.seccion || '(sin título)')}</div><div class="d">${esc(i.texto)}</div>
    <div class="acciones"><button class="chico" data-fila="${i.fila}">Editar</button></div></div>`).join('') || '<p class="vacio">Sin secciones todavía. El bot no va a saber explicar este módulo.</p>';
  $('admin-instr').querySelectorAll('[data-fila]').forEach(b => b.onclick = () => formInstructivo(r.instructivos.find(i => i.fila === +b.dataset.fila)));
}
$('instr-modulo').onchange = pintarInstructivos;
$('btn-nuevo-instr').onclick = () => formInstructivo({ modulo: $('instr-modulo').value });
function formInstructivo(i) {
  modal(`<h3>${i.fila ? 'Editar sección' : 'Nueva sección'} · ${esc(i.modulo)}</h3><form id="f-instr" class="form">
    <label class="campo"><span>Título de la sección</span><input id="i-seccion" value="${esc(i.seccion || '')}" placeholder="Cómo cargar un pedido"></label>
    <label class="campo"><span>Texto (en español llano, pasos concretos)</span><textarea id="i-texto" rows="7" required>${esc(i.texto || '')}</textarea></label>
    <div class="modal-acciones">${i.fila ? '<button type="button" class="peligro" id="i-borrar">Borrar</button>' : ''}<button type="button" class="secundario" id="i-cancelar">Cancelar</button><button type="submit" class="primario">Guardar</button></div></form>`,
    c => {
      c.querySelector('#i-cancelar').onclick = cerrarModal;
      if (i.fila) c.querySelector('#i-borrar').onclick = async () => { if (!await confirmar('Borrar sección', 'El bot deja de conocer este texto.', 'Borrar', true)) return; await api('admin_guardar_instructivo', { fila: i.fila, borrar: true }); cerrarModal(); pintarInstructivos(); };
      c.querySelector('#f-instr').onsubmit = async e => {
        e.preventDefault();
        const r = await api('admin_guardar_instructivo', { fila: i.fila, modulo: i.modulo, seccion: c.querySelector('#i-seccion').value, texto: c.querySelector('#i-texto').value });
        if (!r.ok) return toast(r.error, 'mal');
        toast('Guardado. El bot ya lo usa.', 'ok'); cerrarModal(); pintarInstructivos();
      };
    });
}

// — Bot —
async function pintarBot() {
  const r = await api('admin_stats_bot', { dias: 30 }); if (!r.ok) return toast(r.error, 'mal');
  const nombre = l => { const u = S.admin.usuarios.find(x => String(x.legajo) === String(l)); return u ? u.nombre_visible : l; };
  $('admin-bot').innerHTML = `<div class="kpis"><div class="kpi"><b>${r.total}</b><span>consultas (30 días)</span></div><div class="kpi"><b>${(r.tokens / 1000).toFixed(0)}k</b><span>tokens</span></div><div class="kpi"><b>${r.mal_valoradas.length}</b><span>con pulgar abajo</span></div></div>
    <p><b>Por módulo:</b> ${Object.keys(r.por_modulo).map(m => `<span class="chip">${esc(m)}: ${r.por_modulo[m]}</span>`).join('') || '—'}</p>
    ${r.mal_valoradas.length ? '<h3>Respuestas que no sirvieron</h3><div class="lista">' + r.mal_valoradas.map(c => `<div class="item"><div class="t">${esc(c.pregunta)}</div><div class="d">${esc(c.respuesta)}</div><small>${esc(nombre(c.legajo))} · ${esc(c.modulo || 'inicio')} · ${new Date(c.fecha).toLocaleDateString('es-AR')}</small></div>`).join('') + '</div>' : ''}
    <h3 style="margin-top:16px">Últimas consultas</h3><div class="lista">${r.ultimas.map(c => `<div class="item"><div class="t">${esc(c.pregunta)}</div><small>${esc(nombre(c.legajo))} · ${esc(c.modulo || 'inicio')} · ${new Date(c.fecha).toLocaleString('es-AR')} ${c.util ? '· ' + (String(c.util).startsWith('s') ? '👍' : '👎') : ''}</small></div>`).join('') || '<p class="vacio">Sin consultas todavía.</p>'}</div>`;
}

// — Uso: cuántas veces se entra a cada sistema (hoja ENTRADAS, desde el 19-dic-2026) —
async function pintarUso() {
  const sel = $('uso-dias');
  const r = await api('admin_entradas', { dias: Number(sel.value) || 0 }); if (!r.ok) return toast(r.error, 'mal');
  const n = x => Number(x).toLocaleString('es-AR');
  const mes = m => { const [a, b] = m.split('-'); return ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'][b - 1] + ' ' + a.slice(2); };
  const tabla = (cab, filas) => `<div class="grilla-wrap" style="margin-bottom:16px"><table class="grilla tabla-uso"><thead><tr>${cab.map(c => `<th>${c}</th>`).join('')}</tr></thead><tbody>${filas.join('')}</tbody></table></div>`;
  $('admin-uso').innerHTML = !r.total ? '<p class="vacio">Todavía no hay entradas registradas en este período. Se cuentan desde el 19-dic-2026.</p>' : `
    <div class="kpis"><div class="kpi"><b>${n(r.total)}</b><span>entradas</span></div><div class="kpi"><b>${n(r.personas)}</b><span>personas</span></div><div class="kpi"><b>${n(r.por_modulo.length)}</b><span>sistemas usados</span></div></div>
    <p class="sub">Desde el ${new Date(r.desde).toLocaleDateString('es-AR')}.</p>
    <h3>Por sistema</h3>${tabla(['Sistema', 'Entradas', 'Personas'], r.por_modulo.map(m => `<tr><td>${esc(m.nombre)}</td><td>${n(m.entradas)}</td><td>${n(m.personas)}</td></tr>`))}
    <h3>Por persona</h3>${tabla(['Persona', 'Entradas', 'Sistemas'], r.por_persona.map(p => `<tr><td>${esc(p.nombre)}</td><td>${n(p.entradas)}</td><td>${n(p.sistemas)}</td></tr>`))}
    <h3>Por mes</h3>${tabla(['Mes', 'Entradas', 'Personas'], r.por_mes.map(m => `<tr><td>${mes(m.mes)}</td><td>${n(m.entradas)}</td><td>${n(m.personas)}</td></tr>`))}`;
}
$('uso-dias').onchange = pintarUso;

// — Enviar aviso —
function pintarFormAviso() {
  $('aviso-sector').innerHTML = S.admin.sectores.map(s => `<option>${esc(s)}</option>`).join('');
  $('aviso-modulo').innerHTML = S.admin.modulos.map(m => `<option value="${esc(m.codigo)}">${esc(m.nombre)}</option>`).join('');
  $('aviso-legajos').innerHTML = S.admin.usuarios.filter(u => u.activo).map(u => `<label><input type="checkbox" value="${esc(u.legajo)}">${esc(u.nombre_visible)}</label>`).join('');
  cambiarDestino();
}
function cambiarDestino() {
  const v = $('aviso-destino').value;
  $('aviso-campo-sector').hidden = v !== 'sector'; $('aviso-campo-modulo').hidden = v !== 'modulo'; $('aviso-campo-legajos').hidden = v !== 'legajos';
}
$('aviso-destino').onchange = cambiarDestino;
$('form-aviso').onsubmit = async e => {
  e.preventDefault();
  const v = $('aviso-destino').value;
  let destinatarios;
  if (v === 'todos') destinatarios = { legajos: S.admin.usuarios.filter(u => u.activo).map(u => u.legajo) };
  else if (v === 'sector') destinatarios = { sector: $('aviso-sector').value };
  else if (v === 'modulo') destinatarios = { rol: null, modulo: $('aviso-modulo').value, legajos: S.admin.usuarios.filter(u => u.activo && u.modulos.some(m => m.modulo === $('aviso-modulo').value)).map(u => u.legajo) };
  else destinatarios = { legajos: [...$('aviso-legajos').querySelectorAll('input:checked')].map(i => i.value) };
  const critico = $('aviso-critico').checked;
  if (!await confirmar('Enviar aviso', `Se envía a ${v === 'todos' ? 'todas las personas activas' : v === 'sector' ? 'el sector ' + $('aviso-sector').value : v === 'modulo' ? 'quienes tienen ' + $('aviso-modulo').value : (destinatarios.legajos.length + ' personas')}${critico ? ', también por WhatsApp' : ''}.`, 'Enviar')) return;
  const r = await api('admin_aviso', { destinatarios, modulo: v === 'modulo' ? $('aviso-modulo').value : 'APP', titulo: $('aviso-titulo').value, cuerpo: $('aviso-cuerpo').value, url_destino: $('aviso-url').value, prioridad: critico ? 'critica' : 'normal' });
  if (!r.ok) return toast(r.error, 'mal');
  toast('Aviso enviado a ' + r.avisos.length + ' persona' + (r.avisos.length === 1 ? '' : 's'), 'ok');
  $('form-aviso').reset(); cambiarDestino();
};

// ───────────────────────── Enviar avisos (comunicados) ─────────────────────────
const fechaHora = f => f ? new Date(f).toLocaleString('es-AR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : '';
const ESTADO_TXT = { pendiente: 'Pendiente de aprobación', programado: 'Programado', enviado: 'Enviado', rechazado: 'Rechazado' };

async function verAvisos(id) {
  mostrarVista('avisos');
  if (id) return verDetalleCom(id);
  $('com-detalle').hidden = true; $('avisos-lista-wrap').hidden = false;
  const r = await api('com_listar'); if (!r.ok) { toast(r.error, 'mal'); return irA('#inicio'); }
  S.com.lista = r;
  const tarjeta = c => `<div class="item" data-com="${esc(c.id)}"><div class="t">${c.prioridad === 'critica' ? '⚠️ ' : ''}${esc(c.titulo)} <span class="estado ${esc(c.estado)}">${ESTADO_TXT[c.estado] || c.estado}</span></div>
    <div class="d">${esc(c.cuerpo).slice(0, 140)}${c.cuerpo.length > 140 ? '…' : ''}</div>
    ${c.estado === 'enviado' ? `<div class="barra-lectura"><i style="width:${c.total ? Math.round(100 * c.leidos / c.total) : 0}%"></i></div><small>${c.leidos} de ${c.total} leyeron</small>` : `<small>${c.estado === 'programado' ? 'Sale ' + fechaHora(c.programado_para) + ' · ' : ''}${c.total} destinatarios</small>`}
    <small> · ${esc(c.emisor)} · ${fechaHora(c.fecha)}</small></div>`;
  $('com-pendientes-wrap').hidden = !r.pendientes.length; $('com-pendientes').innerHTML = r.pendientes.map(tarjeta).join('');
  $('com-mios').innerHTML = r.mios.map(tarjeta).join('') || '<p class="vacio">Todavía no enviaste avisos.</p>';
  $('com-otros-wrap').hidden = !r.otros.length; $('com-otros').innerHTML = r.otros.map(tarjeta).join('');
  document.querySelectorAll('[data-com]').forEach(el => el.onclick = () => irA('#avisos/' + encodeURIComponent(el.dataset.com)));
}

async function verDetalleCom(id) {
  const r = await api('com_detalle', { id }); if (!r.ok) { toast(r.error, 'mal'); return irA('#avisos'); }
  $('avisos-lista-wrap').hidden = true; $('com-detalle').hidden = false;
  const rol = S.com.lista ? S.com.lista.rol : null;
  const esAprobador = rol === 'APROBADOR' || S.perfil.es_admin;
  const lista = (arr, conFecha) => arr.length ? '<ul>' + arr.map(p => `<li>${esc(p.nombre)}${conFecha && p.fecha ? ' <small>' + fechaHora(p.fecha) + '</small>' : ''}</li>`).join('') + '</ul>' : '<small>nadie</small>';
  $('com-detalle').innerHTML = `<button class="enlace" style="margin:0 0 8px;text-align:left" id="com-volver">‹ Volver a la lista</button>
    <div class="item"><div class="t">${r.prioridad === 'critica' ? '⚠️ ' : ''}${esc(r.titulo)} <span class="estado ${esc(r.estado)}">${ESTADO_TXT[r.estado] || r.estado}</span></div>
      <div class="d">${esc(r.cuerpo)}</div>
      ${r.url ? `<p><a href="${esc(r.url)}" target="_blank" rel="noopener">${esc(r.url)}</a></p>` : ''}
      ${r.adjunto_url ? `<p>📎 <a href="${esc(r.adjunto_url)}" target="_blank" rel="noopener">${esc(r.adjunto_nombre)}</a></p>` : ''}
      <small>De ${esc(r.emisor)} · ${fechaHora(r.fecha)}${r.programado_para ? ' · programado ' + fechaHora(r.programado_para) : ''}${r.fecha_envio ? ' · enviado ' + fechaHora(r.fecha_envio) : ''}${r.aprobado_por ? ' · ' + (r.estado === 'rechazado' ? 'rechazado' : 'aprobado') + ' por ' + esc(r.aprobado_por) : ''}</small>
      ${r.motivo_rechazo ? `<p class="error" style="text-align:left">Motivo: ${esc(r.motivo_rechazo)}</p>` : ''}
    </div>
    ${r.estado === 'enviado' ? `<div class="barra-lectura"><i style="width:${r.total ? Math.round(100 * r.leidos / r.total) : 0}%"></i></div><p><b>${r.leidos} de ${r.total}</b> leyeron${r.reenvios ? ' · reenviado ' + r.reenvios + ' vez' + (r.reenvios > 1 ? 'es' : '') : ''}</p>
      <div class="dos-col"><div><h4>Leyeron</h4>${lista(r.leyeron, true)}</div><div><h4>No leyeron</h4>${lista(r.no_leyeron)}</div></div>
      ${r.no_leyeron.length ? '<div class="modal-acciones"><button class="primario" id="com-reenviar">Reenviar a los que no leyeron</button></div>' : ''}`
    : `<h4>Destinatarios (${(r.destinatarios_previstos || []).length})</h4>${lista(r.destinatarios_previstos || [])}
      ${r.estado === 'pendiente' && esAprobador ? '<div class="modal-acciones"><button class="peligro" id="com-rechazar">Rechazar</button><button class="primario" id="com-aprobar">Aprobar y enviar</button></div>' : ''}`}`;
  $('com-volver').onclick = () => irA('#avisos');
  const ba = $('com-aprobar'); if (ba) ba.onclick = async () => {
    if (!await confirmar('Aprobar', `Se envía a ${(r.destinatarios_previstos || []).length} personas${r.programado_para ? ' el ' + fechaHora(r.programado_para) : ' ahora'}.`, 'Aprobar')) return;
    const x = await api('com_aprobar', { id }); toast(x.ok ? 'Aprobado' : x.error, x.ok ? 'ok' : 'mal'); verDetalleCom(id);
  };
  const br = $('com-rechazar'); if (br) br.onclick = async () => {
    const motivo = prompt('Motivo del rechazo (lo ve quien lo redactó):'); if (motivo === null) return;
    const x = await api('com_rechazar', { id, motivo }); toast(x.ok ? 'Rechazado' : x.error, x.ok ? 'ok' : 'mal'); verDetalleCom(id);
  };
  const bre = $('com-reenviar'); if (bre) bre.onclick = async () => {
    if (!await confirmar('Reenviar', `Les llega un push nuevo a las ${r.no_leyeron.length} personas que no leyeron.`, 'Reenviar')) return;
    const x = await api('com_reenviar', { id }); toast(x.ok ? 'Reenviado a ' + x.pendientes : x.error, x.ok ? 'ok' : 'mal');
  };
}

$('btn-nuevo-com').onclick = async () => {
  const cat = S.com.catalogo || await api('com_catalogo'); if (!cat.ok) return toast(cat.error, 'mal');
  S.com.catalogo = cat;
  modal(`<h3>Nuevo aviso</h3><form id="f-com" class="form">
    <div class="sel-grupo">${cat.global ? '<label class="check"><input type="checkbox" id="c-todos"> <b>Toda la empresa</b> (' + cat.total + ' personas)</label>' : ''}
      <h4>Áreas</h4><div class="chips" id="c-areas">${cat.areas.map(a => `<label><input type="checkbox" value="${esc(a.codigo)}">${esc(a.nombre)} (${a.n})</label>`).join('') || '<small>sin áreas</small>'}</div>
      ${cat.obras.length ? `<h4>Obras</h4><div class="chips" id="c-obras">${cat.obras.map(o => `<label><input type="checkbox" value="${esc(o.codigo)}">${esc(o.nombre)} (${o.n})</label>`).join('')}</div>` : '<div id="c-obras"></div>'}
      <h4>Personas puntuales</h4><input id="c-buscar" type="search" placeholder="Buscar persona…" style="margin-bottom:6px"><div class="personas-lista" id="c-personas">${cat.personas.map(p => `<label data-n="${esc(p.nombre.toLowerCase())}"><input type="checkbox" value="${esc(p.legajo)}">${esc(p.nombre)}${p.tipo === 'lector' ? ' 🔗' : ''}</label>`).join('')}</div>
      <p id="c-resumen" class="sub" style="margin:8px 0 0"><b>0 personas</b> seleccionadas</p></div>
    <label class="campo"><span>Título</span><input id="c-titulo" required maxlength="120"></label>
    <label class="campo"><span>Texto</span><textarea id="c-cuerpo" rows="4" maxlength="1500"></textarea></label>
    <label class="campo"><span>Link (opcional)</span><input id="c-url" placeholder="https://…"></label>
    <label class="campo"><span>Adjunto (opcional, hasta 8 MB)</span><input id="c-adjunto" type="file" accept=".pdf,image/*,.doc,.docx,.xls,.xlsx"></label>
    <label class="campo"><span>Programar para (opcional)</span><input id="c-fecha" type="datetime-local"></label>
    <label class="check"><input id="c-critico" type="checkbox"> Crítico (push insistente)</label>
    <div class="modal-acciones"><button type="button" class="secundario" id="c-cancelar">Cancelar</button><button type="submit" class="primario" id="c-enviar">${cat.rol === 'APROBADOR' ? 'Enviar' : 'Enviar a aprobación'}</button></div></form>`,
    c => {
      const sel = () => ({ todos: !!(c.querySelector('#c-todos') && c.querySelector('#c-todos').checked), areas: [...c.querySelectorAll('#c-areas input:checked')].map(i => i.value), obras: [...c.querySelectorAll('#c-obras input:checked')].map(i => i.value), legajos: [...c.querySelectorAll('#c-personas input:checked')].map(i => i.value) });
      let timer;
      const recalcular = () => { clearTimeout(timer); timer = setTimeout(async () => { const r = await api('com_preview', { seleccion: sel() }, { silencioso: true }); if (r.ok) c.querySelector('#c-resumen').innerHTML = `<b>${r.total} persona${r.total === 1 ? '' : 's'}</b>: ${esc(r.personas.map(p => p.nombre.split(' ')[0]).slice(0, 12).join(', '))}${r.total > 12 ? '…' : ''}`; }, 350); };
      c.querySelectorAll('.sel-grupo input[type=checkbox]').forEach(i => i.onchange = recalcular);
      c.querySelector('#c-buscar').oninput = e => { const q = e.target.value.toLowerCase(); c.querySelectorAll('#c-personas label').forEach(l => l.hidden = q && !l.dataset.n.includes(q)); };
      c.querySelector('#c-cancelar').onclick = cerrarModal;
      c.querySelector('#f-com').onsubmit = async e => {
        e.preventDefault();
        const s = sel();
        if (!s.todos && !s.areas.length && !s.obras.length && !s.legajos.length) return toast('Elegí al menos un destinatario', 'mal');
        let adjunto = null;
        const f = c.querySelector('#c-adjunto').files[0];
        if (f) { if (f.size > 8 * 1024 * 1024) return toast('El adjunto supera los 8 MB', 'mal'); adjunto = { nombre: f.name, tipo: f.type, base64: await new Promise(res => { const rd = new FileReader(); rd.onload = () => res(rd.result.split(',')[1]); rd.readAsDataURL(f); }) }; }
        const fecha = c.querySelector('#c-fecha').value;
        const r = await api('com_crear', { titulo: c.querySelector('#c-titulo').value, cuerpo: c.querySelector('#c-cuerpo').value, url: c.querySelector('#c-url').value, prioridad: c.querySelector('#c-critico').checked ? 'critica' : 'normal', seleccion: s, programado_para: fecha ? new Date(fecha).toISOString() : '', adjunto });
        if (!r.ok) return toast(r.error, 'mal');
        toast(r.estado === 'enviado' ? 'Enviado a ' + r.total + ' personas' : r.estado === 'programado' ? 'Programado' : 'Enviado a aprobación', 'ok');
        cerrarModal(); verAvisos();
      };
    });
};

// ───────────────────────── Lector sin cuenta ─────────────────────────
async function verLector() {
  mostrarVista('lector');
  const r = await api('lector_bandeja', { token_lector: S.lectorToken, limite: 100 }, { silencioso: true });
  if (!r.ok) {
    if (r.revocado) { localStorage.removeItem('ingeco_lector'); S.lectorToken = ''; }
    $('lector-error').textContent = r.error;
    if (r.offline) { try { const c = JSON.parse(localStorage.getItem('ingeco_bandeja') || 'null'); if (c) pintarLector(c.avisos); } catch (e) { } }
    return;
  }
  $('lector-error').textContent = '';
  $('lector-saludo').innerHTML = '<span class="hola">' + esc(SALUDO() + ', ' + String(r.nombre_visible).split(' ')[0]) + '</span><div class="fecha">' + esc(new Date().toLocaleDateString('es-AR', { weekday: 'long', day: 'numeric', month: 'long' })) + '</div>';
  try { localStorage.setItem('ingeco_bandeja', JSON.stringify({ avisos: r.avisos, sinLeer: r.sin_leer, total: r.total_sin_leer })); } catch (e) { }
  pintarLector(r.avisos);
  if ('Notification' in window) { $('lector-banner-push').hidden = Notification.permission === 'granted' || localStorage.getItem('ingeco_push_no') === '1'; if (Notification.permission === 'granted') suscribirPushLector(); }
}
function pintarLector(avisos) {
  const lista = avisos.slice().sort((a, b) => (a.leido - b.leido) || (new Date(b.fecha) - new Date(a.fecha)));
  $('lector-vacio').hidden = lista.length > 0;
  let html = '', dia = '';
  lista.forEach(a => {
    const d = (a.leido ? 'Leídos · ' : '') + fechaDia(a.fecha);
    if (d !== dia) { dia = d; html += `<div class="dia">${esc(d)}</div>`; }
    html += `<div class="aviso ${a.leido ? '' : 'nuevo'} ${a.prioridad === 'critica' ? 'critico' : ''}" data-id="${esc(a.id)}"><div class="cuerpo"><div class="titulo">${esc(a.titulo)}</div><div class="texto">${esc(a.cuerpo)}</div><div class="meta">${hora(a.fecha)}</div></div>${a.url_destino && !String(a.url_destino).startsWith('#') ? `<div class="acciones"><button aria-label="Abrir"><svg class="i" viewBox="0 0 24 24"><path d="M7 17L17 7M9 7h8v8"/></svg></button></div>` : ''}</div>`;
  });
  $('lector-lista').innerHTML = html;
  $('lector-lista').querySelectorAll('.aviso').forEach(el => el.onclick = async () => {
    const a = avisos.find(x => x.id === el.dataset.id);
    if (!a.leido) { a.leido = true; el.classList.remove('nuevo'); api('lector_marcar_leido', { token_lector: S.lectorToken, id: a.id }, { silencioso: true }); }
    if (a.url_destino && !String(a.url_destino).startsWith('#')) window.open(a.url_destino, '_blank');
  });
}
async function suscribirPushLector() {
  try {
    const reg = await navigator.serviceWorker.ready;
    let sub = await reg.pushManager.getSubscription();
    if (!sub) { const v = await api('vapid', {}, { silencioso: true }); if (!v.ok || !v.clave) return; sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64aUint8(v.clave) }); }
    const r = await api('lector_suscribir_push', { token_lector: S.lectorToken, suscripcion: sub.toJSON(), dispositivo: dispositivo() }, { silencioso: true });
    if (r.ok) $('lector-banner-push').hidden = true;
  } catch (e) { console.warn('push lector', e); }
}
$('btn-lector-push').onclick = async () => {
  const p = await Notification.requestPermission();
  if (p === 'granted') { await suscribirPushLector(); toast('Avisos activados', 'ok'); } else { localStorage.setItem('ingeco_push_no', '1'); $('lector-banner-push').hidden = true; }
};
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && !S.token && S.lectorToken) verLector(); });

// ───────────────────────── Arranque ─────────────────────────
(async function arrancar() {
  if (/\/index\.html$/.test(location.pathname)) { location.replace(location.pathname.replace(/index\.html$/, '') + location.search + location.hash); return; }
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('sw.js').catch(() => { });
    navigator.serviceWorker.addEventListener('message', e => { if (e.data && e.data.tipo === 'push') refrescar(true); });
  }
  traerFallasDelShell();
  if (/^#(ver|sesion|error)\//.test(location.hash)) { enrutar(); return; }
  if (/[#&]id_token=|[#&]error=/.test(location.hash)) { if (await procesarRetornoGoogle()) return; }
  if (!S.token) {
    if (/^#modulo\//.test(location.hash)) try { sessionStorage.setItem('ingeco_destino', location.hash); } catch (e) { }
    if (S.lectorToken) { verLector(); return; } mostrarVista('login'); return;
  }
  // Arranque rápido con el perfil cacheado; se valida en segundo plano.
  try { S.perfil = JSON.parse(localStorage.getItem('ingeco_perfil') || 'null'); } catch (e) { S.perfil = null; }
  if (S.perfil) { entrar(); return; }
  const r = await api('perfil');
  if (!r.ok) { cerrarSesionLocal(); mostrarVista('login'); return; }
  guardarPerfil(r);
  entrar();
})();
