/* Tablero del Inicio en la compu: cifras del día, buscador y sistemas más usados.
   Funciones puras (probadas en tests/tablero.test.mjs) + la lectura de datos. El dibujo lo hace app.js. */
'use strict';
const Tablero = (() => {
  const URL_CIFRAS = 'https://ingeco-plataforma.vercel.app/api/cifras';
  const URL_CLIMA = 'https://api.open-meteo.com/v1/forecast?latitude=-26.83&longitude=-65.2&current=temperature_2m&timezone=America%2FArgentina%2FTucuman';
  const CLAVE = 'ingeco_tablero2', DURA = 10 * 60 * 1000;
  const MAXIMO = 4;   // más el clima
  const esNum = v => typeof v === 'number' && isFinite(v);
  const fmt = n => Math.round(n).toLocaleString('es-AR');
  const llano = s => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();

  /** Cifras de la cabecera: una de cada sistema (primero los que la persona más usa); si sobra lugar, la segunda de alguno.
      `lista` ya viene del servidor solo con los sistemas habilitados. Un dato que no llegó no se muestra. */
  function cifras(lista, clima, uso) {
    const orden = (lista || []).filter(c => esNum(c.valor)).map((c, i, l) => ({ c, i, vuelta: l.slice(0, i).filter(x => x.sistema === c.sistema).length, uso: uso[c.sistema] || 0 }));
    orden.sort((a, b) => a.vuelta - b.vuelta || b.uso - a.uso || a.i - b.i);
    const r = orden.slice(0, MAXIMO).map(({ c }) => ({ valor: fmt(c.valor) + (c.unidad ? ' ' + c.unidad : ''), rotulo: c.rotulo, sistema: c.sistema }));
    const t = clima && clima.current && clima.current.temperature_2m;
    if (esNum(t)) r.push({ valor: Math.round(t) + '°', rotulo: 'ahora en Tucumán', sistema: '' });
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
  async function pedir(url, cuerpo) {
    const c = new AbortController(), t = setTimeout(() => c.abort(), 15000);
    try { const r = await fetch(url, cuerpo ? { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify(cuerpo), signal: c.signal } : { signal: c.signal }); return r.ok ? await r.json() : null; } catch (e) { return null; } finally { clearTimeout(t); }
  }
  const enCurso = {};
  /** Datos de la cabecera, 10 minutos guardados y solo para quien tiene los mismos permisos. El servidor decide qué manda según el pase. */
  function traer(codigos, pase) {
    const para = codigos.slice().sort().join();
    try { const g = JSON.parse(localStorage.getItem(CLAVE) || 'null'); if (g && g.para === para && Date.now() - g.t < DURA) return Promise.resolve(g.datos); } catch (e) { }
    const k = para + '|' + pase;
    if (!enCurso[k]) enCurso[k] = Promise.all([pase ? pedir(URL_CIFRAS, { pase }) : null, pedir(URL_CLIMA)]).then(([r, clima]) => {
      const datos = { lista: (r && r.cifras) || [], clima };
      if (r && r.ok && !r.incompleto && clima) try { localStorage.setItem(CLAVE, JSON.stringify({ t: Date.now(), para, datos })); } catch (e) { }
      return datos;
    }).finally(() => { delete enCurso[k]; });
    return enCurso[k];
  }
  return { cifras, filtrar, masUsados, traer };
})();
if (typeof module !== 'undefined') module.exports = Tablero;
