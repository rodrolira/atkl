// Detecciones confirmadas por mes: una serie, columnas. Sin leyenda (el título
// dice qué se grafica); el valor sale en el tooltip (hover y foco de teclado),
// en la etiqueta del máximo y en la tabla de datos.
import React, { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { mesesContinuos, PuntoMensual, ticksLimpios } from '@/utils/radar';

const ALTO = 200;
const MARGEN = { arriba: 20, abajo: 28, izquierda: 32, derecha: 8 };
const ANCHO_MAX_BARRA = 24;
const RADIO = 4;
const ETIQUETA_MIN_PX = 44; // ancho que necesita "nov 26" sin pisarse

/** Columna con el extremo de datos redondeado y la base recta, apoyada en la línea de base. */
const columna = (x: number, y: number, ancho: number, base: number) => {
  const r = Math.min(RADIO, ancho / 2, base - y);
  return `M${x},${base}V${y + r}Q${x},${y} ${x + r},${y}H${x + ancho - r}Q${x + ancho},${y} ${x + ancho},${y + r}V${base}Z`;
};

const GraficoMensual: React.FC<{ serie: PuntoMensual[] }> = ({ serie }) => {
  const { t, i18n } = useTranslation();
  const caja = useRef<HTMLDivElement>(null);
  const [ancho, setAncho] = useState(640);
  const [activo, setActivo] = useState<number | null>(null);
  const hayDatos = serie.length > 0;

  // Ancho real en px (no viewBox escalado): el texto del eje queda a 11 px también en el celular.
  useEffect(() => {
    const el = caja.current;
    if (!el) return undefined;
    const observador = new ResizeObserver(([e]) => setAncho(Math.max(280, e.contentRect.width)));
    observador.observe(el);
    return () => observador.disconnect();
  }, [hayDatos]);

  const puntos = mesesContinuos(serie);
  if (puntos.length === 0) return <p className="text-muted">{t('radar.rankings.sinDatos')}</p>;

  const formatoMes = new Intl.DateTimeFormat(i18n.language, { month: 'short', year: '2-digit', timeZone: 'UTC' });
  const nombreMes = (mes: string) => formatoMes.format(new Date(`${mes}-01T00:00:00Z`));

  const ticks = ticksLimpios(Math.max(...puntos.map((p) => p.detecciones)));
  const tope = ticks[ticks.length - 1];
  const base = ALTO - MARGEN.abajo;
  const y = (v: number) => base - (v / tope) * (base - MARGEN.arriba);
  const banda = (ancho - MARGEN.izquierda - MARGEN.derecha) / puntos.length;
  const barra = Math.min(ANCHO_MAX_BARRA, banda - 2); // 2 px de aire entre columnas vecinas
  const cadaCuanto = Math.ceil(ETIQUETA_MIN_PX / banda);
  const iMax = puntos.reduce((m, p, i) => (p.detecciones > puntos[m].detecciones ? i : m), 0);
  const punto = activo === null ? null : puntos[activo];

  return (
    <figure className="flex flex-col gap-2">
      <figcaption className="text-sm font-bold uppercase tracking-wide text-muted">{t('radar.rankings.evolucion')}</figcaption>
      <div ref={caja} className="relative w-full">
        <svg width={ancho} height={ALTO} role="img" aria-label={t('radar.rankings.evolucion')} className="block">
          {ticks.map((v) => (
            <g key={v}>
              <line x1={MARGEN.izquierda} x2={ancho - MARGEN.derecha} y1={y(v)} y2={y(v)} className="stroke-muted/25" strokeWidth={1} />
              <text x={MARGEN.izquierda - 6} y={y(v)} dy="0.32em" textAnchor="end" className="fill-muted text-[11px] tabular-nums">
                {v}
              </text>
            </g>
          ))}
          {puntos.map((p, i) => {
            const centro = MARGEN.izquierda + banda * (i + 0.5);
            return (
              <g
                key={p.mes}
                tabIndex={0}
                role="img"
                aria-label={t('radar.rankings.barra', {
                  mes: nombreMes(p.mes),
                  detecciones: t('radar.rankings.nDetecciones', { count: p.detecciones }),
                  sets: t('radar.rankings.nSets', { count: p.sets }),
                })}
                onPointerEnter={() => setActivo(i)}
                onPointerLeave={() => setActivo(null)}
                onFocus={() => setActivo(i)}
                onBlur={() => setActivo(null)}
                className="outline-none focus-visible:[&>rect]:stroke-text"
              >
                {/* Zona de toque: toda la banda, no solo la columna pintada. */}
                <rect x={centro - banda / 2} y={MARGEN.arriba} width={banda} height={base - MARGEN.arriba} fill="transparent" strokeWidth={1} />
                {p.detecciones > 0 && (
                  <path
                    d={columna(centro - barra / 2, y(p.detecciones), barra, base)}
                    className={activo === i ? 'fill-accent-hover' : 'fill-accent'}
                  />
                )}
                {i === iMax && p.detecciones > 0 && (
                  <text x={centro} y={y(p.detecciones) - 6} textAnchor="middle" className="fill-text text-[11px] font-bold tabular-nums">
                    {p.detecciones}
                  </text>
                )}
                {i % cadaCuanto === 0 && (
                  <text x={centro} y={base + 18} textAnchor="middle" className="fill-muted text-[11px]">
                    {nombreMes(p.mes)}
                  </text>
                )}
              </g>
            );
          })}
          <line x1={MARGEN.izquierda} x2={ancho - MARGEN.derecha} y1={base} y2={base} className="stroke-muted/50" strokeWidth={1} />
        </svg>
        {punto && activo !== null && (
          <div
            role="tooltip"
            className="pointer-events-none absolute z-10 -translate-x-1/2 whitespace-nowrap border border-muted/30 bg-bg px-3 py-2 text-left text-sm shadow-lg"
            style={{ left: MARGEN.izquierda + banda * (activo + 0.5), top: Math.max(0, y(punto.detecciones) - 64) }}
          >
            <p className="font-bold tabular-nums text-text">{t('radar.rankings.nDetecciones', { count: punto.detecciones })}</p>
            <p className="text-muted">
              {nombreMes(punto.mes)} · {t('radar.rankings.nSets', { count: punto.sets })}
            </p>
          </div>
        )}
      </div>
      <details className="text-sm">
        <summary className="cursor-pointer text-muted hover:text-text">{t('radar.rankings.verDatos')}</summary>
        <table className="mt-2 border-collapse text-left">
          <thead className="text-muted">
            <tr>
              <th className="px-3 py-1">{t('radar.rankings.mes')}</th>
              <th className="px-3 py-1 text-right">{t('radar.rankings.detecciones')}</th>
              <th className="px-3 py-1 text-right">{t('radar.rankings.sets')}</th>
            </tr>
          </thead>
          <tbody>
            {puntos.map((p) => (
              <tr key={p.mes} className="border-t border-muted/20">
                <td className="px-3 py-1">{nombreMes(p.mes)}</td>
                <td className="px-3 py-1 text-right tabular-nums">{p.detecciones}</td>
                <td className="px-3 py-1 text-right tabular-nums">{p.sets}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </details>
    </figure>
  );
};

export default GraficoMensual;
