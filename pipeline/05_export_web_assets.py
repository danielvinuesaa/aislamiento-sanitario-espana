#!/usr/bin/env python3
"""
Fase 1 — Script 05: Exportación de activos web ligeros y generación de TopoJSON.

Entradas:
  - data/processed/municipios_master.parquet
  - data/processed/hospitales_320.parquet
  - data/processed/ccaa_resumen_h3.parquet
  - data/raw/lineas_limite.gpkg

Salidas (web/public/data/):
  - municipios.csv
  - hospitales.json
  - ccaa_h3.json
  - metadata_stats.json
  - espana_municipios.topojson (4 capas: municipios, condominios, provincias, ccaa)
"""

from __future__ import annotations

import gzip
import json
import shutil
import subprocess
from pathlib import Path
from typing import Any, Dict, List

import geopandas as gpd
import numpy as np
import pandas as pd
from scipy import stats

ROOT = Path(__file__).resolve().parents[1]
RAW_DIR = ROOT / "data" / "raw"
INTERIM_DIR = ROOT / "data" / "interim"
PROCESSED_DIR = ROOT / "data" / "processed"
WEB_DATA_DIR = ROOT / "web" / "public" / "data"
WEB_DATA_DIR.mkdir(parents=True, exist_ok=True)

TRAMO_ORDEN = ["<=100", "101-1.000", "1.001-10.000", "10.001-50.000", ">50.000"]
BANDA_ENV_ORDEN = ["<=20%", "20-30%", "30-40%", ">40%"]

def dump_strict_json(obj: Any, indent: int | None = None) -> str:
    """Convierte NaN/Inf residuales a None y serializa en JSON estricto (RFC 8259)."""
    def _clean(x: Any) -> Any:
        if isinstance(x, float) and (np.isnan(x) or np.isinf(x)):
            return None
        if isinstance(x, dict):
            return {k: _clean(v) for k, v in x.items()}
        if isinstance(x, list):
            return [_clean(v) for v in x]
        return x

    kwargs: Dict[str, Any] = {"ensure_ascii": False, "allow_nan": False}
    if indent is None:
        kwargs["separators"] = (",", ":")
    else:
        kwargs["indent"] = indent
    return json.dumps(_clean(obj), **kwargs)

def file_size_report(path: Path) -> str:
    raw_bytes = path.read_bytes()
    gz_bytes = gzip.compress(raw_bytes, compresslevel=9)
    return f"{len(raw_bytes) / 1024:,.1f} KB (gzip: {len(gz_bytes) / 1024:,.1f} KB)"


def weighted_mean(values: pd.Series, weights: pd.Series) -> float:
    mask = values.notna() & weights.notna() & (weights > 0)
    if not mask.any():
        return float("nan")
    return float(np.average(values[mask], weights=weights[mask]))


def boxplot_stats(series: pd.Series) -> Dict[str, Any]:
    s = series.dropna().to_numpy(dtype=float)
    if len(s) == 0:
        return {"n": 0}
    q10, q25, q50, q75, q90 = np.percentile(s, [10, 25, 50, 75, 90])
    iqr = q75 - q25
    w_low = float(np.min(s[s >= q25 - 1.5 * iqr])) if np.any(s >= q25 - 1.5 * iqr) else float(q25)
    w_high = float(np.max(s[s <= q75 + 1.5 * iqr])) if np.any(s <= q75 + 1.5 * iqr) else float(q75)
    return {
        "n": int(len(s)),
        "min": round(float(np.min(s)), 2),
        "p10": round(float(q10), 2),
        "w_low": round(w_low, 2),
        "q1": round(float(q25), 2),
        "median": round(float(q50), 2),
        "mean": round(float(np.mean(s)), 2),
        "q3": round(float(q75), 2),
        "w_high": round(w_high, 2),
        "p90": round(float(q90), 2),
        "max": round(float(np.max(s)), 2),
    }


# ---------------------------------------------------------------------------
# 1. Exportar municipios.csv (compacto para d3.csv)
# ---------------------------------------------------------------------------

def export_municipios_csv(df: pd.DataFrame) -> Path:
    out = pd.DataFrame(
        {
            "cod_ine": df["cod_ine"].astype(str),
            "nombre_mun": df["nombre_mun"].astype(str),
            "codauto": df["codauto"].astype(str),
            "ccaa": df["ccaa"].astype(str),
            "cpro": df["cpro"].astype(str),
            "provincia": df["provincia"].astype(str),
            "tramo_tamano": df["tramo_tamano"].astype(str),
            "pob_total": df["pob_total"].astype(int),
            "pob_65_mas": df["pob_65_mas"].astype(int),
            "pob_80_mas_muj": df["pob_80_mas_muj"].astype(int),
            "var_pob_10a": df["var_pob_10a"].round(2),
            "tasa_envejecim": df["tasa_envejecim"].round(2),
            "tasa_fem_80": df["tasa_fem_80"].round(2),
            "renta_media_per": df["renta_media_per"].round(0).astype(int),
            "renta_media_hogar": df["renta_media_hogar"].round(0).astype(int),
            "pct_ing_pension": df["pct_ing_pension"].round(1),
            "flag_renta_imputada": df["flag_renta_imputada"].astype(int),
            "flag_pension_imputada": df["flag_pension_imputada"].astype(int),
            "flag_pension_foral_na": df["flag_pension_foral_na"].astype(int),
            "superficie_km2": df["superficie_km2"].round(2),
            "densidad_pob": df["densidad_pob"].round(2),
            "lat_mun": df["lat_mun"].round(4),
            "lon_mun": df["lon_mun"].round(4),
            "num_consultorios": df["num_consultorios"].astype(int),
            "num_centros_salud": df["num_centros_salud"].astype(int),
            "consultorios_x1000": df["consultorios_x1000"].round(2),
            "centros_ap_x1000": df["centros_ap_x1000"].round(2),
            "tiene_cap": df["tiene_cap"].astype(int),
            "dist_hosp_km": df["dist_hosp_km"].round(2),
            "ind_aislamiento": df["ind_aislamiento"].round(2),
            "cod_cnh_ref": df["cod_cnh_ref"].astype(str),
            "nombre_hosp_ref": df["nombre_hosp_ref"].astype(str),
            "dep_hosp_cercano": df["dep_hosp_cercano"].astype(str),
            "camas_hosp_ref": df["camas_hosp_ref"].astype(int),
            "efecto_frontera_ccaa": df["efecto_frontera_ccaa"].astype(int),
            "es_doble_penalizacion_h1": df["es_doble_penalizacion_h1"].astype(int),
            "es_desierto_hosp": df["es_desierto_hosp"].astype(int),
        }
    )

    out_path = WEB_DATA_DIR / "municipios.csv"
    out.to_csv(out_path, index=False, encoding="utf-8")
    print(f"[OK] municipios.csv: {len(out)} filas x {len(out.columns)} cols | {file_size_report(out_path)}")
    return out_path


# ---------------------------------------------------------------------------
# 2. Exportar hospitales.json (320 hospitales)
# ---------------------------------------------------------------------------

def export_hospitales_json(hosp: pd.DataFrame) -> Path:
    records = []
    for _, r in hosp.iterrows():
        records.append(
            {
                "cod_cnh": str(r["cod_cnh"]),
                "nombre_hosp": str(r["nombre_hosp"]),
                "cod_ine": str(r["cod_ine"]),
                "municipio": str(r["municipio_cnh"]),
                "provincia": str(r["provincia"]),
                "codauto": str(r["codauto"]),
                "ccaa": str(r["ccaa"]),
                "lat": round(float(r["lat_hosp"]), 5),
                "lon": round(float(r["lon_hosp"]), 5),
                "camas": int(r["camas"]),
                "dep": str(r["dep_hosp_cercano"]),
                "n_mun": int(r["n_mun_asignados"]),
                "pob": int(r["pob_asignada"]),
                "pob65": int(r["pob65_asignada"]),
                "dist_max_km": round(float(r["dist_max_asignada_km"]), 2),
                "geo_source": str(r["geo_source"]),
            }
        )

    out_path = WEB_DATA_DIR / "hospitales.json"
    out_path.write_text(dump_strict_json(records), encoding="utf-8")
    print(f"[OK] hospitales.json: {len(records)} centros | {file_size_report(out_path)}")
    return out_path


# ---------------------------------------------------------------------------
# 3. Exportar ccaa_h3.json (resumen CCAA + desglose CCAA x tramo_tamano)
# ---------------------------------------------------------------------------

def export_ccaa_h3_json(df: pd.DataFrame, ccaa_h3: pd.DataFrame) -> Path:
    resumen_ccaa = json.loads(ccaa_h3.to_json(orient="records", force_ascii=False))

    por_tramo: List[Dict[str, Any]] = []
    for (codauto, ccaa, tramo), g in df.groupby(["codauto", "ccaa", "tramo_tamano"], observed=False):
        pob = int(g["pob_total"].sum())
        pob65 = int(g["pob_65_mas"].sum())
        cons = int(g["num_consultorios"].sum())
        centros_ap = int((g["num_consultorios"] + g["num_centros_salud"]).sum())
        por_tramo.append(
            {
                "codauto": str(codauto),
                "ccaa": str(ccaa),
                "tramo_tamano": str(tramo),
                "n_mun": int(len(g)),
                "pob_total": pob,
                "pob_65_mas": pob65,
                "dist_pond_65_km": round(weighted_mean(g["dist_hosp_km"], g["pob_65_mas"]), 2),
                "dist_med_km": round(float(g["dist_hosp_km"].median()), 2),
                "ind_aislam_med": round(float(g["ind_aislamiento"].median()), 2),
                "num_consultorios": cons,
                "num_centros_ap": centros_ap,
                "consultorios_x1000_hab": round(cons / pob * 1000.0, 3) if pob > 0 else 0.0,
                "centros_ap_x1000_hab": round(centros_ap / pob * 1000.0, 3) if pob > 0 else 0.0,
                "pct_sin_cap": round(float((~g["tiene_cap"]).mean() * 100.0), 1),
                "pct_desierto": round(float(g["es_desierto_hosp"].mean() * 100.0), 1),
            }
        )

    payload = {
        "resumen_ccaa": resumen_ccaa,
        "por_tramo": por_tramo,
    }
    out_path = WEB_DATA_DIR / "ccaa_h3.json"
    out_path.write_text(dump_strict_json(payload), encoding="utf-8")
    print(f"[OK] ccaa_h3.json: {len(resumen_ccaa)} CCAA + {len(por_tramo)} celdas (CCAA x tramo) | {file_size_report(out_path)}")
    return out_path


# ---------------------------------------------------------------------------
# 4. Exportar metadata_stats.json (sincronización 100 % narrativa <-> datos)
# ---------------------------------------------------------------------------

def export_metadata_stats(df: pd.DataFrame, hosp: pd.DataFrame) -> Path:
    q1_renta = float(df["renta_media_per"].quantile(0.25))
    g_h1 = df[df["es_doble_penalizacion_h1"]]
    g_h1_rest = df[~df["es_doble_penalizacion_h1"]]
    u_h1, p_h1 = stats.mannwhitneyu(g_h1["dist_hosp_km"], g_h1_rest["dist_hosp_km"], alternative="greater")

    g_des = df[df["es_desierto_hosp"]]
    g_con = df[~df["es_desierto_hosp"]]
    u_h2, p_h2 = stats.mannwhitneyu(g_des["tasa_fem_80"], g_con["tasa_fem_80"], alternative="greater")

    # Boxplots H2 por banda de envejecimiento y por tramo_tamano
    df_tmp = df.copy()
    df_tmp["banda_env"] = pd.cut(df_tmp["tasa_envejecim"], bins=[-1, 20, 30, 40, 100], labels=BANDA_ENV_ORDEN)

    h2_por_banda = []
    for banda in BANDA_ENV_ORDEN:
        sub = df_tmp[df_tmp["banda_env"] == banda]
        s_des = sub[sub["es_desierto_hosp"]]["tasa_fem_80"]
        s_con = sub[~sub["es_desierto_hosp"]]["tasa_fem_80"]
        p_val = float(stats.mannwhitneyu(s_des, s_con, alternative="greater").pvalue) if len(s_des) > 0 and len(s_con) > 0 else None
        h2_por_banda.append(
            {
                "banda": banda,
                "desierto": boxplot_stats(s_des),
                "conectado": boxplot_stats(s_con),
                "p_value": p_val,
            }
        )

    h2_por_tramo = []
    for tramo in TRAMO_ORDEN:
        sub = df_tmp[df_tmp["tramo_tamano"] == tramo]
        s_des = sub[sub["es_desierto_hosp"]]["tasa_fem_80"]
        s_con = sub[~sub["es_desierto_hosp"]]["tasa_fem_80"]
        h2_por_tramo.append(
            {
                "tramo": tramo,
                "desierto": boxplot_stats(s_des),
                "conectado": boxplot_stats(s_con),
            }
        )

    anclas_cols = [
        "cod_ine", "nombre_mun", "provincia", "pob_total", "densidad_pob",
        "tasa_envejecim", "tasa_fem_80", "renta_media_per", "pct_ing_pension",
        "var_pob_10a", "dist_hosp_km", "tiene_cap", "num_consultorios",
        "ind_aislamiento", "nombre_hosp_ref", "camas_hosp_ref",
    ]
    anclas = json.loads(df[df["cod_ine"].isin(["24089", "24222", "24225"])][anclas_cols].to_json(orient="records", force_ascii=False))
    top10 = json.loads(
        df.sort_values(["ind_aislamiento", "dist_hosp_km"], ascending=False)
        .head(10)[anclas_cols]
        .to_json(orient="records", force_ascii=False)
    )

    ccaa_list = (
        df[["codauto", "ccaa"]]
        .drop_duplicates()
        .sort_values("ccaa")
        .to_dict(orient="records")
    )
    prov_list = (
        df[["cpro", "provincia", "codauto"]]
        .drop_duplicates()
        .sort_values("provincia")
        .to_dict(orient="records")
    )

    meta = {
        "nacionales": {
            "n_municipios": int(len(df)),
            "pob_total": int(df["pob_total"].sum()),
            "pob_65_mas": int(df["pob_65_mas"].sum()),
            "pob_80_mas_muj": int(df["pob_80_mas_muj"].sum()),
            "superficie_km2": round(float(df["superficie_km2"].sum()), 1),
            "n_hospitales": int(len(hosp)),
            "n_hosp_publica": int((hosp["dep_hosp_cercano"] == "Pública directa").sum()),
            "n_hosp_concierto": int((hosp["dep_hosp_cercano"] != "Pública directa").sum()),
            "n_sin_cap": int((~df["tiene_cap"]).sum()),
            "n_con_cap": int(df["tiene_cap"].sum()),
            "n_desiertos": int(len(g_des)),
            "pob_desiertos": int(g_des["pob_total"].sum()),
            "pob65_desiertos": int(g_des["pob_65_mas"].sum()),
            "n_efecto_frontera": int(df["efecto_frontera_ccaa"].sum()),
            "pct_efecto_frontera": round(float(df["efecto_frontera_ccaa"].mean() * 100.0), 2),
            "dist_mediana_mun_km": round(float(df["dist_hosp_km"].median()), 2),
            "dist_pond_65_nac_km": round(weighted_mean(df["dist_hosp_km"], df["pob_65_mas"]), 2),
            "renta_pond_pob_nac": round(weighted_mean(df["renta_media_per"], df["pob_total"]), 1),
        },
        "calibracion": {
            "d_min": round(float(df["dist_hosp_km"].min()), 3),
            "d_p99": round(float(df["dist_hosp_km"].quantile(0.99)), 3),
            "d_max": round(float(df["dist_hosp_km"].max()), 3),
            "env_min": round(float(df["tasa_envejecim"].min()), 2),
            "env_p99": round(float(df["tasa_envejecim"].quantile(0.99)), 2),
            "env_max": round(float(df["tasa_envejecim"].max()), 2),
            "q1_renta": round(q1_renta, 1),
        },
        "h1": {
            "n_grupo": int(len(g_h1)),
            "pob_grupo": int(g_h1["pob_total"].sum()),
            "dist_med_grupo": round(float(g_h1["dist_hosp_km"].median()), 2),
            "dist_med_resto": round(float(g_h1_rest["dist_hosp_km"].median()), 2),
            "ind_med_grupo": round(float(g_h1["ind_aislamiento"].median()), 2),
            "ind_med_resto": round(float(g_h1_rest["ind_aislamiento"].median()), 2),
            "pension_med_grupo": round(float(g_h1["pct_ing_pension"].median()), 1),
            "pension_med_resto": round(float(g_h1_rest["pct_ing_pension"].median()), 1),
            "var10a_med_grupo": round(float(g_h1["var_pob_10a"].median()), 1),
            "var10a_med_resto": round(float(g_h1_rest["var_pob_10a"].median()), 1),
            "mann_whitney_u": float(u_h1),
            "p_value": float(p_h1),
        },
        "h2": {
            "global": {
                "desierto": boxplot_stats(g_des["tasa_fem_80"]),
                "conectado": boxplot_stats(g_con["tasa_fem_80"]),
                "mann_whitney_u": float(u_h2),
                "p_value": float(p_h2),
            },
            "por_banda_env": h2_por_banda,
            "por_tramo": h2_por_tramo,
        },
        "anclas_leon": anclas,
        "top10_aislamiento": top10,
        "tramos_orden": TRAMO_ORDEN,
        "ccaa_list": ccaa_list,
        "provincias_list": prov_list,
    }

    out_path = WEB_DATA_DIR / "metadata_stats.json"
    out_path.write_text(dump_strict_json(meta, indent=2), encoding="utf-8")
    print(f"[OK] metadata_stats.json | {file_size_report(out_path)}")
    return out_path


# ---------------------------------------------------------------------------
# 5. Exportar GeoJSON intermedios y compilar TopoJSON con mapshaper
# ---------------------------------------------------------------------------

def build_topojson(df: pd.DataFrame, simplify_pct: str = "8%") -> Path:
    gpkg = RAW_DIR / "lineas_limite.gpkg"
    valid_codes = set(df["cod_ine"])
    code_to_meta = df.set_index("cod_ine")[["cpro", "codauto"]].to_dict(orient="index")

    pen = gpd.read_file(gpkg, layer="recintos_municipales_inspire_peninbal_etrs89")
    can = gpd.read_file(gpkg, layer="recintos_municipales_inspire_canarias_wgs84")

    if pen.crs is None or pen.crs.to_epsg() != 4326:
        pen = pen.to_crs(epsg=4326)
    if can.crs is None or can.crs.to_epsg() != 4326:
        can = can.to_crs(epsg=4326)

    pen["natcode"] = pen["NATCODE"].astype(str).str.strip()
    pen["cod_ine"] = pen["natcode"].str[-5:]
    can["natcode"] = can["NATCODE"].astype(str).str.strip()
    can["cod_ine"] = can["natcode"].str[-5:]

    # Separar 8.132 municipios oficiales vs 88 recintos extra (facerías/condominios)
    pen_muns = pen[pen["cod_ine"].isin(valid_codes)][["cod_ine", "geometry"]].copy()
    pen_cond = pen[~pen["cod_ine"].isin(valid_codes)][["natcode", "geometry"]].copy()
    can_muns = can[can["cod_ine"].isin(valid_codes)][["cod_ine", "geometry"]].copy()

    muns_gdf = pd.concat([pen_muns, can_muns], ignore_index=True)
    muns_gdf = gpd.GeoDataFrame(muns_gdf, geometry="geometry", crs="EPSG:4326")
    muns_gdf = muns_gdf.dissolve(by="cod_ine", as_index=False)
    muns_gdf["cpro"] = muns_gdf["cod_ine"].map(lambda c: code_to_meta[c]["cpro"])
    muns_gdf["codauto"] = muns_gdf["cod_ine"].map(lambda c: code_to_meta[c]["codauto"])

    cond_gdf = gpd.GeoDataFrame(pen_cond.reset_index(drop=True), geometry="geometry", crs="EPSG:4326")

    assert len(muns_gdf) == 8132, f"Esperados 8.132 municipios en GeoJSON, obtenidos {len(muns_gdf)}"
    assert len(cond_gdf) == 88, f"Esperados 88 recintos condominios/facerías, obtenidos {len(cond_gdf)}"

    geo_mun_path = INTERIM_DIR / "geo_municipios_8132.geojson"
    geo_cond_path = INTERIM_DIR / "geo_condominios_88.geojson"
    muns_gdf[["cod_ine", "cpro", "codauto", "geometry"]].to_file(geo_mun_path, driver="GeoJSON")
    cond_gdf[["natcode", "geometry"]].to_file(geo_cond_path, driver="GeoJSON")
    print(f"[OK] GeoJSON intermedios escritos: 8.132 municipios + 88 condominios")

    topo_path = WEB_DATA_DIR / "espana_municipios.topojson"

    mapshaper_bin = shutil.which("mapshaper")
    npx_bin = shutil.which("npx")

    mapshaper_args = [
        "-i", str(geo_mun_path), str(geo_cond_path), "combine-files",
        "-rename-layers", "municipios,condominios",
        "-simplify", "weighted", simplify_pct, "keep-shapes",
        "-dissolve", "cpro", "target=municipios", "+", "name=provincias",
        "-dissolve", "codauto", "target=municipios", "+", "name=ccaa",
        "-o", str(topo_path),
        "format=topojson",
        "quantization=1e5",
        "target=municipios,condominios,provincias,ccaa",
    ]

    if mapshaper_bin:
        cmd = [mapshaper_bin] + mapshaper_args
    elif npx_bin:
        cmd = [npx_bin, "--yes", "mapshaper"] + mapshaper_args
    else:
        print("\n[WARN] No se encontró 'mapshaper' ni 'npx' en el PATH.")
        print("       Instala Node.js (LTS) y ejecuta manualmente:")
        print("       npx --yes mapshaper " + " ".join(f'"{a}"' if " " in a else a for a in mapshaper_args))
        return topo_path

    print(f"[RUN] Ejecutando mapshaper ({simplify_pct}, keep-shapes, quantization=1e5)...")
    subprocess.run(cmd, check=True)

    # Auditoría del TopoJSON resultante
    topo = json.loads(topo_path.read_text(encoding="utf-8"))
    objs = topo.get("objects", {})
    counts = {k: len(v.get("geometries", [])) for k, v in objs.items()}
    print(f"[OK] espana_municipios.topojson generado | capas={counts} | {file_size_report(topo_path)}")

    assert counts.get("municipios") == 8132, f"Capa municipios esperada=8132, obtenida={counts.get('municipios')}"
    assert counts.get("condominios") == 88, f"Capa condominios esperada=88, obtenida={counts.get('condominios')}"
    assert counts.get("provincias") == 52, f"Capa provincias esperada=52, obtenida={counts.get('provincias')}"
    assert counts.get("ccaa") == 19, f"Capa ccaa esperada=19, obtenida={counts.get('ccaa')}"
    return topo_path


def main() -> None:
    print("=" * 78)
    print("FASE 1 / 05_export_web_assets.py — Activos web ligeros + TopoJSON (4 capas)")
    print("=" * 78)

    df = pd.read_parquet(PROCESSED_DIR / "municipios_master.parquet")
    hosp = pd.read_parquet(PROCESSED_DIR / "hospitales_320.parquet")
    ccaa_h3 = pd.read_parquet(PROCESSED_DIR / "ccaa_resumen_h3.parquet")

    export_municipios_csv(df)
    export_hospitales_json(hosp)
    export_ccaa_h3_json(df, ccaa_h3)
    export_metadata_stats(df, hosp)
    build_topojson(df, simplify_pct="5%")

    print("\n[DONE] Fase 1 completada. Activos listos en web/public/data/.")


if __name__ == "__main__":
    main()