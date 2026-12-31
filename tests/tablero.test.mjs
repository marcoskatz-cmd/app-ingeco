import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const T = createRequire(import.meta.url)('../shell/tablero.js');
const serie = [100, 1, 2, 3, 4, 5, 6, 7.4].map(tn => ({ tn }));
const tv = h => ({ maquinas: { activas_hoy: h, activas_semana: 28, obras_activas: 12 }, asfalto: { serie } });
const TODO = ['TARJAS', 'ASFALTO'];
const clima = { current: { temperature_2m: 30.6 } };

test('cifras: día de trabajo, asfalto solo de los últimos 7 días', () => {
  assert.deepEqual(T.cifras(tv(14), clima, TODO).map(c => c.valor), ['14', '12', '28 t', '31°']);
});
test('cifras: día sin máquinas muestra la semana y lo dice', () => {
  assert.deepEqual(T.cifras(tv(0), clima, TODO)[0], { valor: '28', rotulo: 'máquinas activas en 7 días' });
});
test('cifras: lo que no llegó no se muestra', () => {
  assert.deepEqual(T.cifras(null, null, TODO), []);
  assert.deepEqual(T.cifras({ error: 'x' }, clima, TODO).map(c => c.valor), ['31°']);
  assert.deepEqual(T.cifras(tv(3), { current: {} }, TODO).length, 3);
});
const mods = [{ codigo: 'A', nombre: 'Tarja de equipos', url: 'x' }, { codigo: 'B', nombre: 'Gestión de planta', url: 'x' }, { codigo: 'C', nombre: 'Viejo', url: '' }];
test('filtrar: sin tildes, por palabras, vacío trae todo', () => {
  assert.deepEqual(T.filtrar(mods, 'GESTION planta').map(m => m.codigo), ['B']);
  assert.equal(T.filtrar(mods, '  ').length, 3);
  assert.equal(T.filtrar(mods, 'zzz').length, 0);
});
test('masUsados: ordena, limita y omite sin uso o sin dirección', () => {
  assert.deepEqual(T.masUsados(mods, { A: 1, B: 5, C: 9, Z: 3 }, 4).map(m => m.codigo), ['B', 'A']);
  assert.deepEqual(T.masUsados(mods, {}, 4), []);
});
test('cifras: cada una solo para quien tiene el sistema de donde sale', () => {
  const ve = codigos => T.cifras(tv(14), clima, codigos).map(c => c.valor);
  for (const c of ['INGECOV', 'MANTENIMIENTO', 'TARJAS']) assert.deepEqual(ve([c]), ['14', '12', '31°']);
  assert.deepEqual(ve(['ASFALTO', 'COMPRAS']), ['28 t', '31°']);
  assert.deepEqual(ve(['PAVIMAX', 'TARJA', 'TARJA_PERSONAL']), ['31°']);
  assert.deepEqual(ve([]), ['31°']);
});
