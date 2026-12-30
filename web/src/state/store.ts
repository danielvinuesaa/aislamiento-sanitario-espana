import type {
  AppDataset,
  AppState,
  FilterState,
  MapMetricKey,
  Municipio,
  StoreTopic,
} from '../types';

export type StoreListener = (state: Readonly<AppState>, topics: ReadonlySet<StoreTopic>) => void;

export function fmtInt(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return 'N/D';
  const rounded = Math.round(value);
  const sign = rounded < 0 ? '−' : '';
  const body = Math.abs(rounded)
    .toString()
    .replace(/\B(?=(\d{3})+(?!\d))/g, '.');
  return `${sign}${body}`;
}

export function fmtDec(value: number | null | undefined, digits = 2): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return 'N/D';
  const sign = value < 0 ? '−' : '';
  const [intPart, decPart] = Math.abs(value).toFixed(digits).split('.');
  const grouped = intPart.replace(/\B(?=(\d{3})+(?!\d))/g, '.');
  return decPart !== undefined ? `${sign}${grouped},${decPart}` : `${sign}${grouped}`;
}

const SUP_MAP: Record<string, string> = {
  '-': '⁻', '0': '⁰', '1': '¹', '2': '²', '3': '³',
  '4': '⁴', '5': '⁵', '6': '⁶', '7': '⁷', '8': '⁸', '9': '⁹',
};

export function fmtSci(p: number | null | undefined): string {
  if (p === null || p === undefined || !Number.isFinite(p)) return 'N/D';
  if (p >= 0.001) return fmtDec(p, 4);
  const [mant, exp] = p.toExponential(1).split('e');
  const expNum = Number(exp);
  const expSup = String(expNum).replace(/[-0-9]/g, (ch) => SUP_MAP[ch] ?? ch);
  return `${mant.replace('.', ',')}×10${expSup}`;
}

let srAnnounceTimer: number | null = null;

export function announceSR(message: string): void {
  const el = document.getElementById('sr-announcer');
  if (!el) return;
  if (srAnnounceTimer !== null) window.clearTimeout(srAnnounceTimer);
  el.textContent = '';
  srAnnounceTimer = window.setTimeout(() => {
    el.textContent = message;
    srAnnounceTimer = null;
  }, 20);
}

export function createDefaultFilters(): FilterState {
  return {
    codauto: null,
    cpro: null,
    tramos: [],
    onlyDesiertos: false,
    onlyH1: false,
    onlyFrontera: false,
    onlySinCap: false,
    minDistKm: 0,
    maxDistKm: 120,
    minEnvPct: 0,
    maxRenta: 40000,
    searchQuery: '',
    brushIds: null,
  };
}

export class AppStore {
  private readonly dataset: AppDataset;
  private state: AppState;
  private readonly listeners = new Set<StoreListener>();
  private filteredCache: Municipio[];
  private filteredIdSetCache: Set<string>;

  constructor(dataset: AppDataset) {
    this.dataset = dataset;
    this.state = {
      metric: 'ind_aislamiento',
      showHospitales: true,
      showFronteras: true,
      attenuateImputed: false,
      selectedMunId: null,
      hoveredMunId: null,
      activeStoryStep: 0,
      filters: createDefaultFilters(),
    };
    this.filteredCache = dataset.municipios;
    this.filteredIdSetCache = new Set(dataset.municipios.map((m) => m.cod_ine));
  }

  getDataset(): AppDataset {
    return this.dataset;
  }

  getState(): Readonly<AppState> {
    return this.state;
  }

  getFilteredMunicipios(): readonly Municipio[] {
    return this.filteredCache;
  }

  getFilteredIdSet(): ReadonlySet<string> {
    return this.filteredIdSetCache;
  }

  hasActiveFilters(): boolean {
    const f = this.state.filters;
    return (
      f.codauto !== null ||
      f.cpro !== null ||
      f.tramos.length > 0 ||
      f.onlyDesiertos ||
      f.onlyH1 ||
      f.onlyFrontera ||
      f.onlySinCap ||
      f.minDistKm > 0 ||
      f.maxDistKm < 120 ||
      f.minEnvPct > 0 ||
      f.maxRenta < 40000 ||
      f.searchQuery.trim().length > 0 ||
      f.brushIds !== null
    );
  }

  subscribe(listener: StoreListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  setMetric(metric: MapMetricKey): void {
    if (this.state.metric === metric) return;
    this.state = { ...this.state, metric };
    this.emit(['metric']);
  }

  setViewOption(
    key: 'showHospitales' | 'showFronteras' | 'attenuateImputed',
    value: boolean
  ): void {
    if (this.state[key] === value) return;
    this.state = { ...this.state, [key]: value };
    this.emit(['view']);
  }

  setSelectedMun(codIne: string | null): void {
    if (this.state.selectedMunId === codIne) return;
    this.state = { ...this.state, selectedMunId: codIne };
    if (codIne) {
      const m = this.dataset.munById.get(codIne);
      if (m) {
        announceSR(
          `Municipio seleccionado: ${m.nombre_mun} (${m.provincia}), distancia hospitalaria ${fmtDec(m.dist_hosp_km)} km, índice ${fmtDec(m.ind_aislamiento)}.`
        );
      }
    }
    this.emit(['selection']);
  }

  setHoveredMun(codIne: string | null): void {
    if (this.state.hoveredMunId === codIne) return;
    this.state = { ...this.state, hoveredMunId: codIne };
    this.emit(['hover']);
  }

  setActiveStoryStep(step: number): void {
    if (this.state.activeStoryStep === step) return;
    this.state = { ...this.state, activeStoryStep: step };
    this.emit(['story']);
  }

  updateFilters(partial: Partial<FilterState>, announce = true): void {
    const nextFilters: FilterState = { ...this.state.filters, ...partial };
    // Si cambia la CC.AA., limpiamos provincia incompatible
    if (partial.codauto !== undefined && partial.cpro === undefined && nextFilters.cpro) {
      const provMatch = this.dataset.meta.provincias_list.find(
        (p) => p.cpro === nextFilters.cpro
      );
      if (provMatch && nextFilters.codauto && provMatch.codauto !== nextFilters.codauto) {
        nextFilters.cpro = null;
      }
    }
    this.state = { ...this.state, filters: nextFilters };
    this.recomputeFiltered();
    if (announce) {
      announceSR(
        `Filtro aplicado: ${fmtInt(this.filteredCache.length)} municipios activos de ${fmtInt(this.dataset.municipios.length)}.`
      );
    }
    this.emit(['filters']);
  }

  setBrushIds(ids: Set<string> | null): void {
    this.updateFilters({ brushIds: ids }, true);
  }

  resetFilters(): void {
    this.state = {
      ...this.state,
      selectedMunId: null,
      filters: createDefaultFilters(),
    };
    this.recomputeFiltered();
    announceSR(`Filtros restablecidos: ${fmtInt(this.filteredCache.length)} municipios visibles.`);
    this.emit(['filters', 'selection']);
  }

  private recomputeFiltered(): void {
    const f = this.state.filters;
    const q = f.searchQuery.trim().toLowerCase();
    const tramoSet = f.tramos.length > 0 ? new Set(f.tramos) : null;

    const result: Municipio[] = [];
    const idSet = new Set<string>();

    for (const m of this.dataset.municipios) {
      if (f.codauto && m.codauto !== f.codauto) continue;
      if (f.cpro && m.cpro !== f.cpro) continue;
      if (tramoSet && !tramoSet.has(m.tramo_tamano)) continue;
      if (f.onlyDesiertos && !m.es_desierto_hosp) continue;
      if (f.onlyH1 && !m.es_doble_penalizacion_h1) continue;
      if (f.onlyFrontera && !m.efecto_frontera_ccaa) continue;
      if (f.onlySinCap && m.tiene_cap) continue;
      if (m.dist_hosp_km < f.minDistKm || m.dist_hosp_km > f.maxDistKm) continue;
      if (m.tasa_envejecim < f.minEnvPct) continue;
      if (m.renta_media_per > f.maxRenta) continue;
      if (f.brushIds && !f.brushIds.has(m.cod_ine)) continue;
      if (q) {
        const hay = `${m.nombre_mun} ${m.provincia} ${m.ccaa} ${m.cod_ine} ${m.nombre_hosp_ref}`.toLowerCase();
        if (!hay.includes(q)) continue;
      }
      result.push(m);
      idSet.add(m.cod_ine);
    }

    this.filteredCache = result;
    this.filteredIdSetCache = idSet;
  }

  private emit(topics: StoreTopic[]): void {
    const topicSet = new Set<StoreTopic>(topics);
    for (const listener of [...this.listeners]) {
      listener(this.state, topicSet);
    }
  }
}

export function createAppStore(dataset: AppDataset): AppStore {
  return new AppStore(dataset);
}