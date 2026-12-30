import * as d3 from 'd3';
import type {
  AppDataset,
  MapMetricKey,
  Municipio,
  TramoTamano,
} from '../types';
import { SpainMap } from '../charts/spainMap';
import { announceSR, AppStore, fmtDec, fmtInt } from '../state/store';

type SortKey =
  | 'nombre_mun'
  | 'provincia'
  | 'pob_total'
  | 'tasa_envejecim'
  | 'tasa_fem_80'
  | 'renta_media_per'
  | 'dist_hosp_km'
  | 'ind_aislamiento';

interface MetricMedians {
  ind_aislamiento: number;
  dist_hosp_km: number;
  tasa_envejecim: number;
  tasa_fem_80: number;
  renta_media_per: number;
}

const PAGE_SIZE = 25;

const METRIC_OPTIONS: Array<{ value: MapMetricKey; label: string }> = [
  { value: 'ind_aislamiento', label: 'Índice de Aislamiento (0–100)' },
  { value: 'dist_hosp_km', label: 'Distancia al hospital (km)' },
  { value: 'tasa_envejecim', label: 'Envejecimiento ≥65 años (%)' },
  { value: 'tasa_fem_80', label: 'Mujeres ≥80 años (%)' },
  { value: 'renta_media_per', label: 'Renta neta media (€/pers.)' },
];

const TABLE_COLUMNS: Array<{ key: SortKey; label: string; numeric: boolean }> = [
  { key: 'nombre_mun', label: 'Municipio', numeric: false },
  { key: 'provincia', label: 'Provincia', numeric: false },
  { key: 'pob_total', label: 'Pob. 2025', numeric: true },
  { key: 'tasa_envejecim', label: '≥65 (%)', numeric: true },
  { key: 'tasa_fem_80', label: 'Muj. ≥80 (%)', numeric: true },
  { key: 'renta_media_per', label: 'Renta (€)', numeric: true },
  { key: 'dist_hosp_km', label: 'Dist. (km)', numeric: true },
  { key: 'ind_aislamiento', label: 'Índice', numeric: true },
];

function calcMetricMedians(items: readonly Municipio[]): MetricMedians {
  const med = (vals: number[]): number => {
    const clean = vals.filter((v) => Number.isFinite(v)).sort((a, b) => a - b);
    return clean.length > 0 ? (d3.quantileSorted(clean, 0.5) ?? 0) : 0;
  };
  return {
    ind_aislamiento: med(items.map((m) => m.ind_aislamiento)),
    dist_hosp_km: med(items.map((m) => m.dist_hosp_km)),
    tasa_envejecim: med(items.map((m) => m.tasa_envejecim)),
    tasa_fem_80: med(items.map((m) => m.tasa_fem_80)),
    renta_media_per: med(items.map((m) => m.renta_media_per)),
  };
}

function escapeCsvCell(v: unknown): string {
  if (v === null || v === undefined) return '';
  const s = String(v);
  if (/[",\r\n]/.test(s)) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

function exportMunicipiosCsv(rows: readonly Municipio[]): void {
  const headers: Array<keyof Municipio> = [
    'cod_ine',
    'nombre_mun',
    'ccaa',
    'provincia',
    'tramo_tamano',
    'pob_total',
    'pob_65_mas',
    'pob_80_mas_muj',
    'var_pob_10a',
    'tasa_envejecim',
    'tasa_fem_80',
    'renta_media_per',
    'pct_ing_pension',
    'flag_renta_imputada',
    'flag_pension_imputada',
    'flag_pension_foral_na',
    'num_consultorios',
    'num_centros_salud',
    'consultorios_x1000',
    'centros_ap_x1000',
    'tiene_cap',
    'dist_hosp_km',
    'ind_aislamiento',
    'nombre_hosp_ref',
    'dep_hosp_cercano',
    'camas_hosp_ref',
    'efecto_frontera_ccaa',
    'es_doble_penalizacion_h1',
    'es_desierto_hosp',
  ];

  const lines: string[] = [headers.join(',')];
  for (const m of rows) {
    lines.push(headers.map((k) => escapeCsvCell(m[k])).join(','));
  }

  // BOM UTF-8 para apertura directa con tildes correctas en Excel
  const blob = new Blob(['\uFEFF' + lines.join('\r\n')], {
    type: 'text/csv;charset=utf-8;',
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `aislamiento_sanitario_seleccion_${rows.length}_municipios.csv`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

export function initDssExplorer(
  container: HTMLElement,
  dataset: AppDataset,
  store: AppStore
): { destroy: () => void } {
  // Precalcular medianas nacionales y provinciales una sola vez para la ficha lateral
  const natMedians = calcMetricMedians(dataset.municipios);
  const provMedians = new Map<string, MetricMedians>();
  const byProv = d3.group(dataset.municipios, (m) => m.cpro);
  for (const [cpro, list] of byProv.entries()) {
    provMedians.set(cpro, calcMetricMedians(list));
  }

  // Índice rápido de autocompletado "Nombre (Provincia) — cod_ine"
  const optionLabelToCod = new Map<string, string>();
  for (const m of dataset.municipios) {
    optionLabelToCod.set(`${m.nombre_mun} (${m.provincia}) · ${m.cod_ine}`, m.cod_ine);
  }

  let sortKey: SortKey = 'ind_aislamiento';
  let sortDir: 'asc' | 'desc' = 'desc';
  let currentPage = 1;
  let lastCodauto: string | null = store.getState().filters.codauto;
  let lastCpro: string | null = store.getState().filters.cpro;

  const tramos = dataset.meta.tramos_orden;
  const ccaaSorted = [...dataset.meta.ccaa_list].sort((a, b) =>
    a.ccaa.localeCompare(b.ccaa, 'es')
  );

  container.innerHTML = `
    <div class="dss-controls-card" role="region" aria-label="Filtros del explorador DSS">
      <div class="dss-controls-row">
        <div class="dss-field dss-field-search">
          <label for="dss-search-input">Buscar municipio, provincia u hospital</label>
          <input
            type="search"
            id="dss-search-input"
            list="dss-mun-datalist"
            placeholder="Ej. Villasabariego, Soria, CAULE..."
            autocomplete="off"
          />
          <datalist id="dss-mun-datalist"></datalist>
        </div>

        <div class="dss-field">
          <label for="dss-ccaa-select">Comunidad Autónoma</label>
          <select id="dss-ccaa-select">
            <option value="">Todas (19 CC.AA. y ciudades)</option>
            ${ccaaSorted.map((c) => `<option value="${c.codauto}">${c.ccaa}</option>`).join('')}
          </select>
        </div>

        <div class="dss-field">
          <label for="dss-prov-select">Provincia</label>
          <select id="dss-prov-select">
            <option value="">Todas las provincias</option>
          </select>
        </div>

        <div class="dss-field">
          <label for="dss-metric-select">Métrica del mapa</label>
          <select id="dss-metric-select">
            ${METRIC_OPTIONS.map((o) => `<option value="${o.value}">${o.label}</option>`).join('')}
          </select>
        </div>
      </div>

      <div class="dss-controls-row dss-controls-row-mid">
        <div class="dss-field">
          <span class="dss-field-label">Tramo poblacional</span>
          <div class="dss-chip-group" role="group" aria-label="Filtrar por tramo de población">
            ${tramos
              .map(
                (t) =>
                  `<button type="button" class="dss-chip" data-tramo="${t}" aria-pressed="false">${t}</button>`
              )
              .join('')}
          </div>
        </div>

        <div class="dss-field">
          <span class="dss-field-label">Condiciones sanitarias y capas</span>
          <div class="dss-checks-wrap">
            <label class="check-inline"><input type="checkbox" id="dss-chk-desiertos" /> Solo desiertos</label>
            <label class="check-inline"><input type="checkbox" id="dss-chk-h1" /> Solo H1</label>
            <label class="check-inline"><input type="checkbox" id="dss-chk-frontera" /> Solo frontera CC.AA.</label>
            <label class="check-inline"><input type="checkbox" id="dss-chk-sincap" /> Solo sin CAP</label>
            <span class="dss-divider" aria-hidden="true">|</span>
            <label class="check-inline"><input type="checkbox" id="dss-chk-hosp" checked /> Hospitales</label>
            <label class="check-inline"><input type="checkbox" id="dss-chk-bordes" checked /> Fronteras</label>
          </div>
        </div>
      </div>

      <div class="dss-controls-row dss-sliders-row">
        <div class="dss-slider-box">
          <label for="dss-rng-dist">Distancia mínima hospital: <strong id="dss-val-dist">0 km</strong></label>
          <input type="range" id="dss-rng-dist" min="0" max="80" step="1" value="0" />
        </div>
        <div class="dss-slider-box">
          <label for="dss-rng-env">Envejecimiento mínimo (≥65): <strong id="dss-val-env">0 %</strong></label>
          <input type="range" id="dss-rng-env" min="0" max="60" step="1" value="0" />
        </div>
        <div class="dss-slider-box">
          <label for="dss-rng-renta">Renta máxima (€/pers.): <strong id="dss-val-renta">40.000 €</strong></label>
          <input type="range" id="dss-rng-renta" min="8000" max="40000" step="500" value="40000" />
        </div>
        <div class="dss-actions-box">
          <span id="dss-brush-badge" class="dss-brush-badge" hidden>Brushing H1 activo</span>
          <button type="button" id="dss-reset-btn" class="btn-clear">Restablecer filtros</button>
        </div>
      </div>
    </div>

    <div id="dss-kpi-summary" class="dss-kpi-grid" aria-live="polite"></div>

    <div class="dss-workspace">
      <div class="dss-map-card">
        <div class="dss-map-head">
          <strong>Mapa interactivo filtrado</strong>
          <div id="dss-map-legend" class="legend-inline"></div>
        </div>
        <div id="dss-map-stage" class="map-stage dss-map-stage" role="region" aria-label="Mapa coroplético del explorador DSS"></div>
      </div>

      <aside id="dss-detail-card" class="dss-detail-card" aria-label="Ficha del municipio seleccionado"></aside>
    </div>

    <div class="dss-table-section">
      <div class="dss-table-toolbar">
        <div>
          <h3 class="dss-table-title">Tabla accesible de municipios filtrados</h3>
          <span id="dss-table-meta" class="dss-table-meta"></span>
        </div>
        <button type="button" id="dss-export-csv" class="btn-export">
          Exportar selección a CSV (UTF-8)
        </button>
      </div>

      <div class="dss-table-scroll" tabindex="0" role="region" aria-label="Tabla ordenable de municipios">
        <table class="dss-table">
          <thead>
            <tr>
              ${TABLE_COLUMNS.map(
                (col) => `
                <th scope="col" class="${col.numeric ? 'num' : ''}" aria-sort="${
                  col.key === sortKey ? (sortDir === 'desc' ? 'descending' : 'ascending') : 'none'
                }">
                  <button type="button" class="th-sort-btn" data-sort="${col.key}">
                    <span>${col.label}</span>
                    <span class="sort-ind" aria-hidden="true">${
                      col.key === sortKey ? (sortDir === 'desc' ? '↓' : '↑') : '↕'
                    }</span>
                  </button>
                </th>
              `
              ).join('')}
              <th scope="col">CAP</th>
              <th scope="col">Hospital de referencia</th>
            </tr>
          </thead>
          <tbody id="dss-table-body"></tbody>
        </table>
      </div>

      <div class="dss-pagination">
        <button type="button" id="dss-page-prev" class="btn-step">&larr; Anterior</button>
        <span id="dss-page-info" class="dss-page-info" aria-live="polite"></span>
        <button type="button" id="dss-page-next" class="btn-step">Siguiente &rarr;</button>
      </div>
    </div>
  `;

  // Referencias DOM
  const searchInput = container.querySelector<HTMLInputElement>('#dss-search-input')!;
  const datalistEl = container.querySelector<HTMLDataListElement>('#dss-mun-datalist')!;
  const ccaaSelect = container.querySelector<HTMLSelectElement>('#dss-ccaa-select')!;
  const provSelect = container.querySelector<HTMLSelectElement>('#dss-prov-select')!;
  const metricSelect = container.querySelector<HTMLSelectElement>('#dss-metric-select')!;
  const chkDesiertos = container.querySelector<HTMLInputElement>('#dss-chk-desiertos')!;
  const chkH1 = container.querySelector<HTMLInputElement>('#dss-chk-h1')!;
  const chkFrontera = container.querySelector<HTMLInputElement>('#dss-chk-frontera')!;
  const chkSinCap = container.querySelector<HTMLInputElement>('#dss-chk-sincap')!;
  const chkHosp = container.querySelector<HTMLInputElement>('#dss-chk-hosp')!;
  const chkBordes = container.querySelector<HTMLInputElement>('#dss-chk-bordes')!;
  const rngDist = container.querySelector<HTMLInputElement>('#dss-rng-dist')!;
  const valDist = container.querySelector<HTMLElement>('#dss-val-dist')!;
  const rngEnv = container.querySelector<HTMLInputElement>('#dss-rng-env')!;
  const valEnv = container.querySelector<HTMLElement>('#dss-val-env')!;
  const rngRenta = container.querySelector<HTMLInputElement>('#dss-rng-renta')!;
  const valRenta = container.querySelector<HTMLElement>('#dss-val-renta')!;
  const brushBadge = container.querySelector<HTMLSpanElement>('#dss-brush-badge')!;
  const resetBtn = container.querySelector<HTMLButtonElement>('#dss-reset-btn')!;

  const kpiSummaryEl = container.querySelector<HTMLDivElement>('#dss-kpi-summary')!;
  const mapStageEl = container.querySelector<HTMLDivElement>('#dss-map-stage')!;
  const mapLegendEl = container.querySelector<HTMLDivElement>('#dss-map-legend')!;
  const detailCardEl = container.querySelector<HTMLElement>('#dss-detail-card')!;

  const tableMetaEl = container.querySelector<HTMLSpanElement>('#dss-table-meta')!;
  const tableBodyEl = container.querySelector<HTMLTableSectionElement>('#dss-table-body')!;
  const pagePrevBtn = container.querySelector<HTMLButtonElement>('#dss-page-prev')!;
  const pageNextBtn = container.querySelector<HTMLButtonElement>('#dss-page-next')!;
  const pageInfoEl = container.querySelector<HTMLSpanElement>('#dss-page-info')!;
  const exportCsvBtn = container.querySelector<HTMLButtonElement>('#dss-export-csv')!;

  // Instancia dedicada de SpainMap para el DSS
  const dssMap = new SpainMap({
    container: mapStageEl,
    legendContainer: mapLegendEl,
    dataset,
    initialMetric: store.getState().metric,
    initialHighlightMode: 'none',
    showHospitales: store.getState().showHospitales,
    showFronteras: store.getState().showFronteras,
    onSelectMunicipio: (mun) => {
      store.setSelectedMun(mun ? mun.cod_ine : null);
    },
    onHoverMunicipio: (mun) => {
      store.setHoveredMun(mun ? mun.cod_ine : null);
    },
  });

  function populateProvinces(codauto: string | null, selectedCpro: string | null): void {
    const list = dataset.meta.provincias_list
      .filter((p) => !codauto || p.codauto === codauto)
      .sort((a, b) => a.provincia.localeCompare(b.provincia, 'es'));

    provSelect.innerHTML = `<option value="">Todas (${list.length} prov.)</option>${list
      .map(
        (p) =>
          `<option value="${p.cpro}" ${p.cpro === selectedCpro ? 'selected' : ''}>${p.provincia}</option>`
      )
      .join('')}`;
  }

  function updateDatalistSuggestions(query: string): void {
    const q = query.trim().toLowerCase();
    if (q.length < 2) {
      datalistEl.innerHTML = '';
      return;
    }
    const matches: string[] = [];
    for (const m of dataset.municipios) {
      if (
        m.nombre_mun.toLowerCase().includes(q) ||
        m.cod_ine.startsWith(q)
      ) {
        matches.push(`${m.nombre_mun} (${m.provincia}) · ${m.cod_ine}`);
        if (matches.length >= 25) break;
      }
    }
    datalistEl.innerHTML = matches.map((s) => `<option value="${s}"></option>`).join('');
  }

  function renderKpis(): void {
    const rows = store.getFilteredMunicipios();
    const nMun = rows.length;
    let sumPob = 0;
    let sumPob65 = 0;
    let sumRentaPob = 0;
    let sumDistPob65 = 0;
    let nDesiertos = 0;
    const camasArr: number[] = [];

    for (const m of rows) {
      sumPob += m.pob_total;
      sumPob65 += m.pob_65_mas;
      if (Number.isFinite(m.renta_media_per) && m.pob_total > 0) {
        sumRentaPob += m.renta_media_per * m.pob_total;
      }
      if (Number.isFinite(m.dist_hosp_km) && m.pob_65_mas > 0) {
        sumDistPob65 += m.dist_hosp_km * m.pob_65_mas;
      }
      if (m.es_desierto_hosp) nDesiertos++;
      if (Number.isFinite(m.camas_hosp_ref)) camasArr.push(m.camas_hosp_ref);
    }

    camasArr.sort((a, b) => a - b);
    const rentaPond = sumPob > 0 ? sumRentaPob / sumPob : null;
    const distPond65 = sumPob65 > 0 ? sumDistPob65 / sumPob65 : null;
    const medCamas = camasArr.length > 0 ? (d3.quantileSorted(camasArr, 0.5) ?? null) : null;
    const pctDes = nMun > 0 ? (nDesiertos / nMun) * 100 : 0;

    kpiSummaryEl.innerHTML = `
      <div class="kpi-box">
        <span class="kpi-label">Municipios activos (aditivo)</span>
        <span class="kpi-val">${fmtInt(nMun)}</span>
        <span class="kpi-sub">${fmtInt(nDesiertos)} desiertos (${fmtDec(pctDes, 1)} %)</span>
      </div>
      <div class="kpi-box">
        <span class="kpi-label">Población total (aditivo)</span>
        <span class="kpi-val">${fmtInt(sumPob)}</span>
        <span class="kpi-sub">${fmtInt(sumPob65)} mayores de 65 años</span>
      </div>
      <div class="kpi-box">
        <span class="kpi-label">Dist. pond. pob. ≥65</span>
        <span class="kpi-val">${distPond65 !== null ? `${fmtDec(distPond65, 2)} km` : 'N/D'}</span>
        <span class="kpi-sub">Ponderada por pob_65_mas</span>
      </div>
      <div class="kpi-box">
        <span class="kpi-label">Renta media ponderada</span>
        <span class="kpi-val">${rentaPond !== null ? `${fmtInt(rentaPond)} €` : 'N/D'}</span>
        <span class="kpi-sub">Ponderada por pob_total</span>
      </div>
      <div class="kpi-box">
        <span class="kpi-label">Camas hosp. ref. (mediana)</span>
        <span class="kpi-val">${medCamas !== null ? `${fmtInt(medCamas)} camas` : 'N/D'}</span>
        <span class="kpi-sub">No aditiva a escala municipal</span>
      </div>
    `;
  }

  function renderComparisonRow(
    label: string,
    val: number,
    provMed: number,
    natMed: number,
    maxRef: number,
    fmt: (n: number) => string,
    higherIsWorse = true
  ): string {
    const pct = (n: number): number => Math.max(0, Math.min(100, (n / maxRef) * 100));
    const barColor = higherIsWorse
      ? val > natMed
        ? '#d55e00'
        : '#0f766e'
      : val < natMed
        ? '#d55e00'
        : '#0f766e';

    return `
      <div class="cmp-row">
        <div class="cmp-head">
          <span>${label}</span>
          <strong>${fmt(val)}</strong>
        </div>
        <div class="cmp-track" aria-hidden="true">
          <div class="cmp-fill" style="width:${pct(val).toFixed(1)}%;background:${barColor}"></div>
          <span class="cmp-marker cmp-marker-prov" style="left:${pct(provMed).toFixed(1)}%" title="Mediana provincial: ${fmt(provMed)}"></span>
          <span class="cmp-marker cmp-marker-nat" style="left:${pct(natMed).toFixed(1)}%" title="Mediana nacional: ${fmt(natMed)}"></span>
        </div>
        <div class="cmp-sub">
          <span>Med. prov.: ${fmt(provMed)}</span>
          <span>Med. España: ${fmt(natMed)}</span>
        </div>
      </div>
    `;
  }

  function renderDetailCard(): void {
    const cod = store.getState().selectedMunId;
    const m = cod ? dataset.munById.get(cod) : undefined;

    if (!m) {
      detailCardEl.innerHTML = `
        <div class="dss-detail-empty">
          <h3>Ficha municipal</h3>
          <p>Haz clic en cualquier municipio del mapa o de la tabla inferior para auditar su posición frente a la mediana provincial y nacional, junto a los datos de su hospital de referencia.</p>
          <div class="dss-quick-picks">
            <span class="dss-field-label">Ejemplos rápidos de auditoría:</span>
            <button type="button" class="btn-inline" data-pick="37190">Mieza (#1 Top 10 · Los Montalvos / CAUSA)</button>
            <button type="button" class="btn-inline" data-pick="24225">Villasabariego (León)</button>
            <button type="button" class="btn-inline" data-pick="09184">Jaramillo Quemado (&lt;50 hab.)</button>
          </div> 
        </div>
      `;
      detailCardEl.querySelectorAll<HTMLButtonElement>('button[data-pick]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const targetId = btn.dataset.pick;
          if (!targetId) return;
          // Si 37190 no existiera o no apunta a Montalvos, buscar dinámicamente un municipio de Los Montalvos
          let resolved = targetId;
          if (targetId === '37190' && !dataset.munById.has('37190')) {
            const montalvosMun = dataset.municipios.find((x) =>
              x.nombre_hosp_ref.toLowerCase().includes('montalvos')
            );
            if (montalvosMun) resolved = montalvosMun.cod_ine;
          }
          store.setSelectedMun(resolved);
          dssMap.zoomTo({ type: 'municipio', cod_ine: resolved });
        });
      });
      return;
    }

    const pMed = provMedians.get(m.cpro) ?? natMedians;
    const hosp = dataset.hospById.get(m.cod_cnh_ref);

    const badges: string[] = [];
    if (m.es_desierto_hosp) {
      badges.push('<span class="detail-badge alert">Desierto hospitalario</span>');
    }
    if (m.es_doble_penalizacion_h1) {
      badges.push('<span class="detail-badge warn">Cuadrante crítico H1</span>');
    }
    if (m.efecto_frontera_ccaa) {
      badges.push('<span class="detail-badge info">Efecto frontera CC.AA.</span>');
    }

    const notes: string[] = [];
    if (m.nombre_hosp_ref.toLowerCase().includes('montalvos')) {
      notes.push(
        'Complejo CAUSA (Salamanca): el Hospital Los Montalvos figura en el CNH con 183 camas propias dentro de un complejo total de 997 camas (199 municipios asignados).'
      );
    }
    if (m.pob_total < 50) {
      notes.push(
        `Municipio con menos de 50 habitantes (${fmtInt(m.pob_total)} hab.): las tasas relativas presentan alta volatilidad estadística.`
      );
    }
    if (m.flag_pension_foral_na) {
      notes.push(
        'Régimen fiscal foral (País Vasco): el peso de pensiones no se publica en el ADRH (NaN).'
      );
    } else if (m.flag_renta_imputada || m.flag_pension_imputada) {
      const campos = [
        m.flag_renta_imputada ? 'renta' : '',
        m.flag_pension_imputada ? 'pensiones' : '',
      ]
        .filter(Boolean)
        .join(' y ');
      notes.push(
        `Dato ADRH imputado (${campos}) por secreto estadístico mediante mediana provincial y tramo de tamaño.`
      );
    }

    detailCardEl.innerHTML = `
      <div class="detail-header">
        <div>
          <span class="detail-ine">INE ${m.cod_ine} · Tramo ${m.tramo_tamano}</span>
          <h3>${m.nombre_mun}</h3>
          <div class="detail-sub">${m.provincia} · ${m.ccaa}</div>
        </div>
        <button type="button" id="dss-center-mun" class="btn-step" title="Centrar municipio en el mapa">
          Centrar en mapa
        </button>
      </div>

      ${badges.length ? `<div class="detail-badges">${badges.join('')}</div>` : ''}

      <div class="detail-mini-grid">
        <div><span>Población 2025</span><strong>${fmtInt(m.pob_total)} hab.</strong></div>
        <div><span>Var. 10 años</span><strong>${m.var_pob_10a !== null ? `${fmtDec(m.var_pob_10a, 1)} %` : 'N/D'}</strong></div>
        <div><span>Urgencias AP (CAP)</span><strong>${m.tiene_cap ? 'Sí' : 'No'}</strong></div>
        <div><span>Centros AP / 1.000 h.</span><strong>${fmtDec(m.centros_ap_x1000, 2)}</strong></div>
        <div><span>Peso pensiones</span><strong>${m.pct_ing_pension !== null ? `${fmtDec(m.pct_ing_pension, 1)} %` : 'NaN (foral)'}</strong></div>
        <div><span>Densidad</span><strong>${fmtDec(m.densidad_pob, 1)} hab./km²</strong></div>
      </div>

      <div class="cmp-section">
        <div class="cmp-legend">
          <span>Comparativa:</span>
          <span><i class="cmp-dot-prov"></i> Mediana ${m.provincia}</span>
          <span><i class="cmp-dot-nat"></i> Mediana España</span>
        </div>
        ${renderComparisonRow('Índice aislamiento', m.ind_aislamiento, pMed.ind_aislamiento, natMedians.ind_aislamiento, 100, (n) => `${fmtDec(n, 2)}`, true)}
        ${renderComparisonRow('Dist. hospital', m.dist_hosp_km, pMed.dist_hosp_km, natMedians.dist_hosp_km, 70, (n) => `${fmtDec(n, 2)} km`, true)}
        ${renderComparisonRow('Envejecimiento ≥65', m.tasa_envejecim, pMed.tasa_envejecim, natMedians.tasa_envejecim, 65, (n) => `${fmtDec(n, 1)} %`, true)}
        ${renderComparisonRow('Mujeres ≥80', m.tasa_fem_80, pMed.tasa_fem_80, natMedians.tasa_fem_80, 20, (n) => `${fmtDec(n, 2)} %`, true)}
        ${renderComparisonRow('Renta neta/pers.', m.renta_media_per, pMed.renta_media_per, natMedians.renta_media_per, 26000, (n) => `${fmtInt(n)} €`, false)}
      </div>

      <div class="detail-hosp-box">
        <span class="dss-field-label">Hospital general de referencia</span>
        <strong>${m.nombre_hosp_ref}</strong>
        <div class="detail-hosp-meta">
          ${fmtInt(m.camas_hosp_ref)} camas · ${m.dep_hosp_cercano}${
            hosp ? ` · ${hosp.municipio} (${hosp.provincia})` : ''
          }
        </div>
        ${
          hosp
            ? `<div class="detail-hosp-meta">Atiende ${fmtInt(hosp.n_mun)} municipios (${fmtInt(hosp.pob)} hab.; dist. máx. ${fmtDec(hosp.dist_max_km, 1)} km)</div>`
            : ''
        }
      </div>

      ${notes.length ? `<div class="callout-note detail-notes">${notes.join('<br />')}</div>` : ''}
    `;

    detailCardEl.querySelector<HTMLButtonElement>('#dss-center-mun')?.addEventListener('click', () => {
      dssMap.zoomTo({ type: 'municipio', cod_ine: m.cod_ine });
      announceSR(`Mapa centrado en ${m.nombre_mun}.`);
    });
  }

  function getSortedRows(): Municipio[] {
    const rows = [...store.getFilteredMunicipios()];
    const mult = sortDir === 'asc' ? 1 : -1;
    rows.sort((a, b) => {
      if (sortKey === 'nombre_mun' || sortKey === 'provincia') {
        return a[sortKey].localeCompare(b[sortKey], 'es') * mult;
      }
      const va = a[sortKey];
      const vb = b[sortKey];
      const na = Number.isFinite(va) ? va : -Infinity;
      const nb = Number.isFinite(vb) ? vb : -Infinity;
      if (na === nb && sortKey === 'ind_aislamiento') {
        return (a.dist_hosp_km - b.dist_hosp_km) * mult;
      }
      return (na - nb) * mult;
    });
    return rows;
  }

  function renderTable(): void {
    const sorted = getSortedRows();
    const total = sorted.length;
    const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));
    if (currentPage > totalPages) currentPage = totalPages;

    const start = (currentPage - 1) * PAGE_SIZE;
    const end = Math.min(total, start + PAGE_SIZE);
    const slice = sorted.slice(start, end);
    const selectedId = store.getState().selectedMunId;

    tableMetaEl.textContent =
      total === 0
        ? '0 municipios coinciden con los filtros activos.'
        : `Mostrando ${fmtInt(start + 1)}–${fmtInt(end)} de ${fmtInt(total)} municipios`;

    exportCsvBtn.disabled = total === 0;
    pagePrevBtn.disabled = currentPage <= 1;
    pageNextBtn.disabled = currentPage >= totalPages;
    pageInfoEl.textContent = `Página ${fmtInt(currentPage)} de ${fmtInt(totalPages)}`;

    // Actualizar indicadores aria-sort en cabecera
    container.querySelectorAll<HTMLTableCellElement>('th[aria-sort]').forEach((th) => {
      const btn = th.querySelector<HTMLButtonElement>('button[data-sort]');
      const key = btn?.dataset.sort as SortKey | undefined;
      if (!key) return;
      const isCurrent = key === sortKey;
      th.setAttribute(
        'aria-sort',
        isCurrent ? (sortDir === 'desc' ? 'descending' : 'ascending') : 'none'
      );
      const ind = btn?.querySelector('.sort-ind');
      if (ind) ind.textContent = isCurrent ? (sortDir === 'desc' ? '↓' : '↑') : '↕';
    });

    if (slice.length === 0) {
      tableBodyEl.innerHTML =
        '<tr><td colspan="10" class="dss-table-empty">Sin resultados para los filtros actuales. Pulsa «Restablecer filtros».</td></tr>';
      return;
    }

    tableBodyEl.innerHTML = slice
      .map((m) => {
        const isSel = m.cod_ine === selectedId;
        return `
          <tr data-cod="${m.cod_ine}" class="${isSel ? 'is-selected' : ''}" tabindex="0"${isSel ? ' aria-current="true"' : ''}>
            <td><strong>${m.nombre_mun}</strong>${m.es_desierto_hosp ? ' <span class="row-pill">Desierto</span>' : ''}</td>
            <td>${m.provincia}</td>
            <td class="num">${fmtInt(m.pob_total)}</td>
            <td class="num">${fmtDec(m.tasa_envejecim, 1)} %</td>
            <td class="num">${fmtDec(m.tasa_fem_80, 2)} %</td>
            <td class="num">${fmtInt(m.renta_media_per)} €</td>
            <td class="num">${fmtDec(m.dist_hosp_km, 2)}</td>
            <td class="num"><strong>${fmtDec(m.ind_aislamiento, 2)}</strong></td>
            <td>${m.tiene_cap ? 'Sí' : 'No'}</td>
            <td>${m.nombre_hosp_ref}</td>
          </tr>
        `;
      })
      .join('');
  }

  function syncControlsFromStore(): void {
    const st = store.getState();
    const f = st.filters;

    if (ccaaSelect.value !== (f.codauto ?? '')) {
      ccaaSelect.value = f.codauto ?? '';
    }
    populateProvinces(f.codauto, f.cpro);

    metricSelect.value = st.metric;
    chkDesiertos.checked = f.onlyDesiertos;
    chkH1.checked = f.onlyH1;
    chkFrontera.checked = f.onlyFrontera;
    chkSinCap.checked = f.onlySinCap;
    chkHosp.checked = st.showHospitales;
    chkBordes.checked = st.showFronteras;

    rngDist.value = String(f.minDistKm);
    valDist.textContent = `${f.minDistKm} km`;
    rngEnv.value = String(f.minEnvPct);
    valEnv.textContent = `${f.minEnvPct} %`;
    rngRenta.value = String(f.maxRenta);
    valRenta.textContent = `${fmtInt(f.maxRenta)} €`;

    if (searchInput.value !== f.searchQuery) {
      searchInput.value = f.searchQuery;
    }

    const activeTramos = new Set(f.tramos);
    container.querySelectorAll<HTMLButtonElement>('.dss-chip[data-tramo]').forEach((btn) => {
      const t = btn.dataset.tramo as TramoTamano;
      btn.setAttribute('aria-pressed', activeTramos.has(t) ? 'true' : 'false');
    });

    brushBadge.hidden = f.brushIds === null;
  }

  // Enlazar eventos de controles
  let searchDebounce: number | null = null;
  searchInput.addEventListener('input', () => {
    const val = searchInput.value;
    updateDatalistSuggestions(val);

    // Si el usuario eligió una opción exacta del datalist, seleccionar y centrar ese municipio
    const exactCod = optionLabelToCod.get(val);
    if (exactCod) {
      if (searchDebounce !== null) {
        window.clearTimeout(searchDebounce);
        searchDebounce = null;
      }
      const mun = dataset.munById.get(exactCod);
      if (mun) {
        if (store.getState().filters.searchQuery !== '') {
          store.updateFilters({ searchQuery: '' }, false);
        }
        store.setSelectedMun(mun.cod_ine);
        dssMap.zoomTo({ type: 'municipio', cod_ine: mun.cod_ine });
        return;
      }
    }

    if (searchDebounce !== null) window.clearTimeout(searchDebounce);
    searchDebounce = window.setTimeout(() => {
      currentPage = 1;
      store.updateFilters({ searchQuery: val }, false);
    }, 150);
  });

  ccaaSelect.addEventListener('change', () => {
    const codauto = ccaaSelect.value || null;
    currentPage = 1;
    store.updateFilters({ codauto, cpro: null });
  });

  provSelect.addEventListener('change', () => {
    const cpro = provSelect.value || null;
    currentPage = 1;
    store.updateFilters({ cpro });
  });

  metricSelect.addEventListener('change', () => {
    store.setMetric(metricSelect.value as MapMetricKey);
  });

  container.querySelectorAll<HTMLButtonElement>('.dss-chip[data-tramo]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const t = btn.dataset.tramo as TramoTamano;
      const cur = new Set(store.getState().filters.tramos);
      if (cur.has(t)) cur.delete(t);
      else cur.add(t);
      currentPage = 1;
      store.updateFilters({ tramos: Array.from(cur) });
    });
  });

  chkDesiertos.addEventListener('change', () => {
    currentPage = 1;
    store.updateFilters({ onlyDesiertos: chkDesiertos.checked });
  });
  chkH1.addEventListener('change', () => {
    currentPage = 1;
    store.updateFilters({ onlyH1: chkH1.checked });
  });
  chkFrontera.addEventListener('change', () => {
    currentPage = 1;
    store.updateFilters({ onlyFrontera: chkFrontera.checked });
  });
  chkSinCap.addEventListener('change', () => {
    currentPage = 1;
    store.updateFilters({ onlySinCap: chkSinCap.checked });
  });

  chkHosp.addEventListener('change', () => {
    store.setViewOption('showHospitales', chkHosp.checked);
  });
  chkBordes.addEventListener('change', () => {
    store.setViewOption('showFronteras', chkBordes.checked);
  });

  rngDist.addEventListener('input', () => {
    const v = Number(rngDist.value);
    valDist.textContent = `${v} km`;
    currentPage = 1;
    store.updateFilters({ minDistKm: v }, false);
  });
  rngEnv.addEventListener('input', () => {
    const v = Number(rngEnv.value);
    valEnv.textContent = `${v} %`;
    currentPage = 1;
    store.updateFilters({ minEnvPct: v }, false);
  });
  rngRenta.addEventListener('input', () => {
    const v = Number(rngRenta.value);
    valRenta.textContent = `${fmtInt(v)} €`;
    currentPage = 1;
    store.updateFilters({ maxRenta: v }, false);
  });

  resetBtn.addEventListener('click', () => {
    currentPage = 1;
    searchInput.value = '';
    store.resetFilters();
    dssMap.zoomTo({ type: 'spain' });
  });

  // Ordenación y paginación de tabla
  container.querySelectorAll<HTMLButtonElement>('button.th-sort-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const nextKey = btn.dataset.sort as SortKey;
      if (nextKey === sortKey) {
        sortDir = sortDir === 'desc' ? 'asc' : 'desc';
      } else {
        sortKey = nextKey;
        sortDir = nextKey === 'nombre_mun' || nextKey === 'provincia' ? 'asc' : 'desc';
      }
      currentPage = 1;
      renderTable();
    });
  });

  const selectRow = (tr: HTMLTableRowElement | null): void => {
    const cod = tr?.dataset.cod;
    if (!cod) return;
    store.setSelectedMun(cod);
  };

  tableBodyEl.addEventListener('click', (ev) => {
    const tr = (ev.target as HTMLElement).closest<HTMLTableRowElement>('tr[data-cod]');
    selectRow(tr);
  });

  tableBodyEl.addEventListener('keydown', (ev) => {
    if (ev.key !== 'Enter' && ev.key !== ' ') return;
    const tr = (ev.target as HTMLElement).closest<HTMLTableRowElement>('tr[data-cod]');
    if (!tr) return;
    ev.preventDefault();
    selectRow(tr);
  });

  pagePrevBtn.addEventListener('click', () => {
    if (currentPage > 1) {
      currentPage--;
      renderTable();
    }
  });

  pageNextBtn.addEventListener('click', () => {
    currentPage++;
    renderTable();
  });

  exportCsvBtn.addEventListener('click', () => {
    const rows = getSortedRows();
    if (rows.length === 0) return;
    exportMunicipiosCsv(rows);
    announceSR(`Exportados ${fmtInt(rows.length)} municipios a CSV.`);
  });

  // Suscripción reactiva al AppStore (incluye cambios disparados desde H1 y H3)
  const unsub = store.subscribe((state, topics) => {
    if (topics.has('metric')) {
      metricSelect.value = state.metric;
      dssMap.setMetric(state.metric);
    }

    if (topics.has('view')) {
      chkHosp.checked = state.showHospitales;
      chkBordes.checked = state.showFronteras;
      dssMap.setShowHospitales(state.showHospitales);
      dssMap.setShowFronteras(state.showFronteras);
    }

    if (topics.has('filters')) {
      syncControlsFromStore();
      dssMap.setFilteredIds(store.hasActiveFilters() ? store.getFilteredIdSet() : null);

      const nextCodauto = state.filters.codauto;
      const nextCpro = state.filters.cpro;
      if (nextCpro !== lastCpro || nextCodauto !== lastCodauto) {
        lastCpro = nextCpro;
        lastCodauto = nextCodauto;
        if (nextCpro) {
          dssMap.zoomTo({ type: 'provincia', cpro: nextCpro });
        } else if (nextCodauto) {
          dssMap.zoomTo({ type: 'ccaa', codauto: nextCodauto });
        } else {
          dssMap.zoomTo({ type: 'spain' });
        }
      }

      currentPage = 1;
      renderKpis();
      renderTable();
    }

    if (topics.has('selection')) {
      dssMap.setSelectedMun(state.selectedMunId);
      renderDetailCard();
      renderTable();
    }
  });

  // Render inicial sincronizado con el estado actual del store (clave para lazy-mount)
  syncControlsFromStore();
  const initState = store.getState();
  dssMap.setFilteredIds(store.hasActiveFilters() ? store.getFilteredIdSet() : null);
  if (initState.selectedMunId) {
    dssMap.setSelectedMun(initState.selectedMunId);
  }
  if (initState.filters.cpro) {
    dssMap.zoomTo({ type: 'provincia', cpro: initState.filters.cpro });
  } else if (initState.filters.codauto) {
    dssMap.zoomTo({ type: 'ccaa', codauto: initState.filters.codauto });
  }
  renderKpis();
  renderDetailCard();
  renderTable();

  return {
    destroy: () => {
      if (searchDebounce !== null) window.clearTimeout(searchDebounce);
      unsub();
      dssMap.destroy();
    },
  };
}