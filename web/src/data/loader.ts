import * as d3 from 'd3';
import * as topojson from 'topojson-client';
import type { Topology, GeometryCollection } from 'topojson-specification';
import type { Feature, FeatureCollection, Geometry } from 'geojson';
import type {
  AppDataset,
  CcaaH3Payload,
  Hospital,
  MetadataStats,
  MunFeatureProps,
  Municipio,
  TramoTamano,
} from '../types';

function toNum(v: string | undefined): number {
  if (v === undefined || v === '') return Number.NaN;
  return Number(v);
}

function toNullableNum(v: string | undefined): number | null {
  if (v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function toBool(v: string | undefined): boolean {
  return v === '1' || v === 'true' || v === 'True';
}

export async function loadAppDataset(): Promise<AppDataset> {
  const base = import.meta.env.BASE_URL;

  const [municipiosRaw, hospitales, ccaaH3, meta, topo] = await Promise.all([
    d3.csv(`${base}data/municipios.csv`, (d): Municipio => {
      const pobTotal = toNum(d.pob_total);
      const numConsultorios = toNum(d.num_consultorios);
      const numCentrosSalud = toNum(d.num_centros_salud);
      const centrosApCsv = toNum(d.centros_ap_x1000);
      const centrosApFallback =
        Number.isFinite(pobTotal) && pobTotal > 0
          ? ((numConsultorios + numCentrosSalud) / pobTotal) * 1000
          : 0;

      return {
        cod_ine: d.cod_ine ?? '',
        nombre_mun: d.nombre_mun ?? '',
        codauto: d.codauto ?? '',
        ccaa: d.ccaa ?? '',
        cpro: d.cpro ?? '',
        provincia: d.provincia ?? '',
        tramo_tamano: (d.tramo_tamano ?? '<=100') as TramoTamano,
        pob_total: pobTotal,
        pob_65_mas: toNum(d.pob_65_mas),
        pob_80_mas_muj: toNum(d.pob_80_mas_muj),
        var_pob_10a: toNullableNum(d.var_pob_10a),
        tasa_envejecim: toNum(d.tasa_envejecim),
        tasa_fem_80: toNum(d.tasa_fem_80),
        renta_media_per: toNum(d.renta_media_per),
        renta_media_hogar: toNum(d.renta_media_hogar),
        pct_ing_pension: toNullableNum(d.pct_ing_pension),
        flag_renta_imputada: toBool(d.flag_renta_imputada),
        flag_pension_imputada: toBool(d.flag_pension_imputada),
        flag_pension_foral_na: toBool(d.flag_pension_foral_na),
        superficie_km2: toNum(d.superficie_km2),
        densidad_pob: toNum(d.densidad_pob),
        lat_mun: toNum(d.lat_mun),
        lon_mun: toNum(d.lon_mun),
        num_consultorios: numConsultorios,
        num_centros_salud: numCentrosSalud,
        consultorios_x1000: toNum(d.consultorios_x1000),
        centros_ap_x1000: Number.isFinite(centrosApCsv) ? centrosApCsv : centrosApFallback,
        tiene_cap: toBool(d.tiene_cap),
        dist_hosp_km: toNum(d.dist_hosp_km),
        ind_aislamiento: toNum(d.ind_aislamiento),
        cod_cnh_ref: d.cod_cnh_ref ?? '',
        nombre_hosp_ref: d.nombre_hosp_ref ?? '',
        dep_hosp_cercano: d.dep_hosp_cercano ?? '',
        camas_hosp_ref: toNum(d.camas_hosp_ref),
        efecto_frontera_ccaa: toBool(d.efecto_frontera_ccaa),
        es_doble_penalizacion_h1: toBool(d.es_doble_penalizacion_h1),
        es_desierto_hosp: toBool(d.es_desierto_hosp),
      };
    }),
    d3.json<Hospital[]>(`${base}data/hospitales.json`),
    d3.json<CcaaH3Payload>(`${base}data/ccaa_h3.json`),
    d3.json<MetadataStats>(`${base}data/metadata_stats.json`),
    d3.json<Topology>(`${base}data/espana_municipios.topojson`),
  ]);

  if (!hospitales || !ccaaH3 || !meta || !topo) {
    throw new Error('Error al cargar los activos estáticos en public/data/.');
  }

  for (const row of ccaaH3.resumen_ccaa) {
    if (!Number.isFinite(row.centros_ap_x1000_hab)) {
      row.centros_ap_x1000_hab = row.consultorios_x1000_hab;
    }
  }

  const munById = new Map<string, Municipio>();
  for (const m of municipiosRaw) {
    munById.set(m.cod_ine, m);
  }

  const hospById = new Map<string, Hospital>();
  for (const h of hospitales) {
    hospById.set(h.cod_cnh, h);
  }

  const munObj = topo.objects.municipios as GeometryCollection<MunFeatureProps>;
  const condObj = topo.objects.condominios as GeometryCollection<{ natcode: string }>;
  const provObj = topo.objects.provincias as GeometryCollection;
  const ccaaObj = topo.objects.ccaa as GeometryCollection;

  const munFeatures = topojson.feature(
    topo,
    munObj
  ) as unknown as FeatureCollection<Geometry, MunFeatureProps>;
  const condFeatures = topojson.feature(
    topo,
    condObj
  ) as unknown as FeatureCollection<Geometry, { natcode: string }>;

  const munFeatureById = new Map<string, Feature<Geometry, MunFeatureProps>>();
  for (const f of munFeatures.features) {
    munFeatureById.set(f.properties.cod_ine, f);
  }

  const provinciasMesh = topojson.mesh(topo, provObj, (a, b) => a !== b);
  const ccaaMesh = topojson.mesh(topo, ccaaObj);

  return {
    municipios: municipiosRaw,
    munById,
    hospitales,
    hospById,
    ccaaH3,
    meta,
    geo: {
      municipios: munFeatures,
      munFeatureById,
      condominios: condFeatures,
      provinciasMesh,
      ccaaMesh,
    },
  };
}