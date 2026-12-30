import * as d3 from 'd3';
import { geoConicConformalSpain } from 'd3-composite-projections';
import type { CompositeProjection } from 'd3-composite-projections';
import type { Feature, Geometry } from 'geojson';
import type {
  AppDataset,
  Hospital,
  MapHighlightMode,
  MapMetricKey,
  MapZoomTarget,
  MunFeatureProps,
  Municipio,
} from '../types';
import { fmtDec, fmtInt } from '../state/store';

export interface SpainMapOptions {
  container: HTMLElement;
  dataset: AppDataset;
  legendContainer?: HTMLElement | null;
  initialMetric?: MapMetricKey;
  initialHighlightMode?: MapHighlightMode;
  showHospitales?: boolean;
  showFronteras?: boolean;
  onSelectMunicipio?: (mun: Municipio | null) => void;
  onHoverMunicipio?: (mun: Municipio | null) => void;
}

interface MetricConfig {
  label: string;
  unit: string;
  domain: [number, number];
  ticks: [string, string, string];
  interpolator: (t: number) => string;
  accessor: (m: Municipio) => number;
}

const METRIC_CONFIGS: Record<MapMetricKey, MetricConfig> = {
  ind_aislamiento: {
    label: 'Índice de Aislamiento (0–100)',
    unit: '',
    domain: [0, 100],
    ticks: ['0', '50', '100'],
    interpolator: d3.interpolateYlOrRd,
    accessor: (m) => m.ind_aislamiento,
  },
  dist_hosp_km: {
    label: 'Distancia al hospital (km)',
    unit: 'km',
    domain: [0, 70],
    ticks: ['0 km', '35 km', '≥70 km'],
    interpolator: d3.interpolateYlOrRd,
    accessor: (m) => m.dist_hosp_km,
  },
  tasa_envejecim: {
    label: 'Envejecimiento ≥65 años (%)',
    unit: '%',
    domain: [10, 60],
    ticks: ['≤10 %', '35 %', '≥60 %'],
    interpolator: d3.interpolateBuPu,
    accessor: (m) => m.tasa_envejecim,
  },
  tasa_fem_80: {
    label: 'Mujeres ≥80 años (%)',
    unit: '%',
    domain: [0, 18],
    ticks: ['0 %', '9 %', '≥18 %'],
    interpolator: d3.interpolateRdPu,
    accessor: (m) => m.tasa_fem_80,
  },
  renta_media_per: {
    label: 'Renta neta anual (€/pers.)',
    unit: '€',
    domain: [8000, 24000],
    ticks: ['≤8k €', '16k €', '≥24k €'],
    interpolator: d3.interpolateViridis,
    accessor: (m) => m.renta_media_per,
  },
};

const LEON_ANCHOR_IDS = new Set(['24089', '24222', '24225']);
const AST_GAL_CODAUTOS = new Set(['03', '12']);
const HIT_STRIDE = 1999;
const HIT_SCALE = 2;

function prefersReducedMotion(): boolean {
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

export class SpainMap {
  private readonly container: HTMLElement;
  private readonly dataset: AppDataset;
  private readonly legendContainer: HTMLElement | null;
  private readonly onSelectMunicipio?: (mun: Municipio | null) => void;
  private readonly onHoverMunicipio?: (mun: Municipio | null) => void;

  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D;
  private readonly hitCanvas: HTMLCanvasElement;
  private readonly hitCtx: CanvasRenderingContext2D;
  private readonly svg: d3.Selection<SVGSVGElement, unknown, null, undefined>;
  private readonly gZoom: d3.Selection<SVGGElement, unknown, null, undefined>;
  private readonly gBorders: d3.Selection<SVGGElement, unknown, null, undefined>;
  private readonly gHospitals: d3.Selection<SVGGElement, unknown, null, undefined>;
  private readonly gActive: d3.Selection<SVGGElement, unknown, null, undefined>;
  private readonly gAnnotations: d3.Selection<SVGGElement, unknown, null, undefined>;

  private projection: CompositeProjection;
  private svgPath: d3.GeoPath<unknown, d3.GeoPermissibleObjects>;
  private zoomBehavior: d3.ZoomBehavior<HTMLCanvasElement, unknown>;
  private transform: d3.ZoomTransform = d3.zoomIdentity;

  private width = 0;
  private height = 0;
  private dpr = Math.min(window.devicePixelRatio || 1, 2);

  private metric: MapMetricKey;
  private highlightMode: MapHighlightMode;
  private showHospitales: boolean;
  private showFronteras: boolean;
  private filteredIds: ReadonlySet<string> | null = null;
  private selectedId: string | null = null;
  private hoveredId: string | null = null;

  private readonly features: Array<Feature<Geometry, MunFeatureProps>>;
  private readonly colorKeyToFeatureIdx = new Map<number, number>();
  private readonly featureIdxToColorCss: string[] = [];
  private munPaths: Path2D[] = [];
  private condPaths: Path2D[] = [];

  private resizeObserver: ResizeObserver;
  private rafPending = false;
  private lastZoomTarget: MapZoomTarget = { type: 'spain' };

  constructor(opts: SpainMapOptions) {
    this.container = opts.container;
    this.dataset = opts.dataset;
    this.legendContainer = opts.legendContainer ?? null;
    this.onSelectMunicipio = opts.onSelectMunicipio;
    this.onHoverMunicipio = opts.onHoverMunicipio;

    this.metric = opts.initialMetric ?? 'ind_aislamiento';
    this.highlightMode = opts.initialHighlightMode ?? 'none';
    this.showHospitales = opts.showHospitales ?? true;
    this.showFronteras = opts.showFronteras ?? true;
    this.features = this.dataset.geo.municipios.features;

    for (let i = 0; i < this.features.length; i++) {
      const key = ((i + 1) * HIT_STRIDE) & 0xffffff;
      const r = (key >> 16) & 255;
      const g = (key >> 8) & 255;
      const b = key & 255;
      this.colorKeyToFeatureIdx.set(key, i);
      this.featureIdxToColorCss.push(`rgb(${r},${g},${b})`);
    }

    this.container.innerHTML = '';

    this.canvas = document.createElement('canvas');
    this.canvas.className = 'map-canvas';
    this.canvas.setAttribute('aria-hidden', 'true');
    const ctx = this.canvas.getContext('2d');
    if (!ctx) throw new Error('No se pudo inicializar el contexto 2D del mapa.');
    this.ctx = ctx;
    this.container.appendChild(this.canvas);

    this.hitCanvas = document.createElement('canvas');
    const hitCtx = this.hitCanvas.getContext('2d', { willReadFrequently: true });
    if (!hitCtx) throw new Error('No se pudo inicializar el canvas de hit-testing.');
    this.hitCtx = hitCtx;

    this.svg = d3
      .select(this.container)
      .append('svg')
      .attr('class', 'map-svg')
      .attr('aria-hidden', 'true');

    this.gZoom = this.svg.append('g').attr('class', 'map-zoom-layer');
    this.gBorders = this.gZoom.append('g').attr('class', 'map-borders-layer');
    this.gHospitals = this.gZoom.append('g').attr('class', 'map-hospitals-layer');
    this.gActive = this.gZoom.append('g').attr('class', 'map-active-layer');
    this.gAnnotations = this.gZoom.append('g').attr('class', 'map-annotations-layer');

    const controls = document.createElement('div');
    controls.className = 'map-zoom-controls';
    controls.innerHTML = `
      <button type="button" class="map-ctrl-btn" data-zoom="in" aria-label="Acercar mapa" title="Acercar">+</button>
      <button type="button" class="map-ctrl-btn" data-zoom="out" aria-label="Alejar mapa" title="Alejar">&minus;</button>
      <button type="button" class="map-ctrl-btn" data-zoom="reset" aria-label="Restablecer vista a toda España" title="Restablecer España">&#8634;</button>
    `;
    controls.addEventListener('click', (ev) => {
      const btn = (ev.target as HTMLElement).closest<HTMLButtonElement>('button[data-zoom]');
      if (!btn) return;
      const action = btn.dataset.zoom;
      const dur = prefersReducedMotion() ? 0 : 280;
      const sel = d3.select(this.canvas);
      if (action === 'in') {
        sel.transition().duration(dur).call(this.zoomBehavior.scaleBy, 1.6);
      } else if (action === 'out') {
        sel.transition().duration(dur).call(this.zoomBehavior.scaleBy, 1 / 1.6);
      } else if (action === 'reset') {
        this.zoomTo({ type: 'spain' });
      }
    });
    this.container.appendChild(controls);

    const captionEl = document.createElement('div');
    captionEl.className = 'map-caption-bar';
    captionEl.textContent =
      'Proyección cónica conforme (Canarias desplazada) · Pasa el cursor o haz clic en un municipio';
    this.container.appendChild(captionEl);

    this.projection = geoConicConformalSpain();
    this.svgPath = d3.geoPath(this.projection);

    this.zoomBehavior = d3
      .zoom<HTMLCanvasElement, unknown>()
      .scaleExtent([1, 20])
      .on('zoom', (event: d3.D3ZoomEvent<HTMLCanvasElement, unknown>) => {
        this.transform = event.transform;
        this.gZoom.attr('transform', this.transform.toString());
        this.updateVectorMarkerScales();
        this.scheduleRender();
      });

    d3.select(this.canvas).call(this.zoomBehavior);
    this.bindPointerEvents();

    this.resizeObserver = new ResizeObserver(() => {
      this.resize();
    });
    this.resizeObserver.observe(this.container);

    this.resize();
    this.renderLegend();
  }

  setMetric(metric: MapMetricKey): void {
    if (this.metric === metric) return;
    this.metric = metric;
    this.renderLegend();
    this.scheduleRender();
  }

  setHighlightMode(mode: MapHighlightMode): void {
    if (this.highlightMode === mode) return;
    this.highlightMode = mode;
    this.renderLegend();
    this.renderAnnotations();
    this.scheduleRender();
  }

  setShowHospitales(show: boolean): void {
    if (this.showHospitales === show) return;
    this.showHospitales = show;
    this.gHospitals.style('display', show ? '' : 'none');
  }

  setShowFronteras(show: boolean): void {
    if (this.showFronteras === show) return;
    this.showFronteras = show;
    this.gBorders.selectAll('.admin-border').style('display', show ? '' : 'none');
  }

  setFilteredIds(ids: ReadonlySet<string> | null): void {
    this.filteredIds = ids;
    this.scheduleRender();
  }

  setSelectedMun(codIne: string | null): void {
    this.selectedId = codIne;
    this.renderActiveOverlay();
  }

  zoomTo(target: MapZoomTarget): void {
    this.lastZoomTarget = target;
    const dur = prefersReducedMotion() ? 0 : 750;
    const sel = d3.select(this.canvas);

    if (target.type === 'spain') {
      sel.transition().duration(dur).call(this.zoomBehavior.transform, d3.zoomIdentity);
      return;
    }

    let subset: Array<Feature<Geometry, MunFeatureProps>> = [];
    if (target.type === 'provincia') {
      subset = this.features.filter((f) => f.properties.cpro === target.cpro);
    } else if (target.type === 'ccaa') {
      subset = this.features.filter((f) => f.properties.codauto === target.codauto);
    } else if (target.type === 'ccaa_multi') {
      const set = new Set(target.codautos);
      subset = this.features.filter((f) => set.has(f.properties.codauto));
    } else if (target.type === 'municipio') {
      const f = this.dataset.geo.munFeatureById.get(target.cod_ine);
      if (f) subset = [f];
    }

    if (subset.length === 0) return;

    const bounds = this.svgPath.bounds({
      type: 'FeatureCollection',
      features: subset,
    });
    const [[x0, y0], [x1, y1]] = bounds;
    const dx = Math.max(x1 - x0, 8);
    const dy = Math.max(y1 - y0, 8);
    const cx = (x0 + x1) / 2;
    const cy = (y0 + y1) / 2;
    const padFactor = target.type === 'municipio' ? 0.35 : 0.78;
    const scale = Math.max(
      1,
      Math.min(14, padFactor / Math.max(dx / this.width, dy / this.height))
    );
    const tx = this.width / 2 - scale * cx;
    const ty = this.height / 2 - scale * cy;

    const nextTransform = d3.zoomIdentity.translate(tx, ty).scale(scale);
    sel.transition().duration(dur).call(this.zoomBehavior.transform, nextTransform);
  }

  destroy(): void {
    this.resizeObserver.disconnect();
    this.hideTooltip();
  }

  private resize(): void {
    const rect = this.container.getBoundingClientRect();
    const w = Math.max(320, Math.round(rect.width));
    const h = Math.max(300, Math.round(rect.height));
    if (w === this.width && h === this.height && this.munPaths.length > 0) return;

    this.width = w;
    this.height = h;
    this.dpr = Math.min(window.devicePixelRatio || 1, 2);

    this.canvas.width = Math.round(w * this.dpr);
    this.canvas.height = Math.round(h * this.dpr);

    this.hitCanvas.width = Math.round(w * HIT_SCALE);
    this.hitCanvas.height = Math.round(h * HIT_SCALE);

    this.svg.attr('viewBox', `0 0 ${w} ${h}`);

    const padX = Math.round(w * 0.03);
    const padY = Math.round(h * 0.04);
    this.projection = geoConicConformalSpain().fitExtent(
      [
        [padX, padY],
        [w - padX, h - padY],
      ],
      this.dataset.geo.municipios
    );
    this.svgPath = d3.geoPath(this.projection);

    // Precomputar Path2D[] una sola vez por resize (evita re-proyectar en zoom/pan)
    this.munPaths = this.features.map((f) => new Path2D(this.svgPath(f) ?? ''));
    this.condPaths = this.dataset.geo.condominios.features.map(
      (c) => new Path2D(this.svgPath(c) ?? '')
    );

    this.zoomBehavior.translateExtent([
      [-w * 0.25, -h * 0.25],
      [w * 1.25, h * 1.25],
    ]);

    this.renderHitCanvas();
    this.renderStaticSvgLayers();
    this.renderAnnotations();
    this.renderActiveOverlay();
    this.scheduleRender();

    if (this.lastZoomTarget.type !== 'spain') {
      this.zoomTo(this.lastZoomTarget);
    }
  }

  private renderHitCanvas(): void {
    const ctx = this.hitCtx;
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, this.hitCanvas.width, this.hitCanvas.height);
    ctx.scale(HIT_SCALE, HIT_SCALE);
    for (let i = 0; i < this.munPaths.length; i++) {
      ctx.fillStyle = this.featureIdxToColorCss[i];
      ctx.fill(this.munPaths[i]);
    }
    ctx.restore();
  }

  private renderStaticSvgLayers(): void {
    this.gBorders.selectAll('*').remove();

    const compBorders = this.projection.getCompositionBorders();
    if (compBorders) {
      this.gBorders
        .append('path')
        .attr('d', compBorders)
        .attr('fill', 'none')
        .attr('stroke', '#475569')
        .attr('stroke-width', 1.1)
        .attr('stroke-dasharray', '4 3')
        .attr('vector-effect', 'non-scaling-stroke');
    }

    this.gBorders
      .append('path')
      .datum(this.dataset.geo.provinciasMesh)
      .attr('class', 'admin-border')
      .attr('d', this.svgPath)
      .attr('fill', 'none')
      .attr('stroke', '#475569')
      .attr('stroke-opacity', 0.42)
      .attr('stroke-width', 0.65)
      .attr('vector-effect', 'non-scaling-stroke')
      .style('display', this.showFronteras ? '' : 'none');

    this.gBorders
      .append('path')
      .datum(this.dataset.geo.ccaaMesh)
      .attr('class', 'admin-border')
      .attr('d', this.svgPath)
      .attr('fill', 'none')
      .attr('stroke', '#0f172a')
      .attr('stroke-opacity', 0.65)
      .attr('stroke-width', 1.1)
      .attr('vector-effect', 'non-scaling-stroke')
      .style('display', this.showFronteras ? '' : 'none');

    this.gHospitals.selectAll('*').remove();
    const hospProjected = this.dataset.hospitales
      .map((h) => ({ h, xy: this.projection([h.lon, h.lat]) }))
      .filter((d): d is { h: Hospital; xy: [number, number] } => d.xy !== null);

    this.gHospitals
      .selectAll('circle.hosp-dot')
      .data(hospProjected, (d) => (d as { h: Hospital }).h.cod_cnh)
      .join('circle')
      .attr('class', 'hosp-dot')
      .attr('cx', (d) => d.xy[0])
      .attr('cy', (d) => d.xy[1])
      .attr('r', (d) => this.baseHospitalRadius(d.h))
      .attr('fill', (d) =>
        d.h.dep.toLowerCase().includes('concierto') ? '#f59e0b' : '#0072b2'
      )
      .attr('fill-opacity', 0.88)
      .attr('stroke', '#ffffff')
      .attr('stroke-width', 0.75)
      .attr('vector-effect', 'non-scaling-stroke');

    this.gHospitals.style('display', this.showHospitales ? '' : 'none');
    this.updateVectorMarkerScales();
  }

  private baseHospitalRadius(h: Hospital): number {
    return Math.max(2.1, Math.min(5.2, 1.6 + Math.sqrt(Math.max(h.camas, 20)) * 0.11));
  }

  private updateVectorMarkerScales(): void {
    const k = this.transform.k;
    const invHosp = 1 / Math.pow(k, 0.65);
    const invPin = 1 / Math.pow(k, 0.75);

    this.gHospitals
      .selectAll<SVGCircleElement, { h: Hospital; xy: [number, number] }>('circle.hosp-dot')
      .attr('r', (d) => this.baseHospitalRadius(d.h) * invHosp);

    this.gAnnotations
      .selectAll<SVGCircleElement, unknown>('circle.annot-dot')
      .attr('r', 4.6 * invPin);

    this.gActive
      .selectAll<SVGCircleElement, unknown>('circle.active-hosp-dot')
      .attr('r', 4.8 * invPin);
  }

  private scheduleRender(): void {
    if (this.rafPending) return;
    this.rafPending = true;
    window.requestAnimationFrame(() => {
      this.rafPending = false;
      this.renderCanvas();
    });
  }

  private getColorForMunicipio(m: Municipio | undefined, cfg: MetricConfig): string {
    if (!m) return '#cbd5e1';

    if (this.filteredIds && !this.filteredIds.has(m.cod_ine)) {
      return '#e2e8f0';
    }

    if (this.highlightMode === 'desiertos') {
      if (this.metric === 'tasa_fem_80') {
        if (!m.es_desierto_hosp) return '#dbeafe';
        const val = cfg.accessor(m);
        const t = Math.max(0, Math.min(1, (val - cfg.domain[0]) / (cfg.domain[1] - cfg.domain[0])));
        return cfg.interpolator(0.2 + t * 0.8);
      }
      return m.es_desierto_hosp ? '#d55e00' : '#d8e3ee';
    }

    if (this.highlightMode === 'doble_penalizacion_h1') {
      return m.es_doble_penalizacion_h1 ? '#b91c1c' : '#dde4ec';
    }

    if (this.highlightMode === 'efecto_frontera') {
      return m.efecto_frontera_ccaa ? '#6d28d9' : '#dde4ec';
    }

    if (this.highlightMode === 'anclas_leon') {
      if (m.cpro !== '24') return '#e2e8f0';
      const val = cfg.accessor(m);
      const t = Math.max(0, Math.min(1, (val - cfg.domain[0]) / (cfg.domain[1] - cfg.domain[0])));
      return cfg.interpolator(t);
    }

    if (this.highlightMode === 'asturias_galicia') {
      if (!AST_GAL_CODAUTOS.has(m.codauto)) return '#e2e8f0';
      const val = cfg.accessor(m);
      const t = Math.max(0, Math.min(1, (val - cfg.domain[0]) / (cfg.domain[1] - cfg.domain[0])));
      return cfg.interpolator(t);
    }

    const val = cfg.accessor(m);
    if (!Number.isFinite(val)) return '#cbd5e1';
    const t = Math.max(0, Math.min(1, (val - cfg.domain[0]) / (cfg.domain[1] - cfg.domain[0])));
    return cfg.interpolator(t);
  }

  private renderCanvas(): void {
    const ctx = this.ctx;
    const cfg = METRIC_CONFIGS[this.metric];

    ctx.save();
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.clearRect(0, 0, this.width, this.height);

    ctx.translate(this.transform.x, this.transform.y);
    ctx.scale(this.transform.k, this.transform.k);

    const showMunStroke = this.transform.k >= 2.2;
    ctx.lineWidth = showMunStroke ? 0.45 / this.transform.k : 0.25 / this.transform.k;
    ctx.strokeStyle = 'rgba(15, 23, 42, 0.14)';

    for (let i = 0; i < this.munPaths.length; i++) {
      const m = this.dataset.munById.get(this.features[i].properties.cod_ine);
      ctx.fillStyle = this.getColorForMunicipio(m, cfg);
      ctx.fill(this.munPaths[i]);
      if (showMunStroke) {
        ctx.stroke(this.munPaths[i]);
      }
    }

    ctx.fillStyle = '#cbd5e1';
    ctx.strokeStyle = '#94a3b8';
    ctx.lineWidth = 0.4 / this.transform.k;
    for (let i = 0; i < this.condPaths.length; i++) {
      ctx.fill(this.condPaths[i]);
      ctx.stroke(this.condPaths[i]);
    }

    ctx.restore();
  }

  private renderAnnotations(): void {
    this.gAnnotations.selectAll('*').remove();

    if (this.highlightMode === 'anclas_leon') {
      const leon = this.dataset.munById.get('24089');
      const hosp = leon ? this.dataset.hospById.get(leon.cod_cnh_ref) : undefined;
      const hospXY = hosp ? this.projection([hosp.lon, hosp.lat]) : null;

      for (const cod of LEON_ANCHOR_IDS) {
        const feat = this.dataset.geo.munFeatureById.get(cod);
        const m = this.dataset.munById.get(cod);
        if (!feat || !m) continue;

        this.gAnnotations
          .append('path')
          .datum(feat)
          .attr('d', this.svgPath)
          .attr('fill', 'none')
          .attr('stroke', '#0f172a')
          .attr('stroke-width', 1.8)
          .attr('vector-effect', 'non-scaling-stroke');

        const mXY = this.projection([m.lon_mun, m.lat_mun]);
        if (mXY && hospXY && cod !== '24089') {
          this.gAnnotations
            .append('line')
            .attr('x1', mXY[0])
            .attr('y1', mXY[1])
            .attr('x2', hospXY[0])
            .attr('y2', hospXY[1])
            .attr('stroke', '#0f172a')
            .attr('stroke-width', 1.4)
            .attr('stroke-dasharray', '3 2')
            .attr('vector-effect', 'non-scaling-stroke');
        }
      }

      if (hospXY) {
        this.gAnnotations
          .append('circle')
          .attr('class', 'annot-dot')
          .attr('cx', hospXY[0])
          .attr('cy', hospXY[1])
          .attr('r', 4.6)
          .attr('fill', '#0072b2')
          .attr('stroke', '#ffffff')
          .attr('stroke-width', 1.4)
          .attr('vector-effect', 'non-scaling-stroke');
      }
      this.updateVectorMarkerScales();
    }
  }

  private renderActiveOverlay(): void {
    this.gActive.selectAll('*').remove();
    const activeIds = [this.selectedId, this.hoveredId].filter(
      (id, idx, arr): id is string => id !== null && arr.indexOf(id) === idx
    );

    for (const cod of activeIds) {
      const isSelected = cod === this.selectedId;
      const feat = this.dataset.geo.munFeatureById.get(cod);
      const m = this.dataset.munById.get(cod);
      if (!feat || !m) continue;

      this.gActive
        .append('path')
        .datum(feat)
        .attr('d', this.svgPath)
        .attr('fill', 'none')
        .attr('stroke', isSelected ? '#0f172a' : '#0f766e')
        .attr('stroke-width', isSelected ? 2.4 : 1.7)
        .attr('vector-effect', 'non-scaling-stroke');

      const hosp = this.dataset.hospById.get(m.cod_cnh_ref);
      const mXY = this.projection([m.lon_mun, m.lat_mun]);
      const hXY = hosp ? this.projection([hosp.lon, hosp.lat]) : null;
      if (mXY && hXY) {
        this.gActive
          .append('line')
          .attr('x1', mXY[0])
          .attr('y1', mXY[1])
          .attr('x2', hXY[0])
          .attr('y2', hXY[1])
          .attr('stroke', isSelected ? '#b91c1c' : '#0f172a')
          .attr('stroke-width', isSelected ? 2.0 : 1.4)
          .attr('stroke-dasharray', '4 3')
          .attr('vector-effect', 'non-scaling-stroke');

        this.gActive
          .append('circle')
          .attr('class', 'active-hosp-dot')
          .attr('cx', hXY[0])
          .attr('cy', hXY[1])
          .attr('r', 4.8)
          .attr('fill', '#b91c1c')
          .attr('stroke', '#ffffff')
          .attr('stroke-width', 1.4)
          .attr('vector-effect', 'non-scaling-stroke');
      }
    }
    this.updateVectorMarkerScales();
  }

  private renderLegend(): void {
    if (!this.legendContainer) return;

    if (this.highlightMode === 'desiertos' && this.metric !== 'tasa_fem_80') {
      this.legendContainer.innerHTML = `
        <div class="legend-swatch-list">
          <span class="legend-swatch-item"><span class="legend-swatch" style="background:#d55e00"></span>Desierto (&gt;30 km y sin CAP)</span>
          <span class="legend-swatch-item"><span class="legend-swatch" style="background:#d8e3ee"></span>Conectado</span>
          <span class="legend-swatch-item"><span class="legend-swatch" style="background:#0072b2;border-radius:999px"></span>Hospital público</span>
          <span class="legend-swatch-item"><span class="legend-swatch" style="background:#f59e0b;border-radius:999px"></span>Concierto RUP</span>
        </div>
      `;
      return;
    }

    if (this.highlightMode === 'doble_penalizacion_h1') {
      const nH1 = fmtInt(this.dataset.meta.h1.n_grupo);
      this.legendContainer.innerHTML = `
        <div class="legend-swatch-list">
          <span class="legend-swatch-item"><span class="legend-swatch" style="background:#b91c1c"></span>Cuadrante crítico H1 (${nH1} mun.)</span>
          <span class="legend-swatch-item"><span class="legend-swatch" style="background:#dde4ec"></span>Resto de España</span>
        </div>
      `;
      return;
    }

    if (this.highlightMode === 'efecto_frontera') {
      const nFrontera = fmtInt(this.dataset.meta.nacionales.n_efecto_frontera);
      this.legendContainer.innerHTML = `
        <div class="legend-swatch-list">
          <span class="legend-swatch-item"><span class="legend-swatch" style="background:#6d28d9"></span>Hospital más cercano en otra CC.AA. (${nFrontera})</span>
          <span class="legend-swatch-item"><span class="legend-swatch" style="background:#dde4ec"></span>Misma CC.AA.</span>
        </div>
      `;
      return;
    }

    const cfg = METRIC_CONFIGS[this.metric];
    const stops = [0, 0.25, 0.5, 0.75, 1]
      .map((t) => `${cfg.interpolator(t)} ${Math.round(t * 100)}%`)
      .join(', ');

    const extraTag =
      this.highlightMode === 'desiertos' && this.metric === 'tasa_fem_80'
        ? '<span class="legend-swatch-item"><span class="legend-swatch" style="background:#dbeafe"></span>Conectado (atenuado)</span>'
        : '';

    this.legendContainer.innerHTML = `
      <div class="legend-gradient-wrap">
        <span class="legend-title">${cfg.label}</span>
        <div class="legend-bar-box">
          <div class="legend-bar" style="background:linear-gradient(90deg, ${stops})"></div>
          <div class="legend-ticks">
            <span>${cfg.ticks[0]}</span>
            <span>${cfg.ticks[1]}</span>
            <span>${cfg.ticks[2]}</span>
          </div>
        </div>
      </div>
      ${extraTag}
    `;
  }

  private pickMunicipioAt(clientX: number, clientY: number): Municipio | null {
    const rect = this.canvas.getBoundingClientRect();
    const sx = clientX - rect.left;
    const sy = clientY - rect.top;
    const [bx, by] = this.transform.invert([sx, sy]);
    const hx = Math.round(bx * HIT_SCALE);
    const hy = Math.round(by * HIT_SCALE);
    if (hx < 0 || hy < 0 || hx >= this.hitCanvas.width || hy >= this.hitCanvas.height) {
      return null;
    }

    // Leer bloque 3×3 en hitCanvas (centro primero) y validar exactamente con isPointInPath
    const x0 = Math.max(0, hx - 1);
    const y0 = Math.max(0, hy - 1);
    const w = Math.min(this.hitCanvas.width - x0, hx - x0 + 2);
    const h = Math.min(this.hitCanvas.height - y0, hy - y0 + 2);
    const data = this.hitCtx.getImageData(x0, y0, w, h).data;

    const candidates: number[] = [];
    const seen = new Set<number>();

    const pushPixel = (px: number, py: number): void => {
      if (px < x0 || py < y0 || px >= x0 + w || py >= y0 + h) return;
      const off = ((py - y0) * w + (px - x0)) * 4;
      if (data[off + 3] < 200) return;
      const key = (data[off] << 16) | (data[off + 1] << 8) | data[off + 2];
      const idx = this.colorKeyToFeatureIdx.get(key);
      if (idx !== undefined && !seen.has(idx)) {
        seen.add(idx);
        candidates.push(idx);
      }
    };

    // Centro primero, después vecindad 3×3
    pushPixel(hx, hy);
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        if (dx === 0 && dy === 0) continue;
        pushPixel(hx + dx, hy + dy);
      }
    }

    // Verificación geométrica exacta en coordenadas base (CTM = identidad) -> 0 falsos positivos
    this.hitCtx.save();
    this.hitCtx.setTransform(1, 0, 0, 1, 0, 0);
    let matchedIdx: number | null = null;
    for (const idx of candidates) {
      if (this.hitCtx.isPointInPath(this.munPaths[idx], bx, by)) {
        matchedIdx = idx;
        break;
      }
    }
    this.hitCtx.restore();

    if (matchedIdx === null) return null;
    const cod = this.features[matchedIdx].properties.cod_ine;
    return this.dataset.munById.get(cod) ?? null;
  }

  private bindPointerEvents(): void {
    let pointerDownPos: [number, number] | null = null;

    this.canvas.addEventListener('pointerdown', (ev) => {
      pointerDownPos = [ev.clientX, ev.clientY];
    });

    this.canvas.addEventListener('pointermove', (ev) => {
      if (ev.buttons > 0) {
        this.hideTooltip();
        return;
      }
      const m = this.pickMunicipioAt(ev.clientX, ev.clientY);
      const nextId = m ? m.cod_ine : null;
      if (nextId !== this.hoveredId) {
        this.hoveredId = nextId;
        this.renderActiveOverlay();
        this.onHoverMunicipio?.(m);
      }
      if (m) {
        this.showTooltip(m, ev.clientX, ev.clientY);
      } else {
        this.hideTooltip();
      }
    });

    this.canvas.addEventListener('pointerleave', () => {
      if (this.hoveredId !== null) {
        this.hoveredId = null;
        this.renderActiveOverlay();
        this.onHoverMunicipio?.(null);
      }
      this.hideTooltip();
    });

    this.canvas.addEventListener('click', (ev) => {
      if (pointerDownPos) {
        const dist = Math.hypot(ev.clientX - pointerDownPos[0], ev.clientY - pointerDownPos[1]);
        if (dist > 5) return;
      }
      const m = this.pickMunicipioAt(ev.clientX, ev.clientY);
      this.selectedId = m ? m.cod_ine : null;
      this.renderActiveOverlay();
      this.onSelectMunicipio?.(m);
    });
  }

  private showTooltip(m: Municipio, clientX: number, clientY: number): void {
    const tt = document.getElementById('tooltip');
    if (!tt) return;

    const badges: string[] = [];
    if (m.es_desierto_hosp) {
      badges.push('<span class="tt-badge alert">Desierto hospitalario</span>');
    }
    if (m.es_doble_penalizacion_h1) {
      badges.push('<span class="tt-badge warn">Cuadrante H1</span>');
    }
    if (m.efecto_frontera_ccaa) {
      badges.push('<span class="tt-badge info">Frontera CC.AA.</span>');
    }

    const notes: string[] = [];
    if (m.pob_total < 50) {
      notes.push('Población <50 hab.: tasas con alta volatilidad estadística.');
    }
    if (m.nombre_hosp_ref.toLowerCase().includes('montalvos')) {
      notes.push('Complejo CAUSA: 183 camas propias en Los Montalvos (997 en el complejo).');
    }
    if (m.flag_pension_foral_na) {
      notes.push('Régimen foral (País Vasco): % pensiones no publicado (NaN).');
    } else if (m.flag_renta_imputada || m.flag_pension_imputada) {
      notes.push('Dato ADRH imputado por secreto estadístico provincial/tramo.');
    }

    tt.innerHTML = `
      <div class="tt-head">${m.nombre_mun}</div>
      <div class="tt-sub">${m.provincia} (${m.ccaa}) · INE ${m.cod_ine}</div>
      ${badges.length ? `<div class="tt-badges">${badges.join('')}</div>` : ''}
      <dl class="tt-grid">
        <dt>Índice aislamiento</dt><dd>${fmtDec(m.ind_aislamiento, 2)} / 100</dd>
        <dt>Dist. hospital</dt><dd>${fmtDec(m.dist_hosp_km, 2)} km</dd>
        <dt>Urgencias AP (CAP)</dt><dd>${m.tiene_cap ? 'Sí' : 'No'}</dd>
        <dt>Centros AP / 1.000 h.</dt><dd>${fmtDec(m.centros_ap_x1000, 2)}</dd>
        <dt>Población (2025)</dt><dd>${fmtInt(m.pob_total)} hab.</dd>
        <dt>Envejecimiento ≥65</dt><dd>${fmtDec(m.tasa_envejecim, 1)} %</dd>
        <dt>Mujeres ≥80</dt><dd>${fmtDec(m.tasa_fem_80, 2)} %</dd>
        <dt>Renta neta/pers.</dt><dd>${fmtInt(m.renta_media_per)} €</dd>
        <dt>Hospital ref.</dt><dd>${m.nombre_hosp_ref} (${fmtInt(m.camas_hosp_ref)} camas)</dd>
      </dl>
      ${notes.length ? `<div class="tt-note">${notes.join(' ')}</div>` : ''}
    `;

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

  private hideTooltip(): void {
    const tt = document.getElementById('tooltip');
    if (tt) tt.hidden = true;
  }
}