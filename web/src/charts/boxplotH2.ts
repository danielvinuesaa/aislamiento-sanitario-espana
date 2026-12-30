import * as d3 from 'd3';
import type { AppDataset, BoxplotStats } from '../types';
import { announceSR, fmtDec, fmtInt, fmtSci } from '../state/store';

type H2Tab = 'global' | 'banda' | 'tramo' | 'curva';

interface PairedGroup {
  label: string;
  desierto: BoxplotStats;
  conectado: BoxplotStats;
  pValue?: number | null;
}

interface RollingBin {
  center: number;
  n: number;
  q1: number;
  median: number;
  q3: number;
}

const COLOR_CONECTADO = '#0072b2';
const COLOR_DESIERTO = '#d55e00';
const MIN_BIN_N = 20;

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

function computeRollingSeries(
  values: Array<{ env: number; fem: number }>,
  minEnv = 10,
  maxEnv = 62,
  step = 2,
  halfWindow = 2.5
): RollingBin[] {
  const out: RollingBin[] = [];
  for (let c = minEnv; c <= maxEnv; c += step) {
    const subset: number[] = [];
    for (const v of values) {
      if (v.env >= c - halfWindow && v.env < c + halfWindow) {
        subset.push(v.fem);
      }
    }
    if (subset.length < MIN_BIN_N) continue;
    subset.sort((a, b) => a - b);
    out.push({
      center: c,
      n: subset.length,
      q1: d3.quantileSorted(subset, 0.25) ?? 0,
      median: d3.quantileSorted(subset, 0.5) ?? 0,
      q3: d3.quantileSorted(subset, 0.75) ?? 0,
    });
  }
  return out;
}

export function initBoxplotH2(
  container: HTMLElement,
  dataset: AppDataset
): { destroy: () => void } {
  let activeTab: H2Tab = 'banda';

  const h2 = dataset.meta.h2;
  const diffBruta = h2.global.desierto.median - h2.global.conectado.median;
  const olsEff = h2.ols ? `${h2.ols.efecto_neto_pp >= 0 ? '+' : ''}${fmtDec(h2.ols.efecto_neto_pp, 2)} pp` : '+0,18 pp';
  const olsR2 = h2.ols ? fmtDec(h2.ols.r2, 4) : '0,5717';
  const olsP = h2.ols ? fmtDec(h2.ols.p_value, 4) : '0,0048';

  const desiertoPts = dataset.municipios
    .filter((m) => m.es_desierto_hosp && Number.isFinite(m.tasa_envejecim) && Number.isFinite(m.tasa_fem_80))
    .map((m) => ({ env: m.tasa_envejecim, fem: m.tasa_fem_80 }));
  const conectadoPts = dataset.municipios
    .filter((m) => !m.es_desierto_hosp && Number.isFinite(m.tasa_envejecim) && Number.isFinite(m.tasa_fem_80))
    .map((m) => ({ env: m.tasa_envejecim, fem: m.tasa_fem_80 }));

  const rollingDesierto = computeRollingSeries(desiertoPts);
  const rollingConectado = computeRollingSeries(conectadoPts);

  container.innerHTML = `
    <div class="chart-toolbar">
      <div class="btn-group" role="group" aria-label="Vista analítica de la Hipótesis 2">
        <button type="button" class="btn-toggle" data-h2-tab="global" aria-pressed="false">Global</button>
        <button type="button" class="btn-toggle" data-h2-tab="banda" aria-pressed="true">Por banda de envejecimiento</button>
        <button type="button" class="btn-toggle" data-h2-tab="tramo" aria-pressed="false">Por tramo de tamaño</button>
        <button type="button" class="btn-toggle" data-h2-tab="curva" aria-pressed="false">Curva mediana móvil + IQR</button>
      </div>
      <div class="legend-swatch-list">
        <span class="legend-swatch-item">
          <span class="legend-swatch" style="background:${COLOR_CONECTADO}"></span>
          Conectado (${fmtInt(h2.global.conectado.n)})
        </span>
        <span class="legend-swatch-item">
          <span class="legend-swatch" style="background:${COLOR_DESIERTO}"></span>
          Desierto hospitalario (${fmtInt(h2.global.desierto.n)})
        </span>
      </div>
    </div>

    <div class="h2-callout-grid">
      <div class="h2-callout">
        <span class="h2-callout-tag">Efecto bruto (sin estratificar)</span>
        <strong>+${fmtDec(diffBruta, 2)} pp</strong>
        <span>Mediana ${fmtDec(h2.global.desierto.median, 2)} % en desiertos vs. ${fmtDec(h2.global.conectado.median, 2)} % en conectados (Mann-Whitney <em>p</em> = ${fmtSci(h2.global.p_value)}).</span>
      </div>
      <div class="h2-callout h2-callout-ols">
        <span class="h2-callout-tag">Efecto neto residual (OLS controlado por envejecimiento)</span>
        <strong>${olsEff}</strong>
        <span>Al controlar por <code>tasa_envejecim</code> (<em>R</em><sup>2</sup> = ${olsR2}, <em>p</em> = ${olsP}), la mayor parte de la brecha responde al sobreenvejecimiento rural, persistiendo un efecto neto modesto pero significativo.</span>
      </div>
    </div>

    <div id="h2-stage" class="h2-stage"></div>
    <div id="h2-footnote" class="chart-footnote"></div>
  `;

  const stage = container.querySelector<HTMLDivElement>('#h2-stage')!;
  const footnote = container.querySelector<HTMLDivElement>('#h2-footnote')!;

  function getGroupsForTab(tab: Exclude<H2Tab, 'curva'>): PairedGroup[] {
    if (tab === 'global') {
      return [
        {
          label: 'España (8.132 municipios)',
          desierto: h2.global.desierto,
          conectado: h2.global.conectado,
          pValue: h2.global.p_value,
        },
      ];
    }
    if (tab === 'banda') {
      return h2.por_banda_env.map((b) => ({
        label: b.banda,
        desierto: b.desierto,
        conectado: b.conectado,
        pValue: b.p_value,
      }));
    }
    return h2.por_tramo.map((t) => ({
      label: t.tramo,
      desierto: t.desierto,
      conectado: t.conectado,
      pValue: null,
    }));
  }

  function renderBoxplots(tab: Exclude<H2Tab, 'curva'>): void {
    const groups = getGroupsForTab(tab);
    const rect = stage.getBoundingClientRect();
    const width = Math.max(360, Math.round(rect.width));
    const height = 370;
    const margin = { top: 28, right: 20, bottom: 54, left: 54 };
    const iw = width - margin.left - margin.right;
    const ih = height - margin.top - margin.bottom;

    const maxY = Math.max(
      18,
      Math.ceil(
        (d3.max(groups, (g) =>
          Math.max(
            g.desierto.n > 0 ? (g.desierto.w_high ?? 0) : 0,
            g.conectado.n > 0 ? (g.conectado.w_high ?? 0) : 0
          )
        ) ?? 18) + 2
      )
    );
    const yScale = d3.scaleLinear().domain([0, maxY]).range([ih, 0]);
    const x0 = d3
      .scaleBand<string>()
      .domain(groups.map((g) => g.label))
      .range([0, iw])
      .paddingInner(0.28)
      .paddingOuter(0.16);
    const x1 = d3
      .scaleBand<'conectado' | 'desierto'>()
      .domain(['conectado', 'desierto'])
      .range([0, x0.bandwidth()])
      .padding(0.18);

    stage.innerHTML = '';
    const svg = d3
      .select(stage)
      .append('svg')
      .attr('width', width)
      .attr('height', height)
      .attr('role', 'img')
      .attr('aria-label', 'Diagrama de cajas comparado de mujeres mayores de 80 años entre municipios conectados y desiertos hospitalarios');

    const g = svg.append('g').attr('transform', `translate(${margin.left},${margin.top})`);

    // Rejilla horizontal
    g.append('g')
      .attr('class', 'chart-grid')
      .call(d3.axisLeft(yScale).ticks(6).tickSize(-iw).tickFormat(() => ''));

    const boxWidth = Math.min(44, x1.bandwidth());

    for (const grp of groups) {
      const gx = x0(grp.label) ?? 0;
      const gPair = g.append('g').attr('transform', `translate(${gx},0)`);

      const entries: Array<{ key: 'conectado' | 'desierto'; name: string; color: string; st: BoxplotStats }> = [
        { key: 'conectado', name: 'Conectado', color: COLOR_CONECTADO, st: grp.conectado },
        { key: 'desierto', name: 'Desierto (>30 km, sin CAP)', color: COLOR_DESIERTO, st: grp.desierto },
      ];

      for (const e of entries) {
        const bx = (x1(e.key) ?? 0) + (x1.bandwidth() - boxWidth) / 2;
        const cx = bx + boxWidth / 2;
        if (!e.st || e.st.n === 0) {
          gPair
            .append('text')
            .attr('x', cx)
            .attr('y', ih - 8)
            .attr('text-anchor', 'middle')
            .attr('font-size', 10)
            .attr('fill', '#64748b')
            .text('n = 0');
          continue;
        }

        const gBox = gPair.append('g').style('cursor', 'pointer');

        // Bigote vertical (w_low - w_high)
        gBox
          .append('line')
          .attr('x1', cx)
          .attr('x2', cx)
          .attr('y1', yScale(e.st.w_low))
          .attr('y2', yScale(e.st.w_high))
          .attr('stroke', e.color)
          .attr('stroke-width', 1.8);

        // Topes de bigotes
        for (const capVal of [e.st.w_low, e.st.w_high]) {
          gBox
            .append('line')
            .attr('x1', cx - boxWidth * 0.28)
            .attr('x2', cx + boxWidth * 0.28)
            .attr('y1', yScale(capVal))
            .attr('y2', yScale(capVal))
            .attr('stroke', e.color)
            .attr('stroke-width', 1.8);
        }

        // Caja Q1 - Q3
        const yQ3 = yScale(e.st.q3);
        const yQ1 = yScale(e.st.q1);
        gBox
          .append('rect')
          .attr('x', bx)
          .attr('y', yQ3)
          .attr('width', boxWidth)
          .attr('height', Math.max(2, yQ1 - yQ3))
          .attr('rx', 3)
          .attr('fill', e.color)
          .attr('fill-opacity', 0.3)
          .attr('stroke', e.color)
          .attr('stroke-width', 1.8);

        // Mediana
        gBox
          .append('line')
          .attr('x1', bx)
          .attr('x2', bx + boxWidth)
          .attr('y1', yScale(e.st.median))
          .attr('y2', yScale(e.st.median))
          .attr('stroke', '#0f172a')
          .attr('stroke-width', 2.6);

        // Media (rombo)
        const ym = yScale(e.st.mean);
        gBox
          .append('path')
          .attr('d', `M${cx},${ym - 4}L${cx + 4},${ym}L${cx},${ym + 4}L${cx - 4},${ym}Z`)
          .attr('fill', '#ffffff')
          .attr('stroke', '#0f172a')
          .attr('stroke-width', 1.3);

        // Etiqueta de mediana
        gBox
          .append('text')
          .attr('x', cx)
          .attr('y', Math.max(10, yScale(e.st.w_high) - 6))
          .attr('text-anchor', 'middle')
          .attr('font-size', 10.5)
          .attr('font-weight', 700)
          .attr('fill', e.key === 'desierto' ? '#9a3412' : e.color)
          .text(`Med. ${fmtDec(e.st.median, 1)}%`);

        // Tooltip interactivo
        gBox
          .on('pointermove', (ev: PointerEvent) => {
            const tt = document.getElementById('tooltip');
            if (!tt) return;
            tt.innerHTML = `
              <div class="tt-head">${grp.label}</div>
              <div class="tt-sub">${e.name} · n = ${fmtInt(e.st.n)} municipios</div>
              <dl class="tt-grid">
                <dt>Mediana (Q2)</dt><dd>${fmtDec(e.st.median, 2)} %</dd>
                <dt>Media (rombo)</dt><dd>${fmtDec(e.st.mean, 2)} %</dd>
                <dt>IQR (Q1 – Q3)</dt><dd>${fmtDec(e.st.q1, 2)} – ${fmtDec(e.st.q3, 2)} %</dd>
                <dt>P10 – P90</dt><dd>${fmtDec(e.st.p10, 2)} – ${fmtDec(e.st.p90, 2)} %</dd>
                <dt>Bigotes Tukey</dt><dd>${fmtDec(e.st.w_low, 2)} – ${fmtDec(e.st.w_high, 2)} %</dd>
              </dl>
            `;
            positionTooltip(tt, ev.clientX, ev.clientY);
          })
          .on('pointerleave', () => {
            const tt = document.getElementById('tooltip');
            if (tt) tt.hidden = true;
          });
      }

      // Diferencia de medianas y p-valor sobre el par
      let headerLabel: string;
      if (grp.desierto.n === 0) {
        headerLabel = 'Sin desiertos';
      } else if (grp.conectado.n === 0) {
        headerLabel = 'Sin conectados';
      } else {
        const diff = grp.desierto.median - grp.conectado.median;
        const diffSign = diff >= 0 ? '+' : '';
        const pTxt =
          grp.pValue !== null && grp.pValue !== undefined ? ` · p=${fmtSci(grp.pValue)}` : '';
        headerLabel = `Δ ${diffSign}${fmtDec(diff, 2)} pp${pTxt}`;
      }

      gPair
        .append('text')
        .attr('x', x0.bandwidth() / 2)
        .attr('y', -10)
        .attr('text-anchor', 'middle')
        .attr('font-size', 10.5)
        .attr('font-weight', 600)
        .attr('fill', grp.desierto.n === 0 ? '#64748b' : '#334155')
        .text(headerLabel);

      // Recuento n bajo el eje
      gPair
        .append('text')
        .attr('x', x0.bandwidth() / 2)
        .attr('y', ih + 34)
        .attr('text-anchor', 'middle')
        .attr('font-size', 10)
        .attr('fill', '#475569')
        .text(`n: ${fmtInt(grp.conectado.n)} vs. ${fmtInt(grp.desierto.n)}`);
    }

    g.append('g')
      .attr('transform', `translate(0,${ih})`)
      .call(d3.axisBottom(x0))
      .selectAll('text')
      .attr('font-size', 11.5)
      .attr('font-weight', 600);

    g.append('g')
      .call(
        d3
          .axisLeft(yScale)
          .ticks(6)
          .tickFormat((d) => `${d} %`)
      )
      .selectAll('text')
      .attr('font-size', 11);

    g.append('text')
      .attr('transform', 'rotate(-90)')
      .attr('x', -ih / 2)
      .attr('y', -40)
      .attr('text-anchor', 'middle')
      .attr('font-size', 11.5)
      .attr('font-weight', 600)
      .attr('fill', '#1e293b')
      .text('Mujeres de 80 o más años sobre población total (%)');

    footnote.textContent =
      'Cajas: rango intercuartílico (Q1–Q3) · Línea negra: mediana · Rombo blanco: media · Bigotes: Tukey 1,5×IQR. Pasa el cursor sobre cada caja para ver cuantiles completos.';
  }

  function renderRollingCurve(): void {
    const rect = stage.getBoundingClientRect();
    const width = Math.max(360, Math.round(rect.width));
    const height = 370;
    const margin = { top: 24, right: 24, bottom: 48, left: 54 };
    const iw = width - margin.left - margin.right;
    const ih = height - margin.top - margin.bottom;

    const allBins = [...rollingConectado, ...rollingDesierto];
    const xExtent = d3.extent(allBins, (b) => b.center) as [number, number];
    const maxY = Math.ceil((d3.max(allBins, (b) => b.q3) ?? 18) + 2);

    const xScale = d3.scaleLinear().domain([xExtent[0] ?? 10, xExtent[1] ?? 60]).range([0, iw]);
    const yScale = d3.scaleLinear().domain([0, maxY]).range([ih, 0]);

    stage.innerHTML = '';
    const svg = d3
      .select(stage)
      .append('svg')
      .attr('width', width)
      .attr('height', height)
      .attr('role', 'img')
      .attr('aria-label', 'Curva de mediana móvil con banda intercuartílica de mujeres mayores de 80 años en función del envejecimiento');

    const g = svg.append('g').attr('transform', `translate(${margin.left},${margin.top})`);

    g.append('g')
      .attr('class', 'chart-grid')
      .call(d3.axisLeft(yScale).ticks(6).tickSize(-iw).tickFormat(() => ''));

    const areaGen = d3
      .area<RollingBin>()
      .x((d) => xScale(d.center))
      .y0((d) => yScale(d.q1))
      .y1((d) => yScale(d.q3))
      .curve(d3.curveMonotoneX);

    const lineGen = d3
      .line<RollingBin>()
      .x((d) => xScale(d.center))
      .y((d) => yScale(d.median))
      .curve(d3.curveMonotoneX);

    const series: Array<{ name: string; color: string; data: RollingBin[] }> = [
      { name: 'Conectado', color: COLOR_CONECTADO, data: rollingConectado },
      { name: 'Desierto', color: COLOR_DESIERTO, data: rollingDesierto },
    ];

    for (const s of series) {
      g.append('path')
        .datum(s.data)
        .attr('d', areaGen)
        .attr('fill', s.color)
        .attr('fill-opacity', 0.16);

      g.append('path')
        .datum(s.data)
        .attr('d', lineGen)
        .attr('fill', 'none')
        .attr('stroke', s.color)
        .attr('stroke-width', 2.6);
    }

    // Ejes
    g.append('g')
      .attr('transform', `translate(0,${ih})`)
      .call(
        d3
          .axisBottom(xScale)
          .ticks(8)
          .tickFormat((d) => `${d} %`)
      )
      .selectAll('text')
      .attr('font-size', 11);

    g.append('g')
      .call(
        d3
          .axisLeft(yScale)
          .ticks(6)
          .tickFormat((d) => `${d} %`)
      )
      .selectAll('text')
      .attr('font-size', 11);

    g.append('text')
      .attr('x', iw / 2)
      .attr('y', ih + 38)
      .attr('text-anchor', 'middle')
      .attr('font-size', 11.5)
      .attr('font-weight', 600)
      .attr('fill', '#1e293b')
      .text('Tasa de envejecimiento municipal ≥65 años (%) — ventana móvil ±2,5 pp (solo bins con n ≥ 20)');

    g.append('text')
      .attr('transform', 'rotate(-90)')
      .attr('x', -ih / 2)
      .attr('y', -40)
      .attr('text-anchor', 'middle')
      .attr('font-size', 11.5)
      .attr('font-weight', 600)
      .attr('fill', '#1e293b')
      .text('Mediana e IQR de mujeres ≥80 años (%)');

    // Crosshair interactivo
    const guideLine = g
      .append('line')
      .attr('y1', 0)
      .attr('y2', ih)
      .attr('stroke', '#334155')
      .attr('stroke-dasharray', '3 3')
      .style('display', 'none')
      .style('pointer-events', 'none');

    const dotCon = g
      .append('circle')
      .attr('r', 4.5)
      .attr('fill', COLOR_CONECTADO)
      .attr('stroke', '#ffffff')
      .attr('stroke-width', 1.5)
      .style('display', 'none')
      .style('pointer-events', 'none');

    const dotDes = g
      .append('circle')
      .attr('r', 4.5)
      .attr('fill', COLOR_DESIERTO)
      .attr('stroke', '#ffffff')
      .attr('stroke-width', 1.5)
      .style('display', 'none')
      .style('pointer-events', 'none');

    const conByCenter = new Map(rollingConectado.map((b) => [b.center, b]));
    const desByCenter = new Map(rollingDesierto.map((b) => [b.center, b]));
    const uniqueCenters = Array.from(new Set(allBins.map((b) => b.center))).sort((a, b) => a - b);

    g.append('rect')
      .attr('width', iw)
      .attr('height', ih)
      .attr('fill', 'transparent')
      .on('pointermove', (ev: PointerEvent) => {
        const [mx] = d3.pointer(ev, g.node());
        const envVal = xScale.invert(mx);
        let best = uniqueCenters[0];
        let bestDist = Infinity;
        for (const c of uniqueCenters) {
          const d = Math.abs(c - envVal);
          if (d < bestDist) {
            bestDist = d;
            best = c;
          }
        }
        const bCon = conByCenter.get(best);
        const bDes = desByCenter.get(best);
        const gx = xScale(best);
        guideLine.attr('x1', gx).attr('x2', gx).style('display', null);

        if (bCon) {
          dotCon.attr('cx', gx).attr('cy', yScale(bCon.median)).style('display', null);
        } else {
          dotCon.style('display', 'none');
        }
        if (bDes) {
          dotDes.attr('cx', gx).attr('cy', yScale(bDes.median)).style('display', null);
        } else {
          dotDes.style('display', 'none');
        }

        const tt = document.getElementById('tooltip');
        if (!tt) return;
        const diffLine =
          bDes && bCon
            ? `<dt>Brecha puntual</dt><dd>${bDes.median - bCon.median >= 0 ? '+' : ''}${fmtDec(bDes.median - bCon.median, 2)} pp</dd>`
            : '';
        tt.innerHTML = `
          <div class="tt-head">Envejecimiento ${fmtDec(best, 0)} % (±2,5 pp)</div>
          <dl class="tt-grid">
            <dt>Desiertos (n=${bDes ? fmtInt(bDes.n) : '<20'})</dt>
            <dd>${bDes ? `${fmtDec(bDes.median, 2)} % [IQR ${fmtDec(bDes.q1, 1)}–${fmtDec(bDes.q3, 1)}]` : 'Omitido (n<20)'}</dd>
            <dt>Conectados (n=${bCon ? fmtInt(bCon.n) : '<20'})</dt>
            <dd>${bCon ? `${fmtDec(bCon.median, 2)} % [IQR ${fmtDec(bCon.q1, 1)}–${fmtDec(bCon.q3, 1)}]` : 'Omitido (n<20)'}</dd>
            ${diffLine}
          </dl>
        `;
        positionTooltip(tt, ev.clientX, ev.clientY);
      })
      .on('pointerleave', () => {
        guideLine.style('display', 'none');
        dotCon.style('display', 'none');
        dotDes.style('display', 'none');
        const tt = document.getElementById('tooltip');
        if (tt) tt.hidden = true;
      });

    footnote.textContent = `Se excluyen los intervalos con menos de ${MIN_BIN_N} municipios para evitar artefactos de cola en micropueblos extremos. Las bandas sombreadas representan el IQR (Q1–Q3).`;
  }

  function render(): void {
    if (activeTab === 'curva') {
      renderRollingCurve();
    } else {
      renderBoxplots(activeTab);
    }
  }

  container.querySelectorAll<HTMLButtonElement>('button[data-h2-tab]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const next = btn.dataset.h2Tab as H2Tab;
      if (next === activeTab) return;
      activeTab = next;
      container.querySelectorAll<HTMLButtonElement>('button[data-h2-tab]').forEach((b) => {
        b.setAttribute('aria-pressed', b.dataset.h2Tab === activeTab ? 'true' : 'false');
      });
      render();
      announceSR(`Vista H2 cambiada a ${btn.textContent?.trim() ?? activeTab}.`);
    });
  });

  let lastWidth = Math.round(container.getBoundingClientRect().width);
  const ro = new ResizeObserver(() => {
    const nextWidth = Math.round(container.getBoundingClientRect().width);
    if (nextWidth === lastWidth || nextWidth < 100) return;
    lastWidth = nextWidth;
    render();
  });
  ro.observe(container);
  render();

  return {
    destroy: () => ro.disconnect(),
  };
}