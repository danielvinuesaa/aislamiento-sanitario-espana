#!/usr/bin/env python3
"""
Fase 1 — Script 04: Enlace espacial, Haversine por masa terrestre/isla,
Índice de Aislamiento Sanitario (P99), agregaciones H3 y dataset maestro tidy.

Entradas:
  - data/interim/ine_municipios.parquet
  - data/interim/sanidad_ap_municipios.parquet
  - data/interim/hospitales_geocodificados.parquet
  - data/raw/MUNICIPIOS.csv

Salidas (data/processed/):
  - municipios_master.parquet / .csv  (8.132 filas, tidy data completo)
  - hospitales_320.parquet / .csv     (320 hospitales + área de influencia asignada)
  - ccaa_resumen_h3.parquet / .csv    (agregados regionales ponderados H3)
"""

from __future__ import annotations

from pathlib import Path
from typing import Dict, Tuple

import numpy as np
import pandas as pd
from scipy import stats

ROOT = Path(__file__).resolve().parents[1]
RAW_DIR = ROOT / "data" / "raw"
INTERIM_DIR = ROOT / "data" / "interim"
PROCESSED_DIR = ROOT / "data" / "processed"
PROCESSED_DIR.mkdir(parents=True, exist_ok=True)

EARTH_RADIUS_KM = 6371.0
TRAMO_ORDEN = ["<=100", "101-1.000", "1.001-10.000", "10.001-50.000", ">50.000"]


# ---------------------------------------------------------------------------
# 1. Carga NGMEP (MUNICIPIOS.csv) y clasificación de las 14 masas territoriales
# ---------------------------------------------------------------------------

def parse_ngmep_float(series: pd.Series) -> pd.Series:
    return pd.to_numeric(
        series.astype(str).str.strip().str.replace(",", ".", regex=False),
        errors="coerce",
    )


def assign_territorio_masa(cod_ine: str, lat: float, lon: float) -> str:
    """
    Asigna cada municipio u hospital a una de las 14 masas terrestres/insulares
    de España (evitando cruces marítimos en Haversine y separando 07024 Formentera):
      - PENINSULA, CEUTA, MELILLA
      - Baleares (4): MALLORCA, MENORCA, IBIZA, FORMENTERA
      - Canarias (7): GRAN_CANARIA, FUERTEVENTURA, LANZAROTE,
                      TENERIFE, LA_PALMA, LA_GOMERA, EL_HIERRO
    """
    cpro = cod_ine[:2]
    if cpro == "51":
        return "CEUTA"
    if cpro == "52":
        return "MELILLA"

    if cpro == "07":  # Illes Balears
        if cod_ine == "07024":
            return "FORMENTERA"
        if lon < 1.80:
            return "IBIZA"
        if lon > 3.70:
            return "MENORCA"
        return "MALLORCA"

    if cpro == "35":  # Las Palmas
        if lon < -14.80:
            return "GRAN_CANARIA"
        if lat < 28.80:
            return "FUERTEVENTURA"
        return "LANZAROTE"

    if cpro == "38":  # Santa Cruz de Tenerife
        if lon > -17.00:
            return "TENERIFE"
        if lat > 28.40:
            return "LA_PALMA"
        if lon > -17.55:
            return "LA_GOMERA"
        return "EL_HIERRO"

    return "PENINSULA"


def load_ngmep(valid_codes: set[str]) -> pd.DataFrame:
    path = RAW_DIR / "MUNICIPIOS.csv"
    df = pd.read_csv(path, sep=";", encoding="cp1252", dtype=str)
    df.columns = [c.strip() for c in df.columns]

    df["cod_ine"] = df["COD_INE"].astype(str).str.strip().str.zfill(11).str[:5]
    df = df[df["cod_ine"].isin(valid_codes)].copy()

    df["lat_mun"] = parse_ngmep_float(df["LATITUD_ETRS89_REGCAN95"])
    df["lon_mun"] = parse_ngmep_float(df["LONGITUD_ETRS89_REGCAN95"])
    # OJO: SUPERFICIE viene en hectáreas -> dividir entre 100 para km²
    df["superficie_km2"] = parse_ngmep_float(df["SUPERFICIE"]) / 100.0

    assert len(df) == 8132, f"NGMEP: esperados 8.132 municipios, leídos {len(df)}"
    assert df["lat_mun"].notna().all() and df["lon_mun"].notna().all(), "Coordenadas nulas en NGMEP"
    assert (df["superficie_km2"] > 0).all(), "Superficie <= 0 o nula detectada en NGMEP"

    df["territorio_masa"] = [
        assign_territorio_masa(c, la, lo)
        for c, la, lo in zip(df["cod_ine"], df["lat_mun"], df["lon_mun"])
    ]

    print(
        f"[OK] NGMEP cargado: 8.132 municipios | superficie total = "
        f"{df['superficie_km2'].sum():,.1f} km² (España ~505.990 km²)"
    )
    return df[["cod_ine", "lat_mun", "lon_mun", "superficie_km2", "territorio_masa"]].copy()


# ---------------------------------------------------------------------------
# 2. Haversine vectorizado restringido a la misma masa continental / isla
# ---------------------------------------------------------------------------

def haversine_matrix_km(
    lat_m: np.ndarray,
    lon_m: np.ndarray,
    lat_h: np.ndarray,
    lon_h: np.ndarray,
) -> np.ndarray:
    """Devuelve matriz (n_mun, n_hosp) de distancias geodésicas en km (r = 6.371 km)."""
    phi1 = np.radians(lat_m)[:, None]
    lam1 = np.radians(lon_m)[:, None]
    phi2 = np.radians(lat_h)[None, :]
    lam2 = np.radians(lon_h)[None, :]

    dphi = phi2 - phi1
    dlam = lam2 - lam1
    a = np.sin(dphi / 2.0) ** 2 + np.cos(phi1) * np.cos(phi2) * np.sin(dlam / 2.0) ** 2
    return 2.0 * EARTH_RADIUS_KM * np.arcsin(np.sqrt(np.clip(a, 0.0, 1.0)))


def assign_nearest_hospital(muns: pd.DataFrame, hosp: pd.DataFrame) -> pd.DataFrame:
    """Calcula el hospital general más cercano dentro de la misma masa territorial."""
    masas_mun = set(muns["territorio_masa"].unique())
    masas_hosp = set(hosp["territorio_masa"].unique())
    assert masas_mun == masas_hosp, (
        f"Desajuste de masas territoriales: solo_mun={masas_mun - masas_hosp}, solo_hosp={masas_hosp - masas_mun}"
    )
    assert len(masas_mun) == 14, f"Se esperaban 14 masas territoriales, obtenidas {len(masas_mun)}: {sorted(masas_mun)}"

    # Auditoría por masa territorial
    print("\n--- Cobertura por masa continental / isla (14 territorios) ---")
    audit_rows = []
    results = []

    # Ordenar hospitales por camas desc para desempate determinista si hubiera distancia idéntica
    hosp_sorted = hosp.sort_values(["territorio_masa", "camas", "cod_cnh"], ascending=[True, False, True]).reset_index(drop=True)

    for masa in sorted(masas_mun):
        m_sub = muns[muns["territorio_masa"] == masa].copy()
        h_sub = hosp_sorted[hosp_sorted["territorio_masa"] == masa].reset_index(drop=True)

        dist_mat = haversine_matrix_km(
            m_sub["lat_mun"].to_numpy(dtype=float),
            m_sub["lon_mun"].to_numpy(dtype=float),
            h_sub["lat_hosp"].to_numpy(dtype=float),
            h_sub["lon_hosp"].to_numpy(dtype=float),
        )
        idx_min = np.argmin(dist_mat, axis=1)
        dist_min = dist_mat[np.arange(len(m_sub)), idx_min]

        nearest = h_sub.iloc[idx_min]
        m_res = pd.DataFrame(
            {
                "cod_ine": m_sub["cod_ine"].values,
                "dist_hosp_km": np.round(dist_min, 3),
                "cod_cnh_ref": nearest["cod_cnh"].values,
                "nombre_hosp_ref": nearest["nombre_hosp"].values,
                "dep_hosp_cercano": nearest["dep_hosp_cercano"].values,
                "camas_hosp_ref": nearest["camas"].values,
                "cod_ine_hosp_ref": nearest["cod_ine"].values,
                "codauto_hosp_ref": nearest["codauto"].values,
            }
        )
        results.append(m_res)
        audit_rows.append(
            {
                "territorio_masa": masa,
                "municipios": len(m_sub),
                "hospitales": len(h_sub),
                "dist_med_km": round(float(np.median(dist_min)), 2),
                "dist_max_km": round(float(np.max(dist_min)), 2),
            }
        )

    print(pd.DataFrame(audit_rows).to_string(index=False))
    return pd.concat(results, ignore_index=True)


# ---------------------------------------------------------------------------
# 3. Índice de Aislamiento Sanitario (PR1: Min-Max acotado al P99)
# ---------------------------------------------------------------------------

def compute_isolation_index(df: pd.DataFrame) -> Tuple[pd.DataFrame, Dict[str, float]]:
    d = df["dist_hosp_km"].to_numpy(dtype=float)
    env = df["tasa_envejecim"].to_numpy(dtype=float)
    pen = (~df["tiene_cap"].to_numpy(dtype=bool)).astype(float)

    d_min, d_p99 = float(np.min(d)), float(np.percentile(d, 99))
    env_min, env_p99 = float(np.min(env)), float(np.percentile(env, 99))

    d_norm = np.minimum(1.0, (d - d_min) / (d_p99 - d_min))
    env_norm = np.minimum(1.0, (env - env_min) / (env_p99 - env_min))

    ind = 100.0 * (0.50 * d_norm + 0.30 * env_norm + 0.20 * pen)

    df = df.copy()
    df["d_norm"] = np.round(d_norm, 6)
    df["env_norm"] = np.round(env_norm, 6)
    df["ind_aislamiento"] = np.round(ind, 2)

    params = {
        "d_min": d_min,
        "d_p99": d_p99,
        "d_max": float(np.max(d)),
        "n_d_capped": int((d >= d_p99).sum()),
        "env_min": env_min,
        "env_p99": env_p99,
        "env_max": float(np.max(env)),
        "n_env_capped": int((env >= env_p99).sum()),
    }
    return df, params


# ---------------------------------------------------------------------------
# 4. Agregación regional ponderada H3 (respetando no aditividad de camas)
# ---------------------------------------------------------------------------

def weighted_mean(values: pd.Series, weights: pd.Series) -> float:
    mask = values.notna() & weights.notna() & (weights > 0)
    if not mask.any():
        return float("nan")
    return float(np.average(values[mask], weights=weights[mask]))


def build_ccaa_summary_h3(df: pd.DataFrame, hosp: pd.DataFrame) -> pd.DataFrame:
    # Estadísticos sobre el catálogo deduplicado de 320 hospitales por CCAA
    hosp_ccaa = (
        hosp.groupby(["codauto", "ccaa"], as_index=False)
        .agg(
            n_hospitales=("cod_cnh", "count"),
            n_hosp_publica=("dep_hosp_cercano", lambda s: int((s == "Pública directa").sum())),
            n_hosp_concierto=("dep_hosp_cercano", lambda s: int((s != "Pública directa").sum())),
            camas_totales_ccaa=("camas", "sum"),
            camas_hosp_mediana_cat=("camas", "median"),
            camas_hosp_media_cat=("camas", "mean"),
        )
    )

    rows = []
    for (codauto, ccaa), g in df.groupby(["codauto", "ccaa"]):
        pob = g["pob_total"].sum()
        pob65 = g["pob_65_mas"].sum()
        sup = g["superficie_km2"].sum()
        cons = g["num_consultorios"].sum()
        centros_ap = (g["num_consultorios"] + g["num_centros_salud"]).sum()
        des = g["es_desierto_hosp"]

        rows.append(
            {
                "codauto": codauto,
                "ccaa": ccaa,
                "n_municipios": int(len(g)),
                "pob_total": int(pob),
                "pob_65_mas": int(pob65),
                "superficie_km2": round(float(sup), 2),
                "densidad_pob_ccaa": round(float(pob / sup), 2),
                "tasa_envejecim_ccaa": round(float(pob65 / pob * 100.0), 2),
                "renta_pond_pob": round(weighted_mean(g["renta_media_per"], g["pob_total"]), 1),
                "dist_pond_65_km": round(weighted_mean(g["dist_hosp_km"], g["pob_65_mas"]), 2),
                "dist_pond_pob_km": round(weighted_mean(g["dist_hosp_km"], g["pob_total"]), 2),
                "dist_mediana_mun_km": round(float(g["dist_hosp_km"].median()), 2),
                "ind_aislam_pond_65": round(weighted_mean(g["ind_aislamiento"], g["pob_65_mas"]), 2),
                "camas_hosp_ref_mediana_mun": round(float(g["camas_hosp_ref"].median()), 1),
                "num_consultorios_total": int(cons),
                "num_centros_salud_total": int(g["num_centros_salud"].sum()),
                "num_centros_ap_total": int(centros_ap),
                "consultorios_x1000_hab": round(float(cons / pob * 1000.0), 3),
                "centros_ap_x1000_hab": round(float(centros_ap / pob * 1000.0), 3),
                "n_mun_desierto": int(des.sum()),
                "pct_mun_desierto": round(float(des.mean() * 100.0), 2),
                "pct_pob_desierto": round(float(g.loc[des, "pob_total"].sum() / pob * 100.0), 2),
                "pct_pob65_desierto": round(float(g.loc[des, "pob_65_mas"].sum() / pob65 * 100.0), 2),
                "pct_mun_frontera_ccaa": round(float(g["efecto_frontera_ccaa"].mean() * 100.0), 2),
            }
        )

    out = pd.DataFrame(rows).merge(hosp_ccaa, on=["codauto", "ccaa"], how="left")
    out["camas_x1000_hab"] = np.round(out["camas_totales_ccaa"] / out["pob_total"] * 1000.0, 2)
    out["camas_hosp_media_cat"] = np.round(out["camas_hosp_media_cat"], 1)
    return out.sort_values("dist_pond_65_km", ascending=False).reset_index(drop=True)


# ---------------------------------------------------------------------------
# 5. Main y auditoría completa (outliers + H1/H2/H3 + anclas León)
# ---------------------------------------------------------------------------

def main() -> None:
    print("=" * 78)
    print("FASE 1 / 04_spatial_metrics.py — Haversine, ind_aislamiento y tabla maestra")
    print("=" * 78)

    ine = pd.read_parquet(INTERIM_DIR / "ine_municipios.parquet")
    ap = pd.read_parquet(INTERIM_DIR / "sanidad_ap_municipios.parquet")
    hosp = pd.read_parquet(INTERIM_DIR / "hospitales_geocodificados.parquet")

    assert len(ine) == 8132 and len(ap) == 8132 and len(hosp) == 320
    valid_codes = set(ine["cod_ine"])

    ngmep = load_ngmep(valid_codes)

    # Enriquecer hospitales con codauto, ccaa, provincia y territorio_masa
    mun_geo_meta = ine[["cod_ine", "codauto", "ccaa", "cpro", "provincia"]].copy()
    hosp = hosp.merge(mun_geo_meta, on="cod_ine", how="left", validate="m:1")
    hosp["territorio_masa"] = [
        assign_territorio_masa(c, la, lo)
        for c, la, lo in zip(hosp["cod_ine"], hosp["lat_hosp"], hosp["lon_hosp"])
    ]

    # Integración municipal base
    df = ine.merge(ap, on="cod_ine", how="left", validate="1:1")
    df = df.merge(ngmep, on="cod_ine", how="left", validate="1:1")

    # Densidad y tasas de Atención Primaria (consultorios vs. red AP total)
    df["densidad_pob"] = np.round(df["pob_total"] / df["superficie_km2"], 3)
    df["consultorios_x1000"] = np.round((df["num_consultorios"] / df["pob_total"]) * 1000.0, 3)
    df["centros_ap_x1000"] = np.round(
        ((df["num_consultorios"] + df["num_centros_salud"]) / df["pob_total"]) * 1000.0, 3
    )

    # Haversine restringido por masa/isla
    nearest_df = assign_nearest_hospital(df, hosp)
    df = df.merge(nearest_df, on="cod_ine", how="left", validate="1:1")

    # Efecto frontera autonómico (documentado en PR1)
    df["efecto_frontera_ccaa"] = df["codauto"] != df["codauto_hosp_ref"]

    # Índice de Aislamiento Sanitario (0-100, P99)
    df, cal = compute_isolation_index(df)
    print("\n--- Calibración ind_aislamiento (Min-Max acotado a P99) ---")
    print(
        f"  dist_hosp_km   : min={cal['d_min']:.3f} | P99={cal['d_p99']:.3f} | max={cal['d_max']:.3f} km (acotados={cal['n_d_capped']})"
    )
    print(
        f"  tasa_envejecim : min={cal['env_min']:.2f} | P99={cal['env_p99']:.2f} | max={cal['env_max']:.2f} % (acotados={cal['n_env_capped']})"
    )

    # Banderas analíticas H1 y H2
    q1_renta = float(df["renta_media_per"].quantile(0.25))
    df["es_renta_q1"] = df["renta_media_per"] <= q1_renta
    df["es_doble_penalizacion_h1"] = (df["tasa_envejecim"] > 35.0) & df["es_renta_q1"]
    df["es_desierto_hosp"] = (df["dist_hosp_km"] > 30.0) & (~df["tiene_cap"])

    # Enriquecer catálogo de 320 hospitales con su área de influencia teórica (Haversine)
    catchment = (
        df.groupby("cod_cnh_ref", as_index=False)
        .agg(
            n_mun_asignados=("cod_ine", "count"),
            pob_asignada=("pob_total", "sum"),
            pob65_asignada=("pob_65_mas", "sum"),
            dist_max_asignada_km=("dist_hosp_km", "max"),
        )
        .rename(columns={"cod_cnh_ref": "cod_cnh"})
    )
    hosp_out = hosp.merge(catchment, on="cod_cnh", how="left")
    for col in ["n_mun_asignados", "pob_asignada", "pob65_asignada"]:
        hosp_out[col] = hosp_out[col].fillna(0).astype(int)
    hosp_out["dist_max_asignada_km"] = hosp_out["dist_max_asignada_km"].fillna(0.0).round(2)

    # Inspección de distribuciones y valores extremos (guía docente UOC)
    print("\n--- Inspección de distribuciones y extremos (percentiles) ---")
    num_check = [
        "pob_total", "superficie_km2", "densidad_pob", "tasa_envejecim",
        "tasa_fem_80", "var_pob_10a", "renta_media_per", "pct_ing_pension",
        "dist_hosp_km", "ind_aislamiento", "camas_hosp_ref", "consultorios_x1000",
    ]
    pcts = df[num_check].quantile([0.0, 0.01, 0.25, 0.50, 0.75, 0.95, 0.99, 1.0]).T
    pcts.columns = ["min", "P01", "P25", "P50", "P75", "P95", "P99", "max"]
    print(pcts.round(2).to_string())

    # Contraste estadístico preliminar H1
    print("\n--- Contraste preliminar H1 (tasa_envejecim > 35% & renta <= Q1) ---")
    g_h1 = df[df["es_doble_penalizacion_h1"]]
    g_rest = df[~df["es_doble_penalizacion_h1"]]
    u_h1, p_h1 = stats.mannwhitneyu(g_h1["dist_hosp_km"], g_rest["dist_hosp_km"], alternative="greater")
    print(f"  Q1 nacional renta_media_per = {q1_renta:,.1f} €")
    print(
        f"  Grupo H1 (n={len(g_h1)}, pob={int(g_h1['pob_total'].sum()):,}): "
        f"dist_med={g_h1['dist_hosp_km'].median():.2f} km | ind_med={g_h1['ind_aislamiento'].median():.2f} | "
        f"pension_med={g_h1['pct_ing_pension'].median():.1f}% | var10a_med={g_h1['var_pob_10a'].median():.1f}%"
    )
    print(
        f"  Resto    (n={len(g_rest)}, pob={int(g_rest['pob_total'].sum()):,}): "
        f"dist_med={g_rest['dist_hosp_km'].median():.2f} km | ind_med={g_rest['ind_aislamiento'].median():.2f} | "
        f"pension_med={g_rest['pct_ing_pension'].median():.1f}% | var10a_med={g_rest['var_pob_10a'].median():.1f}%"
    )
    print(f"  Mann-Whitney U (dist H1 > Resto): U={u_h1:,.0f}, p={p_h1:.3e}")

    # Contraste estadístico preliminar H2
    print("\n--- Contraste preliminar H2 (Desierto: dist > 30 km & sin CAP) ---")
    g_des = df[df["es_desierto_hosp"]]
    g_con = df[~df["es_desierto_hosp"]]
    u_h2, p_h2 = stats.mannwhitneyu(g_des["tasa_fem_80"], g_con["tasa_fem_80"], alternative="greater")
    print(
        f"  Desierto  (n={len(g_des)}, pob={int(g_des['pob_total'].sum()):,}): "
        f"tasa_fem_80 med={g_des['tasa_fem_80'].median():.2f}% (media={g_des['tasa_fem_80'].mean():.2f}%) | "
        f"tasa_env med={g_des['tasa_envejecim'].median():.2f}%"
    )
    print(
        f"  Conectado (n={len(g_con)}, pob={int(g_con['pob_total'].sum()):,}): "
        f"tasa_fem_80 med={g_con['tasa_fem_80'].median():.2f}% (media={g_con['tasa_fem_80'].mean():.2f}%) | "
        f"tasa_env med={g_con['tasa_envejecim'].median():.2f}%"
    )
    print(f"  Mann-Whitney U (tasa_fem_80 Desierto > Conectado): U={u_h2:,.0f}, p={p_h2:.3e}")

    # Control por banda de envejecimiento (H2)
    df["_banda_env"] = pd.cut(df["tasa_envejecim"], bins=[-1, 20, 30, 40, 100], labels=["<=20%", "20-30%", "30-40%", ">40%"])
    h2_ctrl = df.groupby(["_banda_env", "es_desierto_hosp"], observed=False).agg(
        n=("cod_ine", "count"),
        fem80_med=("tasa_fem_80", "median"),
        fem80_mean=("tasa_fem_80", "mean"),
    )
    print("\n  Control por banda de envejecimiento (tasa_fem_80):")
    print(h2_ctrl.round(2).to_string())
    df = df.drop(columns=["_banda_env"])

    # Resumen H3 por CCAA
    ccaa_h3 = build_ccaa_summary_h3(df, hosp_out)
    print("\n--- Resumen H3 por CCAA (ordenado por dist_pond_65_km desc) ---")
    cols_h3_show = [
        "ccaa", "n_municipios", "densidad_pob_ccaa", "tasa_envejecim_ccaa",
        "n_hospitales", "camas_hosp_mediana_cat", "dist_pond_65_km",
        "consultorios_x1000_hab", "pct_pob65_desierto",
    ]
    print(ccaa_h3[cols_h3_show].to_string(index=False))

    # Validación casos ancla León + Top 10 ind_aislamiento + efecto frontera
    print("\n--- Casos ancla León (24089 León / 24222 Villaquilambre / 24225 Villasabariego) ---")
    anclas = df[df["cod_ine"].isin(["24089", "24222", "24225"])][
        [
            "cod_ine", "nombre_mun", "pob_total", "densidad_pob", "tasa_envejecim",
            "tasa_fem_80", "dist_hosp_km", "tiene_cap", "ind_aislamiento",
            "nombre_hosp_ref", "camas_hosp_ref",
        ]
    ]
    print(anclas.to_string(index=False))

    print("\n--- Top 10 municipios por ind_aislamiento ---")
    top10 = df.sort_values(["ind_aislamiento", "dist_hosp_km"], ascending=False).head(10)[
        ["cod_ine", "nombre_mun", "provincia", "pob_total", "tasa_envejecim", "dist_hosp_km", "tiene_cap", "ind_aislamiento", "nombre_hosp_ref"]
    ]
    print(top10.to_string(index=False))

    print(
        f"\n[INFO] Efecto frontera autonómico: {int(df['efecto_frontera_ccaa'].sum())} municipios "
        f"({df['efecto_frontera_ccaa'].mean() * 100:.2f} %) tienen su hospital físico más cercano en otra CCAA."
    )

    # Aserciones finales sobre tabla maestra tidy
    assert len(df) == 8132
    assert df["cod_ine"].nunique() == 8132
    assert df["ind_aislamiento"].between(0.0, 100.0).all()
    assert df["dist_hosp_km"].notna().all() and (df["dist_hosp_km"] >= 0).all()

    # Guardar artefactos procesados
    df = df.sort_values("cod_ine").reset_index(drop=True)
    df.to_parquet(PROCESSED_DIR / "municipios_master.parquet", index=False)
    df.to_csv(PROCESSED_DIR / "municipios_master.csv", index=False, encoding="utf-8")

    hosp_out = hosp_out.sort_values(["codauto", "cod_ine", "cod_cnh"]).reset_index(drop=True)
    hosp_out.to_parquet(PROCESSED_DIR / "hospitales_320.parquet", index=False)
    hosp_out.to_csv(PROCESSED_DIR / "hospitales_320.csv", index=False, encoding="utf-8")

    ccaa_h3.to_parquet(PROCESSED_DIR / "ccaa_resumen_h3.parquet", index=False)
    ccaa_h3.to_csv(PROCESSED_DIR / "ccaa_resumen_h3.csv", index=False, encoding="utf-8")

    print(f"\n[SAVED] {PROCESSED_DIR / 'municipios_master.parquet'} ({len(df)} filas x {len(df.columns)} cols)")
    print(f"[SAVED] {PROCESSED_DIR / 'hospitales_320.parquet'} ({len(hosp_out)} filas x {len(hosp_out.columns)} cols)")
    print(f"[SAVED] {PROCESSED_DIR / 'ccaa_resumen_h3.parquet'} ({len(ccaa_h3)} filas x {len(ccaa_h3.columns)} cols)")


if __name__ == "__main__":
    main()