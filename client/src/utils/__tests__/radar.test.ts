import { describe, expect, test } from 'vitest';
import { cambioDeTempo, formatoTiempo, hayJobsActivos, porcentaje, tipoDeAudio, tramoEnLinea } from '../radar';

describe('formatoTiempo', () => {
  test.each([
    [0, '0:00'],
    [75, '1:15'],
    [3723.9, '1:02:03'],
    [-4, '0:00'],
  ])('%s s → %s', (s, esperado) => expect(formatoTiempo(s)).toBe(esperado));
});

describe('tramoEnLinea', () => {
  test('proporcional a la duración del set', () => {
    expect(tramoEnLinea(1800, 2160, 3600)).toEqual({ left: 50, width: 10 });
  });

  test('un tramo de 5 s en un set de 2 h igual se ve', () => {
    expect(tramoEnLinea(100, 105, 7200).width).toBe(0.6);
  });

  test('no se sale por la derecha', () => {
    const { left, width } = tramoEnLinea(3590, 3700, 3600);
    expect(left + width).toBeLessThanOrEqual(100);
  });

  test('sin duración no dibuja nada', () => {
    expect(tramoEnLinea(10, 20, 0)).toEqual({ left: 0, width: 0 });
  });
});

describe('tipoDeAudio', () => {
  test('usa el MIME del navegador si es aceptado', () => {
    expect(tipoDeAudio({ name: 'x.mp3', type: 'audio/mpeg' })).toBe('audio/mpeg');
  });

  test('cae a la extensión cuando Windows no informa el tipo', () => {
    expect(tipoDeAudio({ name: 'Master Final.FLAC', type: '' })).toBe('audio/flac');
    expect(tipoDeAudio({ name: 'set.aif', type: '' })).toBe('audio/aiff');
  });

  test('rechaza lo que no es audio aceptado', () => {
    expect(tipoDeAudio({ name: 'cover.png', type: 'image/png' })).toBeNull();
    expect(tipoDeAudio({ name: 'set.ogg', type: 'audio/ogg' })).toBeNull();
  });
});

test('hayJobsActivos solo mira queued y running', () => {
  expect(hayJobsActivos([{ status: 'done' }, { status: 'failed' }])).toBe(false);
  expect(hayJobsActivos([{ status: 'done' }, { status: 'running' }])).toBe(true);
  expect(hayJobsActivos([])).toBe(false);
});

test('porcentaje y cambio de tempo', () => {
  expect(porcentaje(0.873)).toBe('87 %');
  expect(cambioDeTempo(1.04)).toBe('+4,0 %');
  expect(cambioDeTempo(0.92)).toBe('−8,0 %');
  expect(cambioDeTempo(1)).toBe('±0,0 %');
});
