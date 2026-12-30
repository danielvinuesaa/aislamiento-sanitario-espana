import * as d3 from 'd3';
import type { AppDataset, CcaaResumenH3, TramoTamano } from '../types';
import { announceSR, AppStore, fmtDec, fmtInt } from '../state/store';

type H3BubbleXMode = 'densidad' | 'camas';
type H3RightView = 'dumbbell' | 'tramo';
type H3Preset = 'all' | 'gal_ast' | 'interior';

interface PlacedLabel {
  codauto: string;
  text: string;
  ax: number;
  ay: number;
  r: number;
  lx: number;
  ly: number;
  w: number;
  h: number;
}

const CEUTA_MELILLA = new Set(['18', '19']);
const PRESET_MAP: Record<H3Preset, Set<string> | null> = {
  all: null,
  gal_ast: new Set(['12', '03']), // Galicia, Asturias
  interior: new Set(['08', '07', '02']), // CLM, CyL, Aragón
};

const SHORT_CCAA: Record<string, string> = {
  '01': 'Andalucía',
  '02': 'Aragón',
  '03': 'Asturias',
  '04': 'Baleares',
  '05': 'Canarias',
  '06': 'Cantabria',
  '07': 'Castilla y León',
  '08': 'Castilla-La Mancha',
  '09': 'Cataluña',
  '10': 'C. Valenciana',
  '11': 'Extremadura',
  '12': 'Galicia',
  '13': 'Madrid',
  '14': 'Murcia',
  '15': 'Navarra',
  '16': 'País Vasco',
  '17': 'La Rioja',
  '18': 'Ceuta',
  '19': 'Melilla',
};

function shortName(c: { codauto: string; ccaa: string }): string {
  return SHORT_CCAA[c.codauto] ?? c.ccaa;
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

function resolveLabelCollisions(labels: PlacedLabel[], iw: number, ih: number): void {
  const padX = 6;
  const padY = 4;
  for (let iter = 0; iter < 140; iter++) {
    let moved = false;
    for (let i = 0; i < labels.length; i++) {
      const a = labels[i];
      for (let j = i + 1; j < labels.length; j++) {
        const b = labels[j];
        const overlapX = (a.w + b.w) / 2 + padX - Math.abs(a.lx - b.lx);
        const overlapY = (a.h + b.h) / 2 + padY - Math.abs(a.ly - b.ly);
        if (overlapX > 0 && overlapY > 0) {
          moved = true;
          if (overlapY < overlapX) {
            const dy = (a.ly <= b.ly ? -1 : 1) * (overlapY / 2 + 1.0);
            a.ly += dy;
            b.ly -= dy;
          } else {
            const dx = (a.lx <= b.lx ? -1 : 1) * (overlapX / 2 + 1.0);
            a.lx += dx;
            b.lx -= dx;
          }
        }
      }
      // Evitar solape con cualquier burbuja (propia y vecinas)
      for (let k = 0; k < labels.length; k++) {
        const bub = labels[k];
        const dxB = a.lx - bub.ax;
        const dyB = a.ly - bub.ay;
        const distB = Math.hypot(dxB, dyB);
        const minB = bub.r + a.h * 0.75;
        if (distB < minB) {
          moved = true;
          const push = (minB - distB) * 0.65;
          if (distB > 0.01) {
            a.lx += (dxB / distB) * push * 0.4;
            a.ly += (dyB / distB) * push;
          } else {
            a.ly -= push;
          }
        }
      }
      a.lx = Math.max(a.w / 2 + 2, Math.min(iw - a.w / 2 - 2, a.lx));
      a.ly = Math.max(a.h / 2 + 2, Math.min(ih - a.h / 2 - 2, a.ly));
    }
    if (!moved) break;
  }
}

export function initModelsH3(
  container: HTMLElement,
  dataset: AppDataset,
  store: AppStore
): { destroy: () => void } {
  let xMode: H3BubbleXMode = 'densidad';
  let includeCeutaMelilla = false;
  let rightView: H3RightView = 'dumbbell';
  let activeTramo: TramoTamano = '101-1.000';
  let activePreset: H3Preset = 'all';
  let hoveredCodauto: string | null = null;

  const tramos = dataset.meta.tramos_orden;

  container.innerHTML = `
    <div class="chart-toolbar">
      <div class="btn-group" role="group" aria-label="Eje X del panel de burbujas H3">
        <button type="button" class="btn-toggle" data-h3-x="densidad" aria-pressed="true">Eje X: Densidad (log10)</button>
        <button type="button" class="btn-toggle" data-h3-x="camas" aria-pressed="false">Eje X: Mediana camas</button>
      </div>
      <div class="btn-group" role="group" aria-label="Pares comparables destacados">
        <button type="button" class="btn-toggle" data-h3-preset="all" aria-pressed="true">Todas las CC.AA.</button>
        <button type="button" class="btn-toggle" data-h3-preset="gal_ast" aria-pressed="false">Galicia vs. Asturias</button>
        <button type="button" class="btn-toggle" data-h3-preset="interior" aria-pressed="false">CLM / CyL vs. Aragón</button>
      </div>
      <label class="check-inline">
        <input type="checkbox" id="h3-ceuta-chk" />
        Incluir Ceuta y Melilla
      </label>
      <div class="btn-group" role="group" aria-label="Vista del panel derecho H3">
        <button type="button" class="btn-toggle" data-h3-right="dumbbell" aria-pressed="true">Dumbbell SIAP (AP)</button>
        <button type="button" class="btn-toggle" data-h3-right="tramo" aria-pressed="false">Por tramo de tamaño</button>
      </div>
    </div>

    <div class="h3-grid">
      <div class="h3-panel">
        <div class="panel-subtitle">
          <strong>A · Arquitectura hospitalaria autonómica</strong> · Radio = mediana camas (catálogo 320 hosp.) · Color = envejecimiento ≥65
        </div>
        <div id="h3-bubble-stage" class="h3-stage"></div>
        <div class="chart-footnote">
          Distancia ponderada por población &ge;65 años (<code>dist_pond_65_km</code>). Pasa el cursor para sincronizar ambos paneles o haz clic en una CC.AA. para filtrarla en el explorador.
        </div>
      </div>

      <div class="h3-panel">
        <div class="h3-panel-head-row">
          <div class="panel-subtitle" id="h3-right-title">
            <strong>B · Artefacto SIAP: Consultorios vs. Centros totales de AP (×1.000 hab.)</strong>
          </div>
          <label id="h3-tramo-wrap" class="select-inline" hidden>
            Tramo:
            <select id="h3-tramo-select" aria-label="Seleccionar tramo poblacional">
              ${tramos.map((t) => `<option value="${t}" ${t === activeTramo ? 'selected' : ''}>${t} hab.</option>`).join('')}
            </select>
          </label>
        </div>
        <div id="h3-right-stage" class="h3-stage"></div>
        <div id="h3-right-note" class="callout-note"></div>
      </div>
    </div>
  `;

  const bubbleStage = container.querySelector<HTMLDivElement>('#h3-bubble-stage')!;
  const rightStage = container.querySelector<HTMLDivElement>('#h3-right-stage')!;
  const rightTitle = container.querySelector<HTMLDivElement>('#h3-right-title')!;
  const rightNote = container.querySelector<HTMLDivElement>('#h3-right-note')!;
  const tramoWrap = container.querySelector<HTMLLabelElement>('#h3-tramo-wrap')!;
  const tramoSelect = container.querySelector<HTMLSelectElement>('#h3-tramo-select')!;
  const ceutaChk = container.querySelector<HTMLInputElement>('#h3-ceuta-chk')!;

  const colorEnv = d3.scaleSequential(d3.interpolateBuPu).domain([13, 28]).clamp(true);

  function getActiveRows(): CcaaResumenH3[] {
    return dataset.ccaaH3.resumen_ccaa.filter(
      (r) => includeCeutaMelilla || !CEUTA_MELILLA.has(r.codauto)
    );
  }

  function isHighlighted(codauto: string): boolean {
    if (hoveredCodauto) return hoveredCodauto === codauto;
    const presetSet = PRESET_MAP[activePreset];
    return presetSet ? presetSet.has(codauto) : true;
  }

  function showCcaaTooltip(r: CcaaResumenH3, ev: PointerEvent): void {
    const tt = document.getElementById('tooltip');
    if (!tt) return;
    tt.innerHTML = `
      <div class="tt-head">${r.ccaa}</div>
      <div class="tt-sub">${fmtInt(r.n_municipios)} municipios · ${fmtInt(r.n_hospitales)} hospitales generales</div>
      <dl class="tt-grid">
        <dt>Dist. pond. pob. ≥65</dt><dd>${fmtDec(r.dist_pond_65_km, 2)} km</dd>
        <dt>Densidad pob.</dt><dd>${fmtDec(r.densidad_pob_ccaa, 1)} hab./km²</dd>
        <dt>Envejecimiento ≥65</dt><dd>${fmtDec(r.tasa_envejecim_ccaa, 1)} %</dd>
        <dt>Mediana camas/hosp.</dt><dd>${fmtInt(r.camas_hosp_mediana_cat)} camas</dd>
        <dt>% pob. ≥65 en desierto</dt><dd>${fmtDec(r.pct_pob65_desierto, 2)} %</dd>
        <dt>Consultorios / 1.000 h.</dt><dd>${fmtDec(r.consultorios_x1000_hab, 3)}</dd>
        <dt>Centros AP / 1.000 h.</dt><dd>${fmtDec(r.centros_ap_x1000_hab, 3)}</dd>
      </dl>
    `;
    positionTooltip(tt, ev.clientX, ev.clientY);
  }

  function hideTooltip(): void {
    const tt = document.getElementById('tooltip');
    if (tt) tt.hidden = true;
  }

  function applyLinkedHighlight(): void {
    d3.select(bubbleStage)
      .selectAll<SVGCircleElement, CcaaResumenH3>('circle.h3-bubble')
      .attr('fill-opacity', (d) => (isHighlighted(d.codauto) ? 0.9 : 0.2))
      .attr('stroke-width', (d) =>
        hoveredCodauto === d.codauto ? 2.6 : isHighlighted(d.codauto) ? 1.5 : 0.8
      );

    d3.select(bubbleStage)
      .selectAll<SVGTextElement, PlacedLabel>('text.h3-bubble-label')
      .attr('opacity', (d) => (isHighlighted(d.codauto) ? 1 : 0.35));

    d3.select(rightStage)
      .selectAll<SVGGElement, { codauto: string }>('g.h3-row')
      .attr('opacity', (d) => (isHighlighted(d.codauto) ? 1 : 0.28));
  }

  function renderBubblePanel(): void {
    const rows = getActiveRows();
    const rect = bubbleStage.getBoundingClientRect();
    const width = Math.max(320, Math.round(rect.width));
    const height = 430;
    const margin = { top: 22, right: 24, bottom: 48, left: 52 };
    const iw = width - margin.left - margin.right;
    const ih = height - margin.top - margin.bottom;

    const maxY = Math.ceil((d3.max(rows, (r) => r.dist_pond_65_km) ?? 18) + 2);
    const yScale = d3.scaleLinear().domain([0, maxY]).range([ih, 0]);

    const minDens = d3.min(rows, (r) => r.densidad_pob_ccaa) ?? 20;
    const maxDens = d3.max(rows, (r) => r.densidad_pob_ccaa) ?? 1000;
    const xScaleLog = d3
      .scaleLog()
      .domain([
        Math.min(18, Math.max(12, minDens * 0.78)),
        Math.max(includeCeutaMelilla ? 5500 : 1100, maxDens * 1.25),
      ])
      .range([0, iw]);

    const xScaleLin = d3
      .scaleLinear()
      .domain([0, (d3.max(rows, (r) => r.camas_hosp_mediana_cat) ?? 550) * 1.12])
      .range([0, iw]);

    const xOf = (r: CcaaResumenH3): number =>
      xMode === 'densidad'
        ? xScaleLog(Math.max(1, r.densidad_pob_ccaa))
        : xScaleLin(r.camas_hosp_mediana_cat);

    const rScale = d3
      .scaleSqrt()
      .domain([0, d3.max(dataset.ccaaH3.resumen_ccaa, (r) => r.camas_hosp_mediana_cat) ?? 500])
      .range([5, 22]);

    bubbleStage.innerHTML = '';
    const svg = d3
      .select(bubbleStage)
      .append('svg')
      .attr('width', width)
      .attr('height', height)
      .attr('role', 'img')
      .attr('aria-label', 'Gráfico de burbujas por comunidad autónoma: densidad o capacidad hospitalaria frente a distancia ponderada para mayores de 65 años');

    const g = svg.append('g').attr('transform', `translate(${margin.left},${margin.top})`);

    // Rejilla
    g.append('g')
      .attr('class', 'chart-grid')
      .call(d3.axisLeft(yScale).ticks(6).tickSize(-iw).tickFormat(() => ''));

    // Línea de referencia nacional dist_pond_65
    const natDist65 = dataset.meta.nacionales.dist_pond_65_nac_km;
    if (Number.isFinite(natDist65)) {
      const ny = yScale(natDist65);
      g.append('line')
        .attr('x1', 0)
        .attr('x2', iw)
        .attr('y1', ny)
        .attr('y2', ny)
        .attr('stroke', '#475569')
        .attr('stroke-dasharray', '4 3');
      g.append('text')
        .attr('x', iw - 4)
        .attr('y', ny - 5)
        .attr('text-anchor', 'end')
        .attr('font-size', 10)
        .attr('font-weight', 600)
        .attr('fill', '#334155')
        .text(`Media España +65: ${fmtDec(natDist65, 2)} km`);
    }

    // Conector destacado si hay preset activo
    if (activePreset === 'gal_ast') {
      const gal = rows.find((r) => r.codauto === '12');
      const ast = rows.find((r) => r.codauto === '03');
      if (gal && ast) {
        g.append('line')
          .attr('x1', xOf(gal))
          .attr('y1', yScale(gal.dist_pond_65_km))
          .attr('x2', xOf(ast))
          .attr('y2', yScale(ast.dist_pond_65_km))
          .attr('stroke', '#0f766e')
          .attr('stroke-width', 2)
          .attr('stroke-dasharray', '4 3');
      }
    }

    // Burbujas ordenadas de mayor a menor radio para no tapar pequeñas
    const sorted = [...rows].sort((a, b) => b.camas_hosp_mediana_cat - a.camas_hosp_mediana_cat);

    g.selectAll('circle.h3-bubble')
      .data(sorted, (d) => (d as CcaaResumenH3).codauto)
      .join('circle')
      .attr('class', 'h3-bubble')
      .attr('cx', (d) => xOf(d))
      .attr('cy', (d) => yScale(d.dist_pond_65_km))
      .attr('r', (d) => rScale(d.camas_hosp_mediana_cat))
      .attr('fill', (d) => colorEnv(d.tasa_envejecim_ccaa))
      .attr('fill-opacity', (d) => (isHighlighted(d.codauto) ? 0.9 : 0.2))
      .attr('stroke', '#0f172a')
      .attr('stroke-width', (d) => (isHighlighted(d.codauto) ? 1.5 : 0.8))
      .style('cursor', 'pointer')
      .on('pointermove', (ev: PointerEvent, d: CcaaResumenH3) => {
        if (hoveredCodauto !== d.codauto) {
          hoveredCodauto = d.codauto;
          applyLinkedHighlight();
        }
        showCcaaTooltip(d, ev);
      })
      .on('pointerleave', () => {
        hoveredCodauto = null;
        applyLinkedHighlight();
        hideTooltip();
      })
      .on('click', (_ev: MouseEvent, d: CcaaResumenH3) => {
        const current = store.getState().filters.codauto;
        store.updateFilters({ codauto: current === d.codauto ? null : d.codauto });
      });

    // Etiquetas sin solape
    const labels: PlacedLabel[] = rows.map((r) => {
      const text = shortName(r);
      const ax = xOf(r);
      const ay = yScale(r.dist_pond_65_km);
      const rad = rScale(r.camas_hosp_mediana_cat);
      return {
        codauto: r.codauto,
        text,
        ax,
        ay,
        r: rad,
        lx: ax,
        ly: ay - rad - 6,
        w: text.length * 6.1 + 6,
        h: 13,
      };
    });
    resolveLabelCollisions(labels, iw, ih);

    // Líneas guía para etiquetas desplazadas
    g.selectAll('line.h3-leader')
      .data(labels.filter((l) => Math.hypot(l.lx - l.ax, l.ly - l.ay) > l.r + 12))
      .join('line')
      .attr('class', 'h3-leader')
      .attr('x1', (d) => d.ax)
      .attr('y1', (d) => d.ay)
      .attr('x2', (d) => d.lx)
      .attr('y2', (d) => d.ly)
      .attr('stroke', '#64748b')
      .attr('stroke-width', 0.8)
      .style('pointer-events', 'none');

    g.selectAll('text.h3-bubble-label')
      .data(labels, (d) => (d as PlacedLabel).codauto)
      .join('text')
      .attr('class', 'h3-bubble-label')
      .attr('x', (d) => d.lx)
      .attr('y', (d) => d.ly + 4)
      .attr('text-anchor', 'middle')
      .attr('font-size', 10.5)
      .attr('font-weight', 600)
      .attr('fill', '#0f172a')
      .attr('paint-order', 'stroke')
      .attr('stroke', '#ffffff')
      .attr('stroke-width', 3)
      .attr('opacity', (d) => (isHighlighted(d.codauto) ? 1 : 0.35))
      .style('pointer-events', 'none')
      .text((d) => d.text);

    // Ejes
    const logTicks = includeCeutaMelilla
      ? [20, 50, 100, 300, 1000, 5000]
      : [20, 50, 100, 200, 500, 1000];

    const xAxis =
      xMode === 'densidad'
        ? d3
            .axisBottom(xScaleLog)
            .tickValues(logTicks)
            .tickFormat((v) => fmtInt(Number(v)))
        : d3.axisBottom(xScaleLin).ticks(6);

    g.append('g')
      .attr('transform', `translate(0,${ih})`)
      .call(xAxis)
      .selectAll('text')
      .attr('font-size', 10.5);

    g.append('g')
      .call(
        d3
          .axisLeft(yScale)
          .ticks(6)
          .tickFormat((d) => `${d} km`)
      )
      .selectAll('text')
      .attr('font-size', 10.5);

    g.append('text')
      .attr('x', iw / 2)
      .attr('y', ih + 38)
      .attr('text-anchor', 'middle')
      .attr('font-size', 11.5)
      .attr('font-weight', 600)
      .attr('fill', '#1e293b')
      .text(
        xMode === 'densidad'
          ? 'Densidad de población autonómica (hab./km², escala log10)'
          : 'Capacidad mediana del hospital de agudos (camas, catálogo deduplicado)'
      );

    g.append('text')
      .attr('transform', 'rotate(-90)')
      .attr('x', -ih / 2)
      .attr('y', -38)
      .attr('text-anchor', 'middle')
      .attr('font-size', 11.5)
      .attr('font-weight', 600)
      .attr('fill', '#1e293b')
      .text('Distancia ponderada pob. ≥65 años (km)');
  }

  function renderDumbbellPanel(): void {
    tramoWrap.hidden = true;
    rightTitle.innerHTML =
      '<strong>B · Artefacto SIAP: Consultorios locales vs. Centros totales de AP (×1.000 hab.)</strong>';

    const rows = [...getActiveRows()].sort(
      (a, b) => b.centros_ap_x1000_hab - a.centros_ap_x1000_hab
    );

    const rect = rightStage.getBoundingClientRect();
    const width = Math.max(320, Math.round(rect.width));
    const height = 430;
    const margin = { top: 26, right: 24, bottom: 44, left: 122 };
    const iw = width - margin.left - margin.right;
    const ih = height - margin.top - margin.bottom;

    const maxX = Math.max(
      1.6,
      (d3.max(rows, (r) => Math.max(r.consultorios_x1000_hab, r.centros_ap_x1000_hab)) ?? 1.6) * 1.08
    );
    const xScale = d3.scaleLinear().domain([0, maxX]).range([0, iw]);
    const yScale = d3
      .scaleBand<string>()
      .domain(rows.map((r) => r.codauto))
      .range([0, ih])
      .padding(0.25);

    rightStage.innerHTML = '';
    const svg = d3
      .select(rightStage)
      .append('svg')
      .attr('width', width)
      .attr('height', height)
      .attr('role', 'img')
      .attr('aria-label', 'Gráfico dumbbell comparando consultorios locales frente a centros totales de atención primaria por cada 1.000 habitantes');

    const g = svg.append('g').attr('transform', `translate(${margin.left},${margin.top})`);

    // Leyenda compacta superior
    const leg = svg.append('g').attr('transform', `translate(${margin.left},12)`);
    leg.append('circle').attr('cx', 0).attr('cy', 0).attr('r', 4.5).attr('fill', '#d97706');
    leg
      .append('text')
      .attr('x', 8)
      .attr('y', 4)
      .attr('font-size', 10.5)
      .attr('font-weight', 600)
      .attr('fill', '#1e293b')
      .text('Solo consultorios');
    leg.append('circle').attr('cx', 112).attr('cy', 0).attr('r', 4.5).attr('fill', '#0f766e');
    leg
      .append('text')
      .attr('x', 120)
      .attr('y', 4)
      .attr('font-size', 10.5)
      .attr('font-weight', 600)
      .attr('fill', '#1e293b')
      .text('Centros totales AP (consultorios + centros de salud)');

    g.append('g')
      .attr('class', 'chart-grid')
      .attr('transform', `translate(0,${ih})`)
      .call(d3.axisBottom(xScale).ticks(5).tickSize(-ih).tickFormat(() => ''));

    const rowGroups = g
      .selectAll<SVGGElement, CcaaResumenH3>('g.h3-row')
      .data(rows, (d) => d.codauto)
      .join('g')
      .attr('class', 'h3-row')
      .attr('opacity', (d) => (isHighlighted(d.codauto) ? 1 : 0.28))
      .style('cursor', 'pointer')
      .on('pointermove', (ev: PointerEvent, d: CcaaResumenH3) => {
        if (hoveredCodauto !== d.codauto) {
          hoveredCodauto = d.codauto;
          applyLinkedHighlight();
        }
        showCcaaTooltip(d, ev);
      })
      .on('pointerleave', () => {
        hoveredCodauto = null;
        applyLinkedHighlight();
        hideTooltip();
      });

    rowGroups.each(function (d) {
      const rg = d3.select(this);
      const yMid = (yScale(d.codauto) ?? 0) + yScale.bandwidth() / 2;
      const xCons = xScale(d.consultorios_x1000_hab);
      const xAp = xScale(d.centros_ap_x1000_hab);

      // Barra invisible de hit-target
      rg.append('rect')
        .attr('x', -margin.left)
        .attr('y', yMid - yScale.bandwidth() / 2)
        .attr('width', width)
        .attr('height', yScale.bandwidth())
        .attr('fill', 'transparent');

      // Conector dumbbell
      rg.append('line')
        .attr('x1', xCons)
        .attr('x2', xAp)
        .attr('y1', yMid)
        .attr('y2', yMid)
        .attr('stroke', d.codauto === '12' ? '#b91c1c' : '#64748b')
        .attr('stroke-width', d.codauto === '12' ? 2.6 : 1.8);

      rg.append('circle')
        .attr('cx', xCons)
        .attr('cy', yMid)
        .attr('r', 4.5)
        .attr('fill', '#d97706')
        .attr('stroke', '#ffffff')
        .attr('stroke-width', 1);

      rg.append('circle')
        .attr('cx', xAp)
        .attr('cy', yMid)
        .attr('r', 4.8)
        .attr('fill', '#0f766e')
        .attr('stroke', '#ffffff')
        .attr('stroke-width', 1);

      // Etiqueta izquierda
      rg.append('text')
        .attr('x', -8)
        .attr('y', yMid + 4)
        .attr('text-anchor', 'end')
        .attr('font-size', 10.5)
        .attr('font-weight', d.codauto === '12' || d.codauto === '07' ? 700 : 500)
        .attr('fill', d.codauto === '12' ? '#991b1b' : '#1e293b')
        .text(shortName(d));

      // Anotación rápida en Galicia y CyL
      if (d.codauto === '12') {
        rg.append('text')
          .attr('x', xAp + 8)
          .attr('y', yMid + 3.5)
          .attr('font-size', 9.8)
          .attr('font-weight', 700)
          .attr('fill', '#991b1b')
          .text(`0,022 → ${fmtDec(d.centros_ap_x1000_hab, 3)} (86,8 % C. Salud)`);
      } else if (d.codauto === '07') {
        rg.append('text')
          .attr('x', xCons - 10)
          .attr('y', yMid + 3.5)
          .attr('text-anchor', 'end')
          .attr('font-size', 9.5)
          .attr('font-weight', 700)
          .attr('fill', '#115e59')
          .text(`${fmtDec(d.centros_ap_x1000_hab, 3)} AP · ${fmtDec(d.pct_pob65_desierto, 1)} % +65 desierto`);
      }
    });

    g.append('g')
      .attr('transform', `translate(0,${ih})`)
      .call(d3.axisBottom(xScale).ticks(5))
      .selectAll('text')
      .attr('font-size', 10.5);

    g.append('text')
      .attr('x', iw / 2)
      .attr('y', ih + 34)
      .attr('text-anchor', 'middle')
      .attr('font-size', 11)
      .attr('font-weight', 600)
      .attr('fill', '#1e293b')
      .text('Dispositivos de Atención Primaria por 1.000 habitantes');

    const gal = dataset.ccaaH3.resumen_ccaa.find((c) => c.codauto === '12');
    const cyl = dataset.ccaaH3.resumen_ccaa.find((c) => c.codauto === '07');
    rightNote.innerHTML = `<strong>Hallazgo SIAP:</strong> Galicia pasa de <strong>${gal ? fmtDec(gal.consultorios_x1000_hab, 3) : '0,022'}</strong> consultorios a <strong>${gal ? fmtDec(gal.centros_ap_x1000_hab, 3) : '0,170'}</strong> centros AP/1.000 hab. al incluir Centros de Salud (86,8 % de su red). En sentido opuesto, Castilla y León encabeza la capilaridad rural (<strong>${cyl ? fmtDec(cyl.centros_ap_x1000_hab, 3) : '1,600'}</strong>) pero mantiene al <strong>${cyl ? fmtDec(cyl.pct_pob65_desierto, 2) : '13,59'} %</strong> de sus mayores en desierto hospitalario.`;
  }

  function renderTramoPanel(): void {
    tramoWrap.hidden = false;
    rightTitle.innerHTML = `<strong>B · Distancia pond. +65 y % desiertos en tramo ${activeTramo} hab.</strong>`;

    const resumenMap = new Map(dataset.ccaaH3.resumen_ccaa.map((r) => [r.codauto, r]));
    const rows = dataset.ccaaH3.por_tramo
      .filter(
        (t) =>
          t.tramo_tamano === activeTramo &&
          t.n_mun > 0 &&
          (includeCeutaMelilla || !CEUTA_MELILLA.has(t.codauto))
      )
      .sort((a, b) => b.dist_pond_65_km - a.dist_pond_65_km);

    const rect = rightStage.getBoundingClientRect();
    const width = Math.max(320, Math.round(rect.width));
    const height = 430;
    const margin = { top: 18, right: 86, bottom: 44, left: 122 };
    const iw = width - margin.left - margin.right;
    const ih = height - margin.top - margin.bottom;

    if (rows.length === 0) {
      rightStage.innerHTML = `<p style="color:#475569;padding:1rem;">Sin comunidades con municipios en el tramo ${activeTramo}.</p>`;
      rightNote.textContent = '';
      return;
    }

    const maxX = Math.max(20, (d3.max(rows, (r) => r.dist_pond_65_km) ?? 40) * 1.12);
    const xScale = d3.scaleLinear().domain([0, maxX]).range([0, iw]);
    const yScale = d3
      .scaleBand<string>()
      .domain(rows.map((r) => r.codauto))
      .range([0, ih])
      .padding(0.24);

    rightStage.innerHTML = '';
    const svg = d3
      .select(rightStage)
      .append('svg')
      .attr('width', width)
      .attr('height', height)
      .attr('role', 'img')
      .attr('aria-label', `Distancia hospitalaria ponderada por población mayor de 65 años en el tramo ${activeTramo}`);

    const g = svg.append('g').attr('transform', `translate(${margin.left},${margin.top})`);

    g.append('g')
      .attr('class', 'chart-grid')
      .attr('transform', `translate(0,${ih})`)
      .call(d3.axisBottom(xScale).ticks(5).tickSize(-ih).tickFormat(() => ''));

    // Línea umbral 30 km
    if (30 <= maxX) {
      const x30 = xScale(30);
      g.append('line')
        .attr('x1', x30)
        .attr('x2', x30)
        .attr('y1', 0)
        .attr('y2', ih)
        .attr('stroke', '#b91c1c')
        .attr('stroke-dasharray', '4 3');
    }

    const rowGroups = g
      .selectAll<SVGGElement, typeof rows[number]>('g.h3-row')
      .data(rows, (d) => d.codauto)
      .join('g')
      .attr('class', 'h3-row')
      .attr('opacity', (d) => (isHighlighted(d.codauto) ? 1 : 0.28))
      .style('cursor', 'pointer')
      .on('pointermove', (ev: PointerEvent, d) => {
        if (hoveredCodauto !== d.codauto) {
          hoveredCodauto = d.codauto;
          applyLinkedHighlight();
        }
        const tt = document.getElementById('tooltip');
        if (!tt) return;
        const apVal = d.centros_ap_x1000_hab ?? d.consultorios_x1000_hab;
        tt.innerHTML = `
          <div class="tt-head">${d.ccaa} · ${d.tramo_tamano} hab.</div>
          <div class="tt-sub">${fmtInt(d.n_mun)} municipios · ${fmtInt(d.pob_65_mas)} mayores de 65</div>
          <dl class="tt-grid">
            <dt>Dist. pond. +65</dt><dd>${fmtDec(d.dist_pond_65_km, 2)} km</dd>
            <dt>Dist. mediana mun.</dt><dd>${fmtDec(d.dist_med_km, 2)} km</dd>
            <dt>% en desierto</dt><dd>${fmtDec(d.pct_desierto, 1)} %</dd>
            <dt>% sin CAP</dt><dd>${fmtDec(d.pct_sin_cap, 1)} %</dd>
            <dt>AP / 1.000 hab.</dt><dd>${fmtDec(apVal, 2)}</dd>
          </dl>
        `;
        positionTooltip(tt, ev.clientX, ev.clientY);
      })
      .on('pointerleave', () => {
        hoveredCodauto = null;
        applyLinkedHighlight();
        hideTooltip();
      });

    rowGroups.each(function (d) {
      const rg = d3.select(this);
      const yTop = yScale(d.codauto) ?? 0;
      const bh = yScale.bandwidth();
      const fill = d.dist_pond_65_km > 30 ? '#d55e00' : '#0072b2';
      const ccaaInfo = resumenMap.get(d.codauto);

      rg.append('rect')
        .attr('x', 0)
        .attr('y', yTop)
        .attr('width', Math.max(2, xScale(d.dist_pond_65_km)))
        .attr('height', bh)
        .attr('rx', 3)
        .attr('fill', fill)
        .attr('fill-opacity', 0.82);

      rg.append('text')
        .attr('x', -8)
        .attr('y', yTop + bh / 2 + 4)
        .attr('text-anchor', 'end')
        .attr('font-size', 10.5)
        .attr('fill', '#1e293b')
        .text(ccaaInfo ? shortName(ccaaInfo) : d.ccaa);

      rg.append('text')
        .attr('x', xScale(d.dist_pond_65_km) + 5)
        .attr('y', yTop + bh / 2 + 3.5)
        .attr('font-size', 10)
        .attr('font-weight', 600)
        .attr('fill', '#334155')
        .text(`${fmtDec(d.dist_pond_65_km, 1)} km (${fmtDec(d.pct_desierto, 0)}%)`);
    });

    g.append('g')
      .attr('transform', `translate(0,${ih})`)
      .call(
        d3
          .axisBottom(xScale)
          .ticks(5)
          .tickFormat((d) => `${d} km`)
      )
      .selectAll('text')
      .attr('font-size', 10.5);

    g.append('text')
      .attr('x', iw / 2)
      .attr('y', ih + 34)
      .attr('text-anchor', 'middle')
      .attr('font-size', 11)
      .attr('font-weight', 600)
      .attr('fill', '#1e293b')
      .text('Distancia ponderada pob. ≥65 (km) · entre paréntesis: % mun. en desierto');

    rightNote.innerHTML = `<strong>Control por hábitat (${activeTramo} hab.):</strong> permite comparar comunidades en igualdad de escala demográfica, evitando que el peso de las grandes capitales oculte el aislamiento de sus núcleos rurales. Línea roja punteada: umbral de 30 km.`;
  }

  function renderAll(): void {
    renderBubblePanel();
    if (rightView === 'dumbbell') {
      renderDumbbellPanel();
    } else {
      renderTramoPanel();
    }
  }

  // Eventos
  container.querySelectorAll<HTMLButtonElement>('button[data-h3-x]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const next = btn.dataset.h3X as H3BubbleXMode;
      if (next === xMode) return;
      xMode = next;
      container.querySelectorAll<HTMLButtonElement>('button[data-h3-x]').forEach((b) => {
        b.setAttribute('aria-pressed', b.dataset.h3X === xMode ? 'true' : 'false');
      });
      renderBubblePanel();
    });
  });

  container.querySelectorAll<HTMLButtonElement>('button[data-h3-preset]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const next = btn.dataset.h3Preset as H3Preset;
      if (next === activePreset) return;
      activePreset = next;
      container.querySelectorAll<HTMLButtonElement>('button[data-h3-preset]').forEach((b) => {
        b.setAttribute('aria-pressed', b.dataset.h3Preset === activePreset ? 'true' : 'false');
      });
      renderAll();
      announceSR(`Filtro visual H3 actualizado: ${btn.textContent?.trim() ?? next}.`);
    });
  });

  container.querySelectorAll<HTMLButtonElement>('button[data-h3-right]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const next = btn.dataset.h3Right as H3RightView;
      if (next === rightView) return;
      rightView = next;
      container.querySelectorAll<HTMLButtonElement>('button[data-h3-right]').forEach((b) => {
        b.setAttribute('aria-pressed', b.dataset.h3Right === rightView ? 'true' : 'false');
      });
      renderAll();
    });
  });

  ceutaChk.addEventListener('change', () => {
    includeCeutaMelilla = ceutaChk.checked;
    renderAll();
  });

  tramoSelect.addEventListener('change', () => {
    activeTramo = tramoSelect.value as TramoTamano;
    renderTramoPanel();
  });

  let lastWidth = Math.round(container.getBoundingClientRect().width);
  const ro = new ResizeObserver(() => {
    const nextWidth = Math.round(container.getBoundingClientRect().width);
    if (nextWidth === lastWidth || nextWidth < 100) return;
    lastWidth = nextWidth;
    renderAll();
  });
  ro.observe(container);
  renderAll();

  return {
    destroy: () => ro.disconnect(),
  };
}