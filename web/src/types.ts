import type { Feature, FeatureCollection, Geometry, MultiLineString } from 'geojson';

export type TramoTamano =
  | '<=100'
  | '101-1.000'
  | '1.001-10.000'
  | '10.001-50.000'
  | '>50.000';

export type MapMetricKey =
  | 'ind_aislamiento'
  | 'dist_hosp_km'
  | 'tasa_envejecim'
  | 'tasa_fem_80'
  | 'renta_media_per';

export type MapHighlightMode =
  | 'none'
  | 'anclas_leon'
  | 'desiertos'
  | 'doble_penalizacion_h1'
  | 'efecto_frontera'
  | 'asturias_galicia';

export type MapZoomTarget =
  | { type: 'spain' }
  | { type: 'provincia'; cpro: string }
  | { type: 'ccaa'; codauto: string }
  | { type: 'ccaa_multi'; codautos: string[] }
  | { type: 'municipio'; cod_ine: string };

export interface Municipio {
  cod_ine: string;
  nombre_mun: string;
  codauto: string;
  ccaa: string;
  cpro: string;
  provincia: string;
  tramo_tamano: TramoTamano;
  pob_total: number;
  pob_65_mas: number;
  pob_80_mas_muj: number;
  var_pob_10a: number | null;
  tasa_envejecim: number;
  tasa_fem_80: number;
  renta_media_per: number;
  renta_media_hogar: number;
  pct_ing_pension: number | null;
  flag_renta_imputada: boolean;
  flag_pension_imputada: boolean;
  flag_pension_foral_na: boolean;
  superficie_km2: number;
  densidad_pob: number;
  lat_mun: number;
  lon_mun: number;
  num_consultorios: number;
  num_centros_salud: number;
  consultorios_x1000: number;
  centros_ap_x1000: number;
  tiene_cap: boolean;
  dist_hosp_km: number;
  ind_aislamiento: number;
  cod_cnh_ref: string;
  nombre_hosp_ref: string;
  dep_hosp_cercano: string;
  camas_hosp_ref: number;
  efecto_frontera_ccaa: boolean;
  es_doble_penalizacion_h1: boolean;
  es_desierto_hosp: boolean;
}

export interface Hospital {
  cod_cnh: string;
  nombre_hosp: string;
  cod_ine: string;
  municipio: string;
  provincia: string;
  codauto: string;
  ccaa: string;
  lat: number;
  lon: number;
  camas: number;
  dep: string;
  n_mun: number;
  pob: number;
  pob65: number;
  dist_max_km: number;
  geo_source: string;
}

export interface CcaaResumenH3 {
  codauto: string;
  ccaa: string;
  n_municipios: number;
  pob_total: number;
  pob_65_mas: number;
  superficie_km2: number;
  densidad_pob_ccaa: number;
  tasa_envejecim_ccaa: number;
  renta_pond_pob: number;
  dist_pond_65_km: number;
  dist_pond_pob_km: number;
  dist_mediana_mun_km: number;
  ind_aislam_pond_65: number;
  camas_hosp_ref_mediana_mun: number;
  num_consultorios_total: number;
  num_centros_salud_total?: number;
  num_centros_ap_total?: number;
  consultorios_x1000_hab: number;
  centros_ap_x1000_hab: number;
  n_mun_desierto: number;
  pct_mun_desierto: number;
  pct_pob_desierto: number;
  pct_pob65_desierto: number;
  pct_mun_frontera_ccaa: number;
  n_hospitales: number;
  n_hosp_publica: number;
  n_hosp_concierto: number;
  camas_totales_ccaa: number;
  camas_hosp_mediana_cat: number;
  camas_hosp_media_cat: number;
  camas_x1000_hab: number;
}

export interface CcaaTramoH3 {
  codauto: string;
  ccaa: string;
  tramo_tamano: TramoTamano;
  n_mun: number;
  pob_total: number;
  pob_65_mas: number;
  dist_pond_65_km: number;
  dist_med_km: number;
  ind_aislam_med: number;
  num_consultorios: number;
  num_centros_salud?: number;
  consultorios_x1000_hab: number;
  centros_ap_x1000_hab?: number;
  pct_sin_cap: number;
  pct_desierto: number;
}

export interface CcaaH3Payload {
  resumen_ccaa: CcaaResumenH3[];
  por_tramo: CcaaTramoH3[];
}

export interface BoxplotStats {
  n: number;
  min: number;
  p10: number;
  w_low: number;
  q1: number;
  median: number;
  mean: number;
  q3: number;
  w_high: number;
  p90: number;
  max: number;
}

export interface AnclaLeonItem {
  cod_ine: string;
  nombre_mun: string;
  pob_total?: number;
  dist_hosp_km: number;
  tiene_cap: boolean | number;
  ind_aislamiento: number;
  tasa_envejecim: number;
  tasa_fem_80: number;
  nombre_hosp_ref?: string;
  camas_hosp_ref?: number;
  [key: string]: unknown;
}

export interface MetadataStats {
  nacionales: {
    n_municipios: number;
    pob_total: number;
    pob_65_mas: number;
    pob_80_mas_muj: number;
    superficie_km2: number;
    n_hospitales: number;
    n_hosp_publica: number;
    n_hosp_concierto: number;
    n_sin_cap: number;
    n_con_cap: number;
    n_desiertos: number;
    pob_desiertos: number;
    pob65_desiertos: number;
    n_efecto_frontera: number;
    pct_efecto_frontera: number;
    dist_mediana_mun_km: number;
    dist_pond_65_nac_km: number;
    renta_pond_pob_nac: number;
  };
  calibracion: {
    d_min: number;
    d_p99: number;
    d_max: number;
    env_min: number;
    env_p99: number;
    env_max: number;
    q1_renta: number;
  };
  h1: {
    n_grupo: number;
    pob_grupo: number;
    dist_med_grupo: number;
    dist_med_resto: number;
    ind_med_grupo: number;
    ind_med_resto: number;
    pension_med_grupo: number;
    pension_med_resto: number;
    var10a_med_grupo: number;
    var10a_med_resto: number;
    mann_whitney_u: number;
    p_value: number;
  };
  h2: {
    global: {
      desierto: BoxplotStats;
      conectado: BoxplotStats;
      mann_whitney_u: number;
      p_value: number;
    };
    ols?: {
      r2: number;
      efecto_neto_pp: number;
      p_value: number;
    };
    por_banda_env: Array<{
      banda: string;
      desierto: BoxplotStats;
      conectado: BoxplotStats;
      p_value: number | null;
    }>;
    por_tramo: Array<{
      tramo: TramoTamano;
      desierto: BoxplotStats;
      conectado: BoxplotStats;
    }>;
  };
  anclas_leon: AnclaLeonItem[];
  top10_aislamiento: Array<Record<string, unknown>>;
  tramos_orden: TramoTamano[];
  ccaa_list: Array<{ codauto: string; ccaa: string }>;
  provincias_list: Array<{ cpro: string; provincia: string; codauto: string }>;
}

export interface MunFeatureProps {
  cod_ine: string;
  cpro: string;
  codauto: string;
}

export interface AppDataset {
  municipios: Municipio[];
  munById: Map<string, Municipio>;
  hospitales: Hospital[];
  hospById: Map<string, Hospital>;
  ccaaH3: CcaaH3Payload;
  meta: MetadataStats;
  geo: {
    municipios: FeatureCollection<Geometry, MunFeatureProps>;
    munFeatureById: Map<string, Feature<Geometry, MunFeatureProps>>;
    condominios: FeatureCollection<Geometry, { natcode: string }>;
    provinciasMesh: MultiLineString;
    ccaaMesh: MultiLineString;
  };
}

export interface FilterState {
  codauto: string | null;
  cpro: string | null;
  tramos: TramoTamano[];
  onlyDesiertos: boolean;
  onlyH1: boolean;
  onlyFrontera: boolean;
  onlySinCap: boolean;
  minDistKm: number;
  maxDistKm: number;
  minEnvPct: number;
  maxRenta: number;
  searchQuery: string;
  brushIds: Set<string> | null;
}

export type StoreTopic =
  | 'filters'
  | 'metric'
  | 'view'
  | 'selection'
  | 'hover'
  | 'story';

export interface AppState {
  metric: MapMetricKey;
  showHospitales: boolean;
  showFronteras: boolean;
  attenuateImputed: boolean;
  selectedMunId: string | null;
  hoveredMunId: string | null;
  activeStoryStep: number;
  filters: FilterState;
}