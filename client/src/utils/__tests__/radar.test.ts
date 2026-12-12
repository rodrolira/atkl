import { describe, expect, test } from 'vitest';
import {
  cambioDeTempo, fichaPrensa, formatoTiempo, hayJobsActivos, mesesContinuos, porcentaje, ticksLimpios, tipoDeAudio,
  tramoEnLinea,
} from '../radar';

describe('mesesContinuos', () => {
  test('rellena con cero los meses sin detecciones, cruzando el año', () => {
    expect(
      mesesContinuos([
        { mes: '2025-11', detecciones: 2, sets: 1 },
        { mes: '2026-02', detecciones: 5, sets: 3 },
      ])
    ).toEqual([
      { mes: '2025-11', detecciones: 2, sets: 1 },
      { mes: '2025-12', detecciones: 0, sets: 0 },
      { mes: '2026-01', detecciones: 0, sets: 0 },
      { mes: '2026-02', detecciones: 5, sets: 3 },
    ]);
  });

  test('vacío queda vacío', () => expect(mesesContinuos([])).toEqual([]));
});

describe('ticksLimpios', () => {
  test.each([
    [0, [0, 1]],
    [3, [0, 1, 2, 3]],
    [7, [0, 2, 4, 6, 8]],
    [37, [0, 10, 20, 30, 40]],
    [120, [0, 50, 100, 150]],
  ])('máximo %s → %j', (max, esperado) => expect(ticksLimpios(max)).toEqual(esperado));
});

describe('fichaPrensa', () => {
  const t = (clave: string, o?: Record<string, unknown>) => (o ? `${clave} ${JSON.stringify(o)}` : clave);

  test('arma la frase y las líneas, sin las que no tienen dato', () => {
    const texto = fichaPrensa(
      {
        track: 'Ritual', artista: 'Ksenia', dj: 'DJ Prueba', set: 'Cierre', evento: null,
        fecha: '2026-11-28', inicio_s: 2832, fin_s: 3010, isrc: null, enlace: 'https://example.com/s',
      },
      t
    );
    const lineas = texto.split('\n');
    expect(lineas[0]).toBe('radar.ficha.titulo');
    expect(lineas[1]).toContain('"minuto":"47:12"');
    expect(texto).toContain('radar.ficha.tramo {"inicio":"47:12","fin":"50:10"}');
    expect(texto).toContain('https://example.com/s');
    expect(texto).not.toContain('radar.ficha.isrc');
    expect(texto).not.toContain('radar.ficha.evento');
  });
});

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
