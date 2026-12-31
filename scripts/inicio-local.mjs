// Vista local de la App con un usuario y avisos de prueba (las cifras de la cabecera son reales).
//   node scripts/inicio-local.mjs [puerto]      ?solo=ASFALTO,COMPRAS prueba con esos sistemas nada más
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
// Las cifras se calculan con el código de ingeco-plataforma y sus datos reales (solo lectura; conexión en su .env.prod).
const PLATAFORMA = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'ingeco-plataforma');
process.env.DATABASE_URL ||= (fs.readFileSync(path.join(PLATAFORMA, '.env.prod'), 'utf8').match(/^DATABASE_URL="?([^"\r\n]+)/m) || [])[1];
const { cifrasDe } = await import(pathToFileURL(path.join(PLATAFORMA, 'api', 'tv.js')));
const RAIZ = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'shell');
const TIPOS = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.json': 'application/json' };
const mod = (codigo, nombre) => ({ codigo, nombre, descripcion_corta: '', url: '/prueba.html', tipo: 'pwa', rol: 'USUARIO' });
const modulos = [mod('INGECOV', 'Mantenimiento de flota'), mod('DASHBOARD', 'Dashboard Ejecutivo'), mod('ASFALTO', 'Stock Asfalto Ammann'), mod('COMPRAS', 'Pedidos de compra'), mod('COMBUSTIBLE', 'Combustible'), mod('TRITURACION', 'Gestión de planta trituradora'), mod('INVENTARIOS', 'Inventarios de depósito'), mod('TARJAS', 'Tarja de equipos'), mod('TARJA_PERSONAL', 'Tarja de personal'), mod('EXPEDIENTES', 'Expedientes'), mod('LICITACIONES', 'Licitaciones'), mod('PAVIMAX', 'PAVIMAX'), mod('PAVIMAX_OP', 'PAVIMAX Planta'), mod('PEDIDOS_TERMINAL', 'Pedidos Terminal'), mod('LOCALES_TERMINAL', 'Locales Terminal'), mod('AUTOVIAS', 'Obra Autovías'), mod('PRESUPUESTADOR', 'Presupuestador'), { ...mod('AVISOS', 'Avisos'), rol: 'APROBADOR' }];
const hace = h => new Date(Date.now() - h * 3600e3).toISOString();
const avisos = [['Service próximo: equipo de prueba', 'INGECOV', 2], ['Pedido de prueba entregado', 'COMPRAS', 20], ['Falla cargada en una tarja', 'TARJAS', 27], ['Expediente con movimiento', 'EXPEDIENTES', 50]].map(([titulo, modulo, h], i) => ({ id: 'p' + i, titulo, cuerpo: 'Aviso de prueba', modulo, fecha: hace(h), leido: i > 1, url_destino: '' }));
const R = {
  perfil: () => ({ ok: true, pase: 'prueba', pase_exp: Date.now() + 9e6, legajo: '0', nombre_visible: 'Usuario Prueba', sector: 'Oficina', modulos, es_admin: true, desarrollador: true, bot: { habilitado: false } }),
  bandeja: () => ({ ok: true, avisos, total_sin_leer: avisos.filter(a => !a.leido).length, sin_leer: {} }),
  ticket: () => ({ ok: true, ticket: 'prueba', tk: 'prueba' }),
  marcar_leido: p => { avisos.forEach(a => { if ((p.ids || [p.id]).includes(a.id)) a.leido = true; }); return { ok: true }; },
  com_listar: () => ({ ok: true, mios: [], otros: [], pendientes: [{ id: 'c1', emisor: 'Persona de prueba', titulo: 'Corte de agua en el predio' }] })
};
http.createServer((q, s) => {
  const ruta = new URL(q.url, 'http://x').pathname;
  const solo = new URL(q.headers.referer || 'http://x').searchParams.get('solo');
  if (ruta === '/api/app') {
    let b = ''; q.on('data', d => b += d).on('end', () => { const j = JSON.parse(b || '{}'); s.setHeader('Content-Type', 'application/json'); const r = (R[j.accion] || (() => ({ ok: true })))(j.payload || {}); if (solo && r.modulos) r.modulos = r.modulos.filter(m => solo.split(',').includes(m.codigo)); s.end(JSON.stringify(r)); });
    return;
  }
  if (ruta === '/api/cifras') {
    const cods = modulos.map(m => m.codigo).filter(c => !solo || solo.split(',').includes(c));
    cifrasDe(cods).then(r => { s.setHeader('Content-Type', 'application/json'); s.end(JSON.stringify({ ok: true, ...r })); }, e => { console.error(e.message); s.statusCode = 500; s.end(); });
    return;
  }
  if (ruta === '/prueba.html') { s.setHeader('Content-Type', 'text/html; charset=utf-8'); return s.end('<p style="font:18px sans-serif;padding:24px">Acá abre el sistema (vista de prueba).</p>'); }
  const f = path.join(RAIZ, ruta === '/' ? 'index.html' : ruta);
  if (ruta === '/sw.js' || !f.startsWith(RAIZ + path.sep) || !fs.existsSync(f)) { s.statusCode = 404; return s.end(); }
  let c = fs.readFileSync(f);
  if (ruta === '/app.js') c = "localStorage.setItem('ingeco_token','prueba');\n" + String(c).replace('https://ingeco-plataforma.vercel.app/api/app', '/api/app');
  if (ruta === '/tablero.js') c = String(c).replace('https://ingeco-plataforma.vercel.app/api/cifras', '/api/cifras');
  s.setHeader('Content-Type', (TIPOS[path.extname(f)] || 'application/octet-stream') + '; charset=utf-8'); s.setHeader('Cache-Control', 'no-store'); s.end(c);
}).listen(Number(process.argv[2]) || 8850, '127.0.0.1');
