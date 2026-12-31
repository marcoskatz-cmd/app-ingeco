import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const T = createRequire(import.meta.url)('../shell/tablero.js');
const c = (sistema, valor, unidad = '') => ({ sistema, valor, unidad, rotulo: 'x' });
const clima = { current: { temperature_2m: 30.6 } };
const LISTA = [c('COMPRAS', 12), c('AUTOVIAS', 1623, 't'), c('TARJAS', 28), c('TARJAS', 11), c('PAVIMAX', 3), c('EXPEDIENTES', 10)];
const ve = (lista, cl, uso) => T.cifras(lista, cl, uso || {}).map(x => x.valor);

test('cifras: una por sistema, hasta cuatro, más el clima', () => {
  assert.deepEqual(ve(LISTA, clima), ['12', '1.623 t', '28', '3', '31°']);
});
test('cifras: primero los sistemas más usados', () => {
  assert.deepEqual(ve(LISTA, clima, { EXPEDIENTES: 9, PAVIMAX: 2 }), ['10', '3', '12', '1.623 t', '31°']);
});
test('cifras: si sobra lugar entra la segunda de un sistema', () => {
  assert.deepEqual(ve([c('TARJAS', 28), c('TARJAS', 11), c('PAVIMAX', 3)], clima), ['28', '3', '11', '31°']);
});
test('cifras: lo que no llegó no se muestra; el cero sí', () => {
  assert.deepEqual(ve(null, null), []);
  assert.deepEqual(ve([c('PAVIMAX', null), c('COMPRAS', 0)], { current: {} }), ['0']);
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
