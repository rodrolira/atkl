import { describe, it, expect } from 'vitest';
import { imagenRecortada, portadaRelease } from '../utils';

const CLOUDINARY = 'https://res.cloudinary.com/dotfwyxwr/image/upload/v1700000000/atkl/artista.jpg';
const BANDCAMP = 'https://f4.bcbits.com/img/a3150673563_10.jpg';

describe('imagenRecortada', () => {
  it('mete el recorte con gravedad automática justo después de /upload/', () => {
    expect(imagenRecortada(CLOUDINARY)).toBe(
      'https://res.cloudinary.com/dotfwyxwr/image/upload/c_fill,g_auto,f_auto,q_auto,w_800,h_800/v1700000000/atkl/artista.jpg',
    );
  });

  it('respeta el lado que le pasen', () => {
    expect(imagenRecortada(CLOUDINARY, 400)).toContain('w_400,h_400');
  });

  // El placeholder se sirve desde /public: si le pegáramos la transformación
  // quedaría una ruta inexistente y la tarjeta se mostraría sin imagen.
  it('deja pasar el placeholder local y cualquier URL que no sea de Cloudinary', () => {
    expect(imagenRecortada('/images/placeholder.svg')).toBe('/images/placeholder.svg');
    expect(imagenRecortada('https://ejemplo.com/foto.jpg')).toBe('https://ejemplo.com/foto.jpg');
  });

  it('no encadena un segundo recorte sobre una URL ya transformada', () => {
    const yaRecortada = imagenRecortada(CLOUDINARY) as string;

    expect(imagenRecortada(yaRecortada)).toBe(yaRecortada);
  });

  it('devuelve null cuando el artista no tiene imagen', () => {
    expect(imagenRecortada(undefined)).toBeNull();
    expect(imagenRecortada('')).toBeNull();
  });
});

describe('portadaRelease', () => {
  // _10 es 1200x1200 (554 KB) y _16 es 700x700 (86 KB) para la misma portada.
  // Con 15 lanzamientos en la grilla, la diferencia son 7 MB.
  it('baja la variante de Bandcamp a la que entra en la tarjeta', () => {
    expect(portadaRelease(BANDCAMP)).toBe('https://f4.bcbits.com/img/a3150673563_16.jpg');
  });

  it('usa la variante chica cuando se pide un lado de tarjeta móvil', () => {
    expect(portadaRelease(BANDCAMP, 350)).toBe('https://f4.bcbits.com/img/a3150673563_2.jpg');
  });

  // Bandcamp no acepta anchos arbitrarios, solo sus sufijos: pedirle 701 no
  // puede terminar en una URL inventada.
  it('no inventa sufijos de Bandcamp', () => {
    expect(portadaRelease(BANDCAMP, 701)).toBe('https://f4.bcbits.com/img/a3150673563_16.jpg');
  });

  it('reescribir una portada ya reducida la deja igual', () => {
    const yaReducida = portadaRelease(BANDCAMP) as string;

    expect(portadaRelease(yaReducida)).toBe(yaReducida);
  });

  // Las portadas subidas desde el panel admin van a Cloudinary, no a Bandcamp.
  it('manda las portadas de Cloudinary por el recorte de Cloudinary', () => {
    expect(portadaRelease(CLOUDINARY)).toContain('c_fill,g_auto,f_auto,q_auto,w_700,h_700');
  });

  it('deja pasar el placeholder local y cualquier URL ajena', () => {
    expect(portadaRelease('/images/placeholder.svg')).toBe('/images/placeholder.svg');
    expect(portadaRelease('https://ejemplo.com/portada.jpg')).toBe('https://ejemplo.com/portada.jpg');
  });

  it('devuelve null cuando el lanzamiento no tiene portada', () => {
    expect(portadaRelease(undefined)).toBeNull();
    expect(portadaRelease('')).toBeNull();
  });
});
