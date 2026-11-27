'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { franja, aMinutos, normalizarDias, detectarPatrones, elegirRaite } = require('../lib/ritmo');

test('franja agrupa en bloques de media hora', () => {
  assert.equal(franja(7 * 60), '07:00');
  assert.equal(franja(7 * 60 + 29), '07:00');
  assert.equal(franja(7 * 60 + 30), '07:30');
  assert.equal(franja(18 * 60 + 55), '18:30');
});

test('aMinutos acepta solo HH:MM válido', () => {
  assert.equal(aMinutos('07:45'), 465);
  for (const malo of ['7:45', '24:00', '07:60', '', null, 'abc']) assert.equal(aMinutos(malo), null);
});

test('normalizarDias exige enteros únicos entre lunes y sábado', () => {
  assert.deepEqual(normalizarDias([5, 1, 3]), [1, 3, 5]);
  for (const malo of [[], [0], [7], [1, 1], ['a'], [1.5], 'x', null, [1, 2, 3, 4, 5, 6, 6]]) assert.equal(normalizarDias(malo), null);
});

test('detectarPatrones reconoce el hábito y ordena por frecuencia', () => {
  const filas = [
    { origin: 'San Pedro Cholula', direction: 'to_utp', dow: 1, minutos: 7 * 60 + 10, n: 2 },
    { origin: 'san pedro cholula', direction: 'to_utp', dow: 3, minutos: 7 * 60 + 5, n: 1 },
    { origin: 'Atlixco', direction: 'to_utp', dow: 2, minutos: 9 * 60, n: 1 },
    { origin: 'San Pedro Cholula', direction: 'from_utp', dow: 5, minutos: 15 * 60, n: 2 },
    { origin: 'San Pedro Cholula', direction: 'to_utp', dow: 7, minutos: 7 * 60, n: 1 }
  ];
  const p = detectarPatrones(filas);
  assert.equal(p.length, 2);                       // Atlixco tiene una sola reserva: no es hábito
  assert.equal(p[0].time, '07:00');
  assert.equal(p[0].direction, 'to_utp');
  assert.deepEqual(p[0].days, [1, 3]);             // el domingo no cuenta como día de Ritmo
  assert.equal(p[0].total, 4);
  assert.equal(p[1].direction, 'from_utp');
  assert.ok(p[0].confidence > 0 && p[0].confidence <= 1);
});

test('elegirRaite toma el más cercano a la hora y descarta los fuera de ventana', () => {
  const c = [{ id: 1, minutes: 7 * 60 + 40 }, { id: 2, minutes: 7 * 60 + 10 }, { id: 3, minutes: 9 * 60 }];
  assert.equal(elegirRaite(c, 7 * 60).id, 2);
  assert.equal(elegirRaite([{ id: 3, minutes: 9 * 60 }], 7 * 60), null);
  assert.equal(elegirRaite([], 7 * 60), null);
});
