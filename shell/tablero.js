/* Tablero del Inicio en la compu: cifras del día, buscador y sistemas más usados.
   Funciones puras (probadas en tests/tablero.test.mjs) + la lectura de datos. El dibujo lo hace app.js. */
'use strict';
const Tablero = (() => {
  const URL_TV = 'https://ingeco-plataforma.vercel.app/api/tv';
  const URL_CLIMA = 'https://api.open-meteo.com/v1/forecast?latitude=-26.83&longitude=-65.2&current=temperature_2m&timezone=America%2FArgentina%2FTucuman';
  const CLAVE = 'ingeco_tablero', DURA = 10 * 60 * 1000;
  // De qué sistemas sale cada cifra: la ve quien tiene alguno habilitado. El clima es para todos.
  const DE_MAQUINAS = ['INGECOV', 'MANTENIMIENTO', 'TARJAS'], DE_ASFALTO = ['ASFALTO'];
  const tiene = (codigos, lista) => lista.some(c => codigos.includes(c));
  const esNum = v => typeof v === 'number' && isFinite(v);
  const fmt = n => Math.round(n).toLocaleString('es-AR');
  const llano = s => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();

  /** Cifras de la cabecera según los sistemas de la persona. Un dato que no llegó no se muestra. */
  function cifras(tv, clima, codigos) {
    const r = [], m = tiene(codigos, DE_MAQUINAS) && tv && tv.maquinas, a = tiene(codigos, DE_ASFALTO) && tv && tv.asfalto, t = clima && clima.current && clima.current.temperature_2m;
    if (m && esNum(m.activas_hoy) && m.activas_hoy > 0) r.push({ valor: fmt(m.activas_hoy), rotulo: 'máquinas trabajando hoy' });
    else if (m && esNum(m.activas_semana)) r.push({ valor: fmt(m.activas_semana), rotulo: 'máquinas activas en 7 días' });
    if (m && esNum(m.obras_activas)) r.push({ valor: fmt(m.obras_activas), rotulo: 'obras con equipos' });
    if (a && Array.isArray(a.serie) && a.serie.length) r.push({ valor: fmt(a.serie.slice(-7).reduce((s, d) => s + (Number(d.tn) || 0), 0)) + ' t', rotulo: 'asfalto en 7 días' });
    if (esNum(t)) r.push({ valor: Math.round(t) + '°', rotulo: 'ahora en Tucumán' });
    return r;
  }
  /** Sistemas que contienen todas las palabras buscadas, sin importar tildes ni mayúsculas. */
  function filtrar(mods, texto) {
    const palabras = llano(texto).split(/\s+/).filter(Boolean);
    return mods.filter(m => { const donde = llano(m.nombre + ' ' + (m.descripcion_corta || '')); return palabras.every(p => donde.includes(p)); });
  }
  function masUsados(mods, uso, n) {
    return mods.filter(m => m.url && uso[m.codigo] > 0).sort((a, b) => uso[b.codigo] - uso[a.codigo]).slice(0, n);
  }
  async function pedir(url) {
    const c = new AbortController(), t = setTimeout(() => c.abort(), 15000);
    try { const r = await fetch(url, { signal: c.signal }); return r.ok ? await r.json() : null; } catch (e) { return null; } finally { clearTimeout(t); }
  }
  const enCurso = {};
  /** Cifras listas para mostrar; se guardan 10 minutos, y solo sirven para quien tiene los mismos permisos. */
  function traer(codigos) {
    const conTv = tiene(codigos, DE_MAQUINAS.concat(DE_ASFALTO));
    const para = DE_MAQUINAS.concat(DE_ASFALTO).filter(c => codigos.includes(c)).join();
    try { const g = JSON.parse(localStorage.getItem(CLAVE) || 'null'); if (g && g.para === para && Date.now() - g.t < DURA) return Promise.resolve(g.cifras); } catch (e) { }
    if (!enCurso[para]) enCurso[para] = Promise.all([conTv ? pedir(URL_TV) : null, pedir(URL_CLIMA)]).then(([tv, clima]) => {
      const c = cifras(tv, clima, codigos);
      if ((tv || !conTv) && clima) try { localStorage.setItem(CLAVE, JSON.stringify({ t: Date.now(), para, cifras: c })); } catch (e) { }
      return c;
    }).finally(() => { delete enCurso[para]; });
    return enCurso[para];
  }
  return { cifras, filtrar, masUsados, traer };
})();
if (typeof module !== 'undefined') module.exports = Tablero;
