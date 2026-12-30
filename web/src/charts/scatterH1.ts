import * as d3 from 'd3';
import type { AppDataset, Municipio } from '../types';
import { announceSR, AppStore, fmtDec, fmtInt, fmtSci } from '../state/store';

type H1MainMode = 'hexbin' | 'scatter';
type H1SecondaryMetric = 'pension' | 'var10a';

interface HexBin {
  key: string;
  cx: number;
  cy: number;
  items: Municipio[];
  medDist: number;
  medInd: number;
  nH1: number;
}

interface SummaryQuantiles {
  n: number;
  p10: number;
  q1: number;
  median: number;
  q3: number;
  p90: number;
}

const X_MIN = 7500;
const X_MAX = 26000;
const Y_MIN = 0;
const Y_MAX = 70;
const VAR10_CLAMP = 45;
const SQRT3 = Math.sqrt(3);

function computeQuantiles(values: number[]): SummaryQuantiles | null {
  if (values.length === 0) return null;
  const s = [...values].sort((a, b) => a - b);
  return {
    n: s.length,
    p10: d3.quantileSorted(s, 0.1) ?? s[0],
    q1: d3.quantileSorted(s, 0.25) ?? s[0],
    median: d3.quantileSorted(s, 0.5) ?? s[0],
    q3: d3.quantileSorted(s, 0.75) ?? s[s.length - 1],
    p90: d3.quantileSorted(s, 0.9) ?? s[s.length - 1],
  };
}

function buildHexPath(r: number): string {
  const pts: string[] = [];
  for (let i = 0; i < 6; i++) {
    const ang = (Math.PI / 3) * i - Math.PI / 6;
    pts.push(`${(r * Math.cos(ang)).toFixed(2)},${(r * Math.sin(ang)).toFixed(2)}`);
  }
  return `M${pts.join('L')}Z`;
}

function hexbinPoints(
  points: Array<{ m: Municipio; x: number; y: number }>,
  radius: number
): HexBin[] {
  const dx = radius * SQRT3;
  const dy = radius * 1.5;
  const bins = new Map<string, { cx: number; cy: number; items: Municipio[] }>();

  for (const p of points) {
    let py = p.y / dy;
    let pj = Math.round(py);
    let px = p.x / dx - (pj & 1) * 0.5;
    let pi = Math.round(px);
    const py1 = py - pj;

    if (Math.abs(py1) * 3 > 1) {
      const px1 = px - pi;
      const pi2 = pi + (px < pi ? -1 : 1) / 2;
      const pj2 = pj + (py < pj ? -1 : 1);
      const px2 = px - pi2;
      const py2 = py - pj2;
      if ((px1 * dx) ** 2 + (py1 * dy) ** 2 > (px2 * dx) ** 2 + (py2 * dy) ** 2) {
        pi = pi2 + (pj & 1 ? 1 : -1) / 2;
        pj = pj2;
      }
    }

    const cx = (pi + (pj & 1) * 0.5) * dx;
    const cy = pj * dy;
    const key = `${pi}_${pj}`;
    let bin = bins.get(key);
    if (!bin) {
      bin = { cx, cy, items: [] };
      bins.set(key, bin);
    }
    bin.items.push(p.m);
  }

  const out: HexBin[] = [];
  for (const [key, b] of bins.entries()) {
    const dists = b.items.map((m) => m.dist_hosp_km).sort((a, z) => a - z);
    const inds = b.items.map((m) => m.ind_aislamiento).sort((a, z) => a - z);
    let nH1 = 0;
    for (const m of b.items) {
      if (m.es_doble_penalizacion_h1) nH1++;
    }
    out.push({
      key,
      cx: b.cx,
      cy: b.cy,
      items: b.items,
      medDist: d3.quantileSorted(dists, 0.5) ?? 0,
      medInd: d3.quantileSorted(inds, 0.5) ?? 0,
      nH1,
    });
  }
  return out;
}

function positionTooltip(tt: HTMLElement, clientX: number, clientY: number): void {
  tt.hidden = false;
  const pad = 14;
  const rect = tt.getBoundingClientRect();
  let left = clientX + pad;
  let top = clientY + pad;
  if (left + rect.width > window.innerWidth - 10) {
    left = Math.max(10, clientX - rect.width - pad);
  }
  if (top + rect.height > window.innerHeight - 10) {
    top = Math.max(10, clientY - rect.height - pad);
  }
  tt.style.left = `${left}px`;
  tt.style.top = `${top}px`;
}

export function initScatterH1(
  container: HTMLElement,
  dataset: AppDataset,
  store: AppStore
): { destroy: () => void } {
  let mode: H1MainMode = 'hexbin';
  let secMetric: H1SecondaryMetric = 'pension';
  let attenuateImputed = store.getState().attenuateImputed;
  let brushIds: Set<string> | null = store.getState().filters.brushIds;
  let selectedHexKey: string | null = null;

  const q1Renta = dataset.meta.calibracion.q1_renta;
  const validInFrame = dataset.municipios.filter(
    (m) =>
      Number.isFinite(m.renta_media_per) &&
      Number.isFinite(m.tasa_envejecim) &&
      m.renta_media_per >= X_MIN &&
      m.renta_media_per <= X_MAX &&
      m.tasa_envejecim >= Y_MIN &&
      m.tasa_envejecim <= Y_MAX
  );
  const aboveXMaxCount = dataset.municipios.filter(
    (m) => Number.isFinite(m.renta_media_per) && m.renta_media_per > X_MAX
  ).length;
  const aboveYMaxCount = dataset.municipios.filter(
    (m) => Number.isFinite(m.tasa_envejecim) && m.tasa_envejecim > Y_MAX
  ).length;
  const minRentaReal = d3.min(dataset.municipios, (m) => m.renta_media_per) ?? X_MIN;
  const foralCount = dataset.municipios.filter((m) => m.flag_pension_foral_na).length;
  const imputedPensionCount = dataset.municipios.filter((m) => m.flag_pension_imputada).length;

  container.innerHTML = `
    <div class="chart-toolbar">
      <div class="btn-group" role="group" aria-label="Modo de visualización H1">
        <button type="button" class="btn-toggle" data-h1-mode="hexbin" aria-pressed="true">Hexbin SVG (densidad)</button>
        <button type="button" class="btn-toggle" data-h1-mode="scatter" aria-pressed="false">Scatter Canvas (brushing)</button>
      </div>
      <div class="btn-group" role="group" aria-label="Variable del panel secundario H1">
        <button type="button" class="btn-toggle" data-h1-sec="pension" aria-pressed="true">Peso pensiones (%)</button>
        <button type="button" class="btn-toggle" data-h1-sec="var10a" aria-pressed="false">Var. pob. 10 años (±45 %)</button>
      </div>
      <label class="check-inline" id="h1-imp-label">
        <input type="checkbox" id="h1-attenuate-chk" />
        Atenuar/excluir imputados ADRH (${fmtInt(imputedPensionCount)})
      </label>
      <button type="button" id="h1-clear-brush" class="btn-clear" disabled>Limpiar brushing</button>
    </div>

    <div class="h1-grid">
      <div class="h1-main-panel">
        <div class="panel-subtitle">
          <strong>Renta neta anual (€/pers.) vs. Envejecimiento (&ge;65 años)</strong> · Color: distancia al hospital (0–70 km)
        </div>
        <div id="h1-plot-stage" class="h1-plot-stage"></div>
        <div class="chart-footnote">
          Dominio acotado a X [${fmtInt(X_MIN)}, ${fmtInt(X_MAX)}] € e Y [${Y_MIN}, ${Y_MAX}] % (mínimo real: ${fmtInt(minRentaReal)} €;
          fuera de encuadre: ${fmtInt(aboveXMaxCount)} municipios &gt; ${fmtInt(X_MAX)} € y ${fmtInt(aboveYMaxCount)} &gt; ${Y_MAX} % de envejecimiento) · Correlación global renta–distancia &rho; = 0,000;
          gradiente vertical envejecimiento–distancia &rho; = +0,563.
        </div>
      </div>

      <div class="h1-side-panel">
        <div class="panel-subtitle" id="h1-side-title">
          <strong>Contraste secundario: % ingresos por pensiones</strong>
        </div>
        <div id="h1-side-stage" class="h1-side-stage"></div>
        <div id="h1-side-note" class="callout-note"></div>
      </div>
    </div>

    <div id="h1-kpi-audit" class="kpi-strip h1-kpi-strip" aria-live="polite"></div>
  `;

  const plotStage = container.querySelector<HTMLDivElement>('#h1-plot-stage')!;
  const sideStage = container.querySelector<HTMLDivElement>('#h1-side-stage')!;
  const sideTitle = container.querySelector<HTMLDivElement>('#h1-side-title')!;
  const sideNote = container.querySelector<HTMLDivElement>('#h1-side-note')!;
  const kpiAudit = container.querySelector<HTMLDivElement>('#h1-kpi-audit')!;
  const clearBrushBtn = container.querySelector<HTMLButtonElement>('#h1-clear-brush')!;
  const attChk = container.querySelector<HTMLInputElement>('#h1-attenuate-chk')!;
  const impLabel = container.querySelector<HTMLLabelElement>('#h1-imp-label')!;

  const colorDist = d3.scaleSequential(d3.interpolateYlOrRd).domain([0, 70]).clamp(true);

  let currentBrushBehavior: d3.BrushBehavior<unknown> | null = null;
  let currentBrushGroup: d3.Selection<SVGGElement, unknown, null, undefined> | null = null;

  function renderAuditKpis(): void {
    const h1 = dataset.meta.h1;
    const brushList = brushIds
      ? dataset.municipios.filter((m) => brushIds!.has(m.cod_ine))
      : null;

    if (brushList && brushList.length > 0) {
      const dists = brushList.map((m) => m.dist_hosp_km).sort((a, b) => a - b);
      const envs = brushList.map((m) => m.tasa_envejecim).sort((a, b) => a - b);
      const pobSum = d3.sum(brushList, (m) => m.pob_total);
      const nDes = brushList.filter((m) => m.es_desierto_hosp).length;
      const nH1 = brushList.filter((m) => m.es_doble_penalizacion_h1).length;
      kpiAudit.innerHTML = `
        <div class="kpi-box kpi-box-accent">
          <span class="kpi-label">Selección activa (Brushing)</span>
          <span class="kpi-val">${fmtInt(brushList.length)} mun.</span>
          <span class="kpi-sub">${fmtInt(pobSum)} hab. · ${fmtInt(nH1)} en cuadrante H1</span>
        </div>
        <div class="kpi-box">
          <span class="kpi-label">Distancia mediana selección</span>
          <span class="kpi-val">${fmtDec(d3.quantileSorted(dists, 0.5) ?? 0, 2)} km</span>
          <span class="kpi-sub">${fmtInt(nDes)} en desierto hospitalario</span>
        </div>
        <div class="kpi-box">
          <span class="kpi-label">Envejecimiento mediano selección</span>
          <span class="kpi-val">${fmtDec(d3.quantileSorted(envs, 0.5) ?? 0, 1)} %</span>
          <span class="kpi-sub">Sincronizado con el mapa coroplético</span>
        </div>
      `;
    } else {
      kpiAudit.innerHTML = `
        <div class="kpi-box">
          <span class="kpi-label">Cuadrante crítico H1 (&gt;35 % y &le;Q1)</span>
          <span class="kpi-val">${fmtInt(h1.n_grupo)} mun.</span>
          <span class="kpi-sub">${fmtInt(h1.pob_grupo)} hab. · Q1 = ${fmtInt(q1Renta)} €</span>
        </div>
        <div class="kpi-box">
          <span class="kpi-label">Distancia mediana (H1 vs. Resto)</span>
          <span class="kpi-val">${fmtDec(h1.dist_med_grupo, 2)} vs. ${fmtDec(h1.dist_med_resto, 2)} km</span>
          <span class="kpi-sub">Mann-Whitney p = ${fmtSci(h1.p_value)}</span>
        </div>
        <div class="kpi-box">
          <span class="kpi-label">Pensiones y caída decenal (H1)</span>
          <span class="kpi-val">${fmtDec(h1.pension_med_grupo, 1)} % · ${fmtDec(h1.var10a_med_grupo, 1)} %</span>
          <span class="kpi-sub">vs. ${fmtDec(h1.pension_med_resto, 1)} % y ${fmtDec(h1.var10a_med_resto, 1)} % en el resto</span>
        </div>
      `;
    }
  }

  function renderMainPlot(): void {
    const rect = plotStage.getBoundingClientRect();
    const width = Math.max(360, Math.round(rect.width));
    const height = 400;
    const margin = { top: 20, right: 20, bottom: 44, left: 52 };
    const iw = width - margin.left - margin.right;
    const ih = height - margin.top - margin.bottom;

    const xScale = d3.scaleLinear().domain([X_MIN, X_MAX]).range([0, iw]);
    const yScale = d3.scaleLinear().domain([Y_MIN, Y_MAX]).range([ih, 0]);

    plotStage.innerHTML = '';
    currentBrushBehavior = null;
    currentBrushGroup = null;

    if (mode === 'scatter') {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const canvas = document.createElement('canvas');
      canvas.className = 'h1-canvas';
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(height * dpr);
      canvas.style.width = `${width}px`;
      canvas.style.height = `${height}px`;
      plotStage.appendChild(canvas);

      const ctx = canvas.getContext('2d')!;
      const drawCanvasPoints = (activeBrush: Set<string> | null): void => {
        ctx.save();
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        ctx.clearRect(0, 0, width, height);
        ctx.translate(margin.left, margin.top);

        // Dibujar primero atenuados, luego activos para claridad visual
        for (const m of validInFrame) {
          const isIn = !activeBrush || activeBrush.has(m.cod_ine);
          if (activeBrush && isIn) continue;
          const px = xScale(m.renta_media_per);
          const py = yScale(m.tasa_envejecim);
          ctx.beginPath();
          ctx.arc(px, py, activeBrush ? 1.8 : 2.2, 0, Math.PI * 2);
          ctx.fillStyle = activeBrush ? 'rgba(148, 163, 184, 0.32)' : colorDist(m.dist_hosp_km);
          ctx.globalAlpha = activeBrush ? 1 : 0.72;
          ctx.fill();
        }

        if (activeBrush) {
          ctx.globalAlpha = 0.88;
          for (const m of validInFrame) {
            if (!activeBrush.has(m.cod_ine)) continue;
            const px = xScale(m.renta_media_per);
            const py = yScale(m.tasa_envejecim);
            ctx.beginPath();
            ctx.arc(px, py, 2.5, 0, Math.PI * 2);
            ctx.fillStyle = colorDist(m.dist_hosp_km);
            ctx.fill();
          }
        }
        ctx.restore();
      };

      drawCanvasPoints(brushIds);

      const svg = d3
        .select(plotStage)
        .append('svg')
        .attr('class', 'h1-svg-overlay')
        .attr('width', width)
        .attr('height', height)
        .attr('role', 'img')
        .attr('aria-label', 'Gráfico de dispersión interactivo con brushing: renta frente a envejecimiento');

      const g = svg.append('g').attr('transform', `translate(${margin.left},${margin.top})`);
      drawAxesAndQuadrant(g, xScale, yScale, iw, ih);

      // Quadtree para hover rápido en Canvas
      const quadtree = d3
        .quadtree<Municipio>()
        .x((m) => xScale(m.renta_media_per))
        .y((m) => yScale(m.tasa_envejecim))
        .addAll(validInFrame);

      const hoverDot = g
        .append('circle')
        .attr('r', 5)
        .attr('fill', 'none')
        .attr('stroke', '#0f172a')
        .attr('stroke-width', 2)
        .style('display', 'none')
        .style('pointer-events', 'none');

      const brush = d3
        .brush<unknown>()
        .extent([
          [0, 0],
          [iw, ih],
        ])
        .on('brush end', (event: d3.D3BrushEvent<unknown>) => {
          const sel = event.selection;
          if (!sel || !Array.isArray(sel) || !Array.isArray(sel[0]) || !Array.isArray(sel[1])) {
            if (event.type === 'end' && brushIds !== null) {
              brushIds = null;
              clearBrushBtn.disabled = true;
              drawCanvasPoints(null);
              store.setBrushIds(null);
              renderSecondaryPanel();
              renderAuditKpis();
            }
            return;
          }
          const [[x0, y0], [x1, y1]] = sel as [[number, number], [number, number]];
          const nextIds = new Set<string>();
          for (const m of validInFrame) {
            const px = xScale(m.renta_media_per);
            const py = yScale(m.tasa_envejecim);
            if (px >= x0 && px <= x1 && py >= y0 && py <= y1) {
              nextIds.add(m.cod_ine);
            }
          }
          brushIds = nextIds.size > 0 ? nextIds : null;
          clearBrushBtn.disabled = brushIds === null;
          drawCanvasPoints(brushIds);
          if (event.type === 'end') {
            store.setBrushIds(brushIds);
            renderSecondaryPanel();
            renderAuditKpis();
          }
        });

      currentBrushBehavior = brush;
      const gBrush = g.append('g').attr('class', 'h1-brush').call(brush);
      currentBrushGroup = gBrush;

      gBrush.on('pointermove', (ev: PointerEvent) => {
        if (ev.buttons > 0) return;
        const [mx, my] = d3.pointer(ev, g.node());
        const nearest = quadtree.find(mx, my, 12);
        const tt = document.getElementById('tooltip');
        if (!nearest || !tt) {
          hoverDot.style('display', 'none');
          if (tt) tt.hidden = true;
          return;
        }
        hoverDot
          .attr('cx', xScale(nearest.renta_media_per))
          .attr('cy', yScale(nearest.tasa_envejecim))
          .style('display', null);

        tt.innerHTML = `
          <div class="tt-head">${nearest.nombre_mun}</div>
          <div class="tt-sub">${nearest.provincia} (${nearest.ccaa})</div>
          <dl class="tt-grid">
            <dt>Renta neta/pers.</dt><dd>${fmtInt(nearest.renta_media_per)} €</dd>
            <dt>Envejecimiento ≥65</dt><dd>${fmtDec(nearest.tasa_envejecim, 1)} %</dd>
            <dt>Dist. hospital</dt><dd>${fmtDec(nearest.dist_hosp_km, 2)} km</dd>
            <dt>Peso pensiones</dt><dd>${nearest.pct_ing_pension !== null ? `${fmtDec(nearest.pct_ing_pension, 1)} %` : 'NaN (foral)'}</dd>
            <dt>Var. pob. 10a</dt><dd>${nearest.var_pob_10a !== null ? `${fmtDec(nearest.var_pob_10a, 1)} %` : 'N/D'}</dd>
          </dl>
        `;
        positionTooltip(tt, ev.clientX, ev.clientY);
      });

      gBrush.on('pointerleave', () => {
        hoverDot.style('display', 'none');
        const tt = document.getElementById('tooltip');
        if (tt) tt.hidden = true;
      });
    } else {
      // MODO HEXBIN SVG (por defecto)
      const svg = d3
        .select(plotStage)
        .append('svg')
        .attr('width', width)
        .attr('height', height)
        .attr('role', 'img')
        .attr('aria-label', 'Mapa hexagonal de densidad: renta media frente a envejecimiento, coloreado por distancia hospitalaria mediana');

      const g = svg.append('g').attr('transform', `translate(${margin.left},${margin.top})`);

      // Clip interior
      const clipId = 'h1-hex-clip';
      svg
        .append('defs')
        .append('clipPath')
        .attr('id', clipId)
        .append('rect')
        .attr('width', iw)
        .attr('height', ih);

      const hexRadius = Math.max(7.5, Math.min(11, iw / 58));
      const hexPathD = buildHexPath(hexRadius - 0.5);
      const pts = validInFrame.map((m) => ({
        m,
        x: xScale(m.renta_media_per),
        y: yScale(m.tasa_envejecim),
      }));
      const bins = hexbinPoints(pts, hexRadius);

      const gHex = g.append('g').attr('clip-path', `url(#${clipId})`);
      const hexSel = gHex
        .selectAll<SVGPathElement, HexBin>('path.hex-cell')
        .data(bins, (d) => d.key)
        .join('path')
        .attr('class', 'hex-cell')
        .attr('d', hexPathD)
        .attr('transform', (d) => `translate(${d.cx.toFixed(1)},${d.cy.toFixed(1)})`)
        .attr('fill', (d) => colorDist(d.medDist))
        .style('cursor', 'pointer');

      const applyHexSelectionStyle = (): void => {
        hexSel
          .attr('fill-opacity', (d) => {
            const base = Math.min(0.95, 0.42 + Math.log10(d.items.length + 1) * 0.35);
            if (!selectedHexKey) return base;
            return d.key === selectedHexKey ? 1 : Math.min(0.32, base * 0.45);
          })
          .attr('stroke', (d) => {
            if (selectedHexKey && d.key === selectedHexKey) return '#0f172a';
            return d.nH1 > 0 ? '#7f1d1d' : '#ffffff';
          })
          .attr('stroke-width', (d) => {
            if (selectedHexKey && d.key === selectedHexKey) return 2.6;
            return d.nH1 > 0 ? 1.15 : 0.6;
          });

        if (selectedHexKey) {
          hexSel.filter((d) => d.key === selectedHexKey).raise();
        }
      };

      applyHexSelectionStyle();

      hexSel
        .on('pointermove', (ev: PointerEvent, d: HexBin) => {
          const tt = document.getElementById('tooltip');
          if (!tt) return;
          tt.innerHTML = `
            <div class="tt-head">Celda hexagonal (${fmtInt(d.items.length)} mun.)</div>
            <div class="tt-sub">Clic para filtrar estos municipios en el mapa</div>
            <dl class="tt-grid">
              <dt>Dist. mediana hospital</dt><dd>${fmtDec(d.medDist, 2)} km</dd>
              <dt>Índice aislamiento med.</dt><dd>${fmtDec(d.medInd, 2)} / 100</dd>
              <dt>En cuadrante crítico H1</dt><dd>${fmtInt(d.nH1)} (${fmtDec((d.nH1 / d.items.length) * 100, 0)} %)</dd>
            </dl>
          `;
          positionTooltip(tt, ev.clientX, ev.clientY);
        })
        .on('pointerleave', () => {
          const tt = document.getElementById('tooltip');
          if (tt) tt.hidden = true;
        })
        .on('click', (_ev: MouseEvent, d: HexBin) => {
          if (selectedHexKey === d.key) {
            selectedHexKey = null;
            brushIds = null;
            clearBrushBtn.disabled = true;
            applyHexSelectionStyle();
            store.setBrushIds(null);
            renderSecondaryPanel();
            renderAuditKpis();
            announceSR('Selección de celda hexagonal limpiada.');
            return;
          }
          selectedHexKey = d.key;
          const ids = new Set(d.items.map((m) => m.cod_ine));
          brushIds = ids;
          clearBrushBtn.disabled = false;
          applyHexSelectionStyle();
          store.setBrushIds(ids);
          renderSecondaryPanel();
          renderAuditKpis();
          announceSR(`Celda hexagonal seleccionada: ${fmtInt(d.items.length)} municipios filtrados.`);
        });

      drawAxesAndQuadrant(g, xScale, yScale, iw, ih);
    }
  }

  function drawAxesAndQuadrant(
    g: d3.Selection<SVGGElement, unknown, null, undefined>,
    xScale: d3.ScaleLinear<number, number>,
    yScale: d3.ScaleLinear<number, number>,
    iw: number,
    ih: number
  ): void {
    // Cuadrante crítico H1 (X <= Q1, Y >= 35)
    const q1x = xScale(q1Renta);
    const env35y = yScale(35);

    g.append('rect')
      .attr('x', 0)
      .attr('y', 0)
      .attr('width', Math.max(0, q1x))
      .attr('height', Math.max(0, env35y))
      .attr('fill', '#b91c1c')
      .attr('fill-opacity', 0.08)
      .attr('stroke', '#b91c1c')
      .attr('stroke-width', 1.4)
      .attr('stroke-dasharray', '5 4')
      .style('pointer-events', 'none');

    g.append('text')
      .attr('x', 8)
      .attr('y', 16)
      .attr('fill', '#991b1b')
      .attr('font-size', 11)
      .attr('font-weight', 700)
      .style('pointer-events', 'none')
      .text(`Cuadrante crítico H1 (${fmtInt(dataset.meta.h1.n_grupo)} mun.)`);

    g.append('line')
      .attr('x1', q1x)
      .attr('x2', q1x)
      .attr('y1', 0)
      .attr('y2', ih)
      .attr('stroke', '#64748b')
      .attr('stroke-dasharray', '3 3')
      .style('pointer-events', 'none');

    g.append('text')
      .attr('x', q1x + 5)
      .attr('y', ih - 6)
      .attr('fill', '#334155')
      .attr('font-size', 10.5)
      .attr('font-weight', 600)
      .style('pointer-events', 'none')
      .text(`Q1 = ${fmtInt(q1Renta)} €`);

    g.append('line')
      .attr('x1', 0)
      .attr('x2', iw)
      .attr('y1', env35y)
      .attr('y2', env35y)
      .attr('stroke', '#64748b')
      .attr('stroke-dasharray', '3 3')
      .style('pointer-events', 'none');

    g.append('text')
      .attr('x', iw - 4)
      .attr('y', env35y - 5)
      .attr('text-anchor', 'end')
      .attr('fill', '#334155')
      .attr('font-size', 10.5)
      .attr('font-weight', 600)
      .style('pointer-events', 'none')
      .text('Envejecim. 35 %');

    // Ejes
    g.append('g')
      .attr('transform', `translate(0,${ih})`)
      .call(
        d3
          .axisBottom(xScale)
          .ticks(6)
          .tickFormat((d) => `${fmtInt(Number(d) / 1000)}k €`)
      )
      .selectAll('text')
      .attr('font-size', 11);

    g.append('g')
      .call(
        d3
          .axisLeft(yScale)
          .ticks(7)
          .tickFormat((d) => `${d} %`)
      )
      .selectAll('text')
      .attr('font-size', 11);

    g.append('text')
      .attr('x', iw / 2)
      .attr('y', ih + 36)
      .attr('text-anchor', 'middle')
      .attr('font-size', 11.5)
      .attr('font-weight', 600)
      .attr('fill', '#1e293b')
      .text('Renta neta media por persona (€/año)');

    g.append('text')
      .attr('transform', 'rotate(-90)')
      .attr('x', -ih / 2)
      .attr('y', -38)
      .attr('text-anchor', 'middle')
      .attr('font-size', 11.5)
      .attr('font-weight', 600)
      .attr('fill', '#1e293b')
      .text('Población ≥65 años (%)');
  }

  function renderSecondaryPanel(): void {
    const rect = sideStage.getBoundingClientRect();
    const width = Math.max(260, Math.round(rect.width));
    const height = 270;
    const margin = { top: 22, right: 18, bottom: 42, left: 18 };
    const iw = width - margin.left - margin.right;
    const ih = height - margin.top - margin.bottom;

    impLabel.style.display = secMetric === 'pension' ? 'inline-flex' : 'none';

    const extractValues = (items: Municipio[]): number[] => {
      if (secMetric === 'pension') {
        const vals: number[] = [];
        for (const m of items) {
          if (m.pct_ing_pension === null || !Number.isFinite(m.pct_ing_pension)) continue;
          if (attenuateImputed && m.flag_pension_imputada) continue;
          vals.push(m.pct_ing_pension);
        }
        return vals;
      }
      const vals: number[] = [];
      for (const m of items) {
        if (m.var_pob_10a === null || !Number.isFinite(m.var_pob_10a)) continue;
        vals.push(Math.max(-VAR10_CLAMP, Math.min(VAR10_CLAMP, m.var_pob_10a)));
      }
      return vals;
    };

    const h1Items = dataset.municipios.filter((m) => m.es_doble_penalizacion_h1);
    const restoItems = dataset.municipios.filter((m) => !m.es_doble_penalizacion_h1);
    const brushItems = brushIds
      ? dataset.municipios.filter((m) => brushIds!.has(m.cod_ine))
      : [];

    const groups: Array<{
      label: string;
      color: string;
      stats: SummaryQuantiles | null;
    }> = [
      { label: 'Cuadrante H1', color: '#b91c1c', stats: computeQuantiles(extractValues(h1Items)) },
      { label: 'Resto España', color: '#0072b2', stats: computeQuantiles(extractValues(restoItems)) },
    ];
    if (brushItems.length > 0) {
      groups.push({
        label: 'Selección brush',
        color: '#0f766e',
        stats: computeQuantiles(extractValues(brushItems)),
      });
    }

    const domain: [number, number] = secMetric === 'pension' ? [0, 70] : [-VAR10_CLAMP, VAR10_CLAMP];
    const xScale = d3.scaleLinear().domain(domain).range([0, iw]);
    const yScale = d3
      .scaleBand<string>()
      .domain(groups.map((g) => g.label))
      .range([0, ih])
      .padding(0.35);

    sideTitle.innerHTML =
      secMetric === 'pension'
        ? '<strong>Contraste secundario: % ingresos por pensiones</strong>'
        : '<strong>Contraste secundario: variación poblacional 10 años</strong>';

    sideNote.innerHTML =
      secMetric === 'pension'
        ? `<strong>Aviso foral e imputación:</strong> ${fmtInt(foralCount)} municipios del País Vasco figuran como <code>NaN</code> (0 en H1 y 0 en desiertos). ${
            attenuateImputed
              ? `Excluidos los ${fmtInt(imputedPensionCount)} registros imputados por secreto ADRH.`
              : `Incluye ${fmtInt(imputedPensionCount)} registros imputados por mediana provincial/tramo (activa el filtro superior para auditar sin imputados).`
          }`
        : `<strong>Escala truncada a ±${VAR10_CLAMP} %:</strong> controla la volatilidad de micropueblos. Correlación global variación decenal vs. distancia hospitalaria: &rho; = &minus;0,472.`;

    sideStage.innerHTML = '';
    const svg = d3
      .select(sideStage)
      .append('svg')
      .attr('width', width)
      .attr('height', height)
      .attr('role', 'img')
      .attr('aria-label', 'Comparativa de distribución por cuantiles entre cuadrante H1 y resto de España');

    const g = svg.append('g').attr('transform', `translate(${margin.left},${margin.top})`);

    if (secMetric === 'var10a') {
      const zeroX = xScale(0);
      g.append('line')
        .attr('x1', zeroX)
        .attr('x2', zeroX)
        .attr('y1', 0)
        .attr('y2', ih)
        .attr('stroke', '#475569')
        .attr('stroke-dasharray', '3 3');
    }

    for (const grp of groups) {
      const yTop = yScale(grp.label) ?? 0;
      const bandH = yScale.bandwidth();
      const yMid = yTop + bandH / 2;

      g.append('text')
        .attr('x', 0)
        .attr('y', yTop - 4)
        .attr('font-size', 11.5)
        .attr('font-weight', 700)
        .attr('fill', grp.color)
        .text(
          grp.stats
            ? `${grp.label} (n=${fmtInt(grp.stats.n)} · med. ${fmtDec(grp.stats.median, 1)} %)`
            : `${grp.label} (sin datos)`
        );

      if (!grp.stats) continue;
      const st = grp.stats;

      // Bigotes P10 - P90
      g.append('line')
        .attr('x1', xScale(st.p10))
        .attr('x2', xScale(st.p90))
        .attr('y1', yMid)
        .attr('y2', yMid)
        .attr('stroke', grp.color)
        .attr('stroke-width', 2);

      // Caja Q1 - Q3
      g.append('rect')
        .attr('x', xScale(st.q1))
        .attr('y', yTop + bandH * 0.18)
        .attr('width', Math.max(2, xScale(st.q3) - xScale(st.q1)))
        .attr('height', bandH * 0.64)
        .attr('rx', 3)
        .attr('fill', grp.color)
        .attr('fill-opacity', 0.25)
        .attr('stroke', grp.color)
        .attr('stroke-width', 1.6);

      // Mediana
      g.append('line')
        .attr('x1', xScale(st.median))
        .attr('x2', xScale(st.median))
        .attr('y1', yTop + bandH * 0.12)
        .attr('y2', yTop + bandH * 0.88)
        .attr('stroke', '#0f172a')
        .attr('stroke-width', 2.5);
    }

    g.append('g')
      .attr('transform', `translate(0,${ih})`)
      .call(
        d3
          .axisBottom(xScale)
          .ticks(5)
          .tickFormat((d) => `${d} %`)
      )
      .selectAll('text')
      .attr('font-size', 10.5);

    g.append('text')
      .attr('x', iw / 2)
      .attr('y', ih + 34)
      .attr('text-anchor', 'middle')
      .attr('font-size', 11)
      .attr('font-weight', 600)
      .attr('fill', '#334155')
      .text('Barras: P10–P90 · Caja: Q1–Q3 · Línea negra: Mediana');
  }

  // Eventos de barra de herramientas
  container.querySelectorAll<HTMLButtonElement>('button[data-h1-mode]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const next = btn.dataset.h1Mode as H1MainMode;
      if (next === mode) return;
      mode = next;
      container.querySelectorAll<HTMLButtonElement>('button[data-h1-mode]').forEach((b) => {
        b.setAttribute('aria-pressed', b.dataset.h1Mode === mode ? 'true' : 'false');
      });
      renderMainPlot();
      announceSR(
        mode === 'hexbin'
          ? 'Vista H1 cambiada a mapa hexagonal SVG.'
          : 'Vista H1 cambiada a dispersión Canvas con brushing interactivo.'
      );
    });
  });

  container.querySelectorAll<HTMLButtonElement>('button[data-h1-sec]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const next = btn.dataset.h1Sec as H1SecondaryMetric;
      if (next === secMetric) return;
      secMetric = next;
      container.querySelectorAll<HTMLButtonElement>('button[data-h1-sec]').forEach((b) => {
        b.setAttribute('aria-pressed', b.dataset.h1Sec === secMetric ? 'true' : 'false');
      });
      renderSecondaryPanel();
    });
  });

  attChk.checked = attenuateImputed;
  attChk.addEventListener('change', () => {
    attenuateImputed = attChk.checked;
    store.setViewOption('attenuateImputed', attenuateImputed);
    renderSecondaryPanel();
  });

  clearBrushBtn.addEventListener('click', () => {
    brushIds = null;
    selectedHexKey = null;
    clearBrushBtn.disabled = true;
    if (currentBrushBehavior && currentBrushGroup) {
      currentBrushGroup.call(currentBrushBehavior.move, null);
    }
    store.setBrushIds(null);
    if (mode === 'hexbin') renderMainPlot();
    renderSecondaryPanel();
    renderAuditKpis();
  });

  const unsub = store.subscribe((state, topics) => {
    if (topics.has('filters') && state.filters.brushIds !== brushIds) {
      brushIds = state.filters.brushIds;
      if (brushIds === null) selectedHexKey = null;
      clearBrushBtn.disabled = brushIds === null;
      renderMainPlot();
      renderSecondaryPanel();
      renderAuditKpis();
    }
  });

  let lastWidth = Math.round(container.getBoundingClientRect().width);
  const ro = new ResizeObserver(() => {
    const nextWidth = Math.round(container.getBoundingClientRect().width);
    if (nextWidth === lastWidth || nextWidth < 100) return;
    lastWidth = nextWidth;
    renderMainPlot();
    renderSecondaryPanel();
  });
  ro.observe(container);

  renderMainPlot();
  renderSecondaryPanel();
  renderAuditKpis();

  return {
    destroy: () => {
      ro.disconnect();
      unsub();
    },
  };
}