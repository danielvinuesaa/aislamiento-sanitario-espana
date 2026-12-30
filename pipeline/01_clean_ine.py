#!/usr/bin/env python3
"""
Fase 1 — Script 01: Limpieza, integración e imputación de fuentes INE.
Entradas (data/raw/):
  - diccionario25.xlsx
  - ine_cod_ccaa_provincia.html
  - 29005.csv
  - 68535.csv
  - 30824_renta_persona.csv
  - 30824_renta_hogar.csv
  - 30825_pensiones.csv
  - 30825_otras_prestaciones.csv
Salidas (data/interim/):
  - ine_municipios.parquet
  - ine_municipios.csv
"""

from __future__ import annotations

import re
from pathlib import Path
from typing import Dict, List, Tuple

import numpy as np
import pandas as pd

ROOT = Path(__file__).resolve().parents[1]
RAW_DIR = ROOT / "data" / "raw"
INTERIM_DIR = ROOT / "data" / "interim"
INTERIM_DIR.mkdir(parents=True, exist_ok=True)

TRAMO_ORDEN = ["<=100", "101-1.000", "1.001-10.000", "10.001-50.000", ">50.000"]


def extract_cod_ine(series: pd.Series) -> pd.Series:
    """Extrae el código INE de 5 dígitos al inicio de la cadena municipal."""
    return series.astype(str).str.strip().str.extract(r"^(\d{5})\b", expand=False)


def parse_spanish_number(series: pd.Series, has_comma_decimal: bool = False) -> Tuple[pd.Series, pd.Series]:
    """
    Convierte valores numéricos INE distinguiendo:
      - 'valid'    : dato numérico válido
      - 'secreto'  : '.' o vacío (secreto estadístico)
      - 'foral_na' : '..' (no disponible / régimen foral)
    """
    s = series.fillna("").astype(str).str.strip()
    status = pd.Series("valid", index=series.index, dtype="object")
    status[s == ".."] = "foral_na"
    status[(s == ".") | (s == "")] = "secreto"

    clean = s.where(status == "valid", np.nan)
    clean = clean.str.replace(".", "", regex=False)
    if has_comma_decimal:
        clean = clean.str.replace(",", ".", regex=False)
    else:
        clean = clean.str.replace(",", ".", regex=False)

    numeric = pd.to_numeric(clean, errors="coerce")
    unparsed = (status == "valid") & numeric.isna()
    if unparsed.any():
        bad_vals = s[unparsed].unique().tolist()[:10]
        raise ValueError(f"Valores no numéricos inesperados encontrados: {bad_vals}")
    return numeric, status


def load_diccionario_y_ccaa() -> pd.DataFrame:
    """Carga diccionario25.xlsx (8.132 municipios) y cruza CCAA/Provincia."""
    dic_path = RAW_DIR / "diccionario25.xlsx"
    dic = pd.read_excel(dic_path, sheet_name="dic25", skiprows=1, dtype=str)
    dic.columns = [str(c).strip() for c in dic.columns]

    required = {"CODAUTO", "CPRO", "CMUN", "DC", "NOMBRE"}
    missing = required - set(dic.columns)
    if missing:
        raise KeyError(f"Columnas ausentes en diccionario25.xlsx: {missing}")

    for col in ["CODAUTO", "CPRO", "CMUN", "DC", "NOMBRE"]:
        dic[col] = dic[col].astype(str).str.strip()

    dic = dic[dic["CPRO"].str.match(r"^\d{1,2}$") & dic["CMUN"].str.match(r"^\d{1,3}$")].copy()
    dic["codauto"] = dic["CODAUTO"].str.zfill(2)
    dic["cpro"] = dic["CPRO"].str.zfill(2)
    dic["cmun"] = dic["CMUN"].str.zfill(3)
    dic["cod_ine"] = dic["cpro"] + dic["cmun"]
    dic["nombre_mun"] = dic["NOMBRE"]

    assert len(dic) == 8132, f"Se esperaban 8.132 municipios en diccionario25, leídos {len(dic)}"
    assert dic["cod_ine"].nunique() == 8132, "Hay códigos cod_ine duplicados en diccionario25"

    # Tabla HTML de CCAA y provincias (converters en lugar de dtype)
    html_path = RAW_DIR / "ine_cod_ccaa_provincia.html"
    tables = pd.read_html(html_path, converters={0: str, 1: str, 2: str, 3: str})
    if not tables:
        raise ValueError("No se encontró ninguna tabla en ine_cod_ccaa_provincia.html")
    geo = tables[0].copy()
    geo.columns = [str(c).strip() for c in geo.columns]

    col_cpro = next(c for c in geo.columns if c.upper() == "CPRO")
    col_prov = next(c for c in geo.columns if "PROVINCIA" in c.upper())
    col_codauto = next(c for c in geo.columns if c.upper() == "CODAUTO")
    col_ccaa = next(c for c in geo.columns if "COMUNIDAD" in c.upper())

    geo[col_cpro] = geo[col_cpro].fillna("").astype(str).str.strip()
    geo = geo[geo[col_cpro].str.match(r"^\d{2}$")].copy()
    geo["cpro"] = geo[col_cpro].str.zfill(2)
    geo["codauto_html"] = geo[col_codauto].astype(str).str.strip().str.zfill(2)
    geo["provincia"] = geo[col_prov].astype(str).str.strip()
    geo["ccaa"] = geo[col_ccaa].astype(str).str.strip()

    assert len(geo) == 52, f"Se esperaban 52 provincias válidas en HTML, obtenidas {len(geo)}"

    base = dic[["cod_ine", "nombre_mun", "codauto", "cpro"]].merge(
        geo[["cpro", "provincia", "ccaa"]], on="cpro", how="left", validate="m:1"
    )
    assert base["provincia"].isna().sum() == 0, "Municipios sin provincia tras cruce HTML"
    assert base["ccaa"].isna().sum() == 0, "Municipios sin CCAA tras cruce HTML"

    print(f"[OK] Base territorial: {len(base)} municipios | {base['cpro'].nunique()} provincias | {base['ccaa'].nunique()} CCAA")
    return base


def load_padron_29005(valid_codes: set[str]) -> pd.DataFrame:
    """Extrae población 2015 y 2025 de 29005.csv y calcula var_pob_10a."""
    path = RAW_DIR / "29005.csv"
    df = pd.read_csv(path, sep=";", encoding="utf-8-sig", dtype=str)
    df.columns = [c.strip() for c in df.columns]

    df["Sexo"] = df["Sexo"].astype(str).str.strip()
    df["Periodo"] = df["Periodo"].astype(str).str.strip()
    df = df[(df["Sexo"] == "Total") & (df["Periodo"].isin(["2015", "2025"]))].copy()
    df["cod_ine"] = extract_cod_ine(df["Municipios"])
    df = df[df["cod_ine"].isin(valid_codes)].copy()

    df["val"], _ = parse_spanish_number(df["Total"], has_comma_decimal=False)
    piv = df.pivot(index="cod_ine", columns="Periodo", values="val").reset_index()
    piv.columns.name = None
    piv = piv.rename(columns={"2025": "pob_2025_padron", "2015": "pob_2015_padron"})

    assert piv["pob_2025_padron"].notna().sum() == 8132, (
        f"29005.csv: esperados 8.132 válidos en 2025, obtenidos {piv['pob_2025_padron'].notna().sum()}"
    )

    sin_2015 = int(piv["pob_2015_padron"].isna().sum())
    piv["var_pob_10a"] = np.where(
        piv["pob_2015_padron"].notna() & (piv["pob_2015_padron"] > 0),
        ((piv["pob_2025_padron"] - piv["pob_2015_padron"]) / piv["pob_2015_padron"]) * 100.0,
        np.nan,
    )
    print(f"[OK] 29005.csv: 8.132/8.132 en 2025 | {sin_2015} municipios sin dato en 2015 (var_pob_10a=NaN)")
    return piv


def classify_age_labels(labels: List[str]) -> Tuple[str, List[str], List[str], List[str]]:
    """Identifica etiqueta total, tramos excluyentes, tramos >=65 y tramos >=80."""
    total_label = next((x for x in labels if "todas" in x.lower()), None)
    if total_label is None:
        raise ValueError(f"No se encontró etiqueta 'Todas las edades' en: {labels}")

    ranges: List[Tuple[str, int, int]] = []
    open_ended: List[Tuple[str, int]] = []
    singles: List[Tuple[str, int]] = []

    for lbl in labels:
        if lbl == total_label:
            continue
        low_s = lbl.lower()
        m_range = re.search(r"(\d+)\s*a\s*(\d+)", low_s)
        m_open = re.search(r"(\d+)\s*(?:y\s*m[aá]s|a[nñ]os\s*y\s*m[aá]s|\+)", low_s)
        m_single = re.search(r"^(\d+)\s*a[nñ]os?$", low_s)
        if m_range:
            ranges.append((lbl, int(m_range.group(1)), int(m_range.group(2))))
        elif m_open:
            open_ended.append((lbl, int(m_open.group(1))))
        elif m_single:
            singles.append((lbl, int(m_single.group(1))))

    max_range_high = max((hi for _, _, hi in ranges), default=-1)
    max_single = max((a for _, a in singles), default=-1)
    upper_bound = max(max_range_high, max_single)

    valid_open = [(lbl, lo) for lbl, lo in open_ended if lo > upper_bound]
    if not valid_open and open_ended and not ranges and not singles:
        valid_open = open_ended

    all_bands: List[Tuple[str, int]] = (
        [(lbl, lo) for lbl, lo, _ in ranges]
        + [(lbl, a) for lbl, a in singles]
        + valid_open
    )

    all_band_labels = [lbl for lbl, _ in sorted(all_bands, key=lambda x: x[1])]
    labels_65_plus = [lbl for lbl, lo in sorted(all_bands, key=lambda x: x[1]) if lo >= 65]
    labels_80_plus = [lbl for lbl, lo in sorted(all_bands, key=lambda x: x[1]) if lo >= 80]

    return total_label, all_band_labels, labels_65_plus, labels_80_plus


def load_censo_68535(valid_codes: set[str], chunksize: int = 250_000) -> pd.DataFrame:
    """Lee 68535.csv por bloques y extrae pob_total, pob_65_mas y pob_80_mas_muj."""
    path = RAW_DIR / "68535.csv"
    filtered_chunks: List[pd.DataFrame] = []

    reader = pd.read_csv(
        path,
        sep=";",
        encoding="utf-8-sig",
        dtype=str,
        chunksize=chunksize,
        low_memory=False,
    )

    total_rows_read = 0
    for chunk in reader:
        total_rows_read += len(chunk)
        chunk.columns = [c.strip() for c in chunk.columns]

        mask = (
            chunk["Municipios"].notna()
            & (chunk["Municipios"].str.strip() != "")
            & (chunk["Periodo"].str.strip() == "2025")
            & (chunk["Nacionalidad"].str.strip() == "Total")
            & (chunk["Sexo"].str.strip().isin(["Total", "Mujeres"]))
        )
        sub = chunk.loc[mask, ["Municipios", "Sexo", "Edad", "Total"]].copy()
        if not sub.empty:
            sub["cod_ine"] = extract_cod_ine(sub["Municipios"])
            sub = sub[sub["cod_ine"].isin(valid_codes)]
            if not sub.empty:
                sub["Sexo"] = sub["Sexo"].str.strip()
                sub["Edad"] = sub["Edad"].str.strip()
                filtered_chunks.append(sub[["cod_ine", "Sexo", "Edad", "Total"]])

    if not filtered_chunks:
        raise RuntimeError("No se extrajeron filas válidas de 68535.csv. Revisa nombres de columnas/filtros.")

    df = pd.concat(filtered_chunks, ignore_index=True)
    df["val"], _ = parse_spanish_number(df["Total"], has_comma_decimal=False)

    unique_ages = sorted(df["Edad"].dropna().unique().tolist())
    total_lbl, all_band_lbls, lbls_65, lbls_80 = classify_age_labels(unique_ages)
    print(f"[INFO] 68535.csv: {total_rows_read:,} filas leídas -> {len(df):,} filtradas")
    print(f"       Etiqueta total: {total_lbl!r}")
    print(f"       Tramos 65+ ({len(lbls_65)}): {lbls_65}")
    print(f"       Tramos 80+ ({len(lbls_80)}): {lbls_80}")

    pob_total = (
        df[(df["Sexo"] == "Total") & (df["Edad"] == total_lbl)]
        .groupby("cod_ine", as_index=False)["val"]
        .sum()
        .rename(columns={"val": "pob_total"})
    )
    pob_65_mas = (
        df[(df["Sexo"] == "Total") & (df["Edad"].isin(lbls_65))]
        .groupby("cod_ine", as_index=False)["val"]
        .sum()
        .rename(columns={"val": "pob_65_mas"})
    )
    pob_80_mas_muj = (
        df[(df["Sexo"] == "Mujeres") & (df["Edad"].isin(lbls_80))]
        .groupby("cod_ine", as_index=False)["val"]
        .sum()
        .rename(columns={"val": "pob_80_mas_muj"})
    )
    check_sum = (
        df[(df["Sexo"] == "Total") & (df["Edad"].isin(all_band_lbls))]
        .groupby("cod_ine", as_index=False)["val"]
        .sum()
        .rename(columns={"val": "pob_sum_tramos"})
    )

    out = pob_total.merge(pob_65_mas, on="cod_ine", how="outer")
    out = out.merge(pob_80_mas_muj, on="cod_ine", how="outer")
    out = out.merge(check_sum, on="cod_ine", how="left")

    assert len(out) == 8132, f"68535.csv: esperados 8.132 municipios, obtenidos {len(out)}"
    diff_sum = (out["pob_total"] - out["pob_sum_tramos"]).abs().max()
    if diff_sum > 0:
        print(f"[WARN] Diferencia máxima entre 'Todas las edades' y suma de tramos: {diff_sum}")
    else:
        print("[OK] Reconciliación 68535.csv exacta (suma tramos == Todas las edades en 8.132/8.132).")

    for col in ["pob_total", "pob_65_mas", "pob_80_mas_muj"]:
        out[col] = out[col].round().astype("Int64")

    assert (out["pob_65_mas"] <= out["pob_total"]).all(), "Anomalía: pob_65_mas > pob_total"
    assert (out["pob_80_mas_muj"] <= out["pob_65_mas"]).all(), "Anomalía: pob_80_mas_muj > pob_65_mas"

    return out[["cod_ine", "pob_total", "pob_65_mas", "pob_80_mas_muj"]]


def assign_tramo_tamano(pob: pd.Series) -> pd.Series:
    """Discretización ordinal definida en la PR1."""
    bins = [-np.inf, 100, 1000, 10000, 50000, np.inf]
    return pd.cut(pob, bins=bins, labels=TRAMO_ORDEN, right=True).astype(str)


def load_adrh_file(
    filename: str,
    value_col_name: str,
    valid_codes: set[str],
    has_comma_decimal: bool,
) -> pd.DataFrame:
    """Carga un fichero ADRH (30824 o 30825) a escala municipal (2024)."""
    path = RAW_DIR / filename
    df = pd.read_csv(path, sep=";", encoding="utf-8-sig", dtype=str)
    df.columns = [c.strip() for c in df.columns]

    for col_geo in ["Distritos", "Secciones"]:
        if col_geo in df.columns:
            df = df[df[col_geo].isna() | (df[col_geo].str.strip() == "")].copy()

    df["Periodo"] = df["Periodo"].astype(str).str.strip()
    df = df[df["Periodo"] == "2024"].copy()
    df["cod_ine"] = extract_cod_ine(df["Municipios"])

    total_muns_raw = df["cod_ine"].nunique()
    extinguidos = sorted(set(df["cod_ine"].dropna()) - valid_codes)
    df = df[df["cod_ine"].isin(valid_codes)].copy()

    if df["cod_ine"].duplicated().any():
        ind_cols = [c for c in df.columns if c not in {"Municipios", "Distritos", "Secciones", "Periodo", "Total", "cod_ine"}]
        raise ValueError(
            f"Duplicados por cod_ine en {filename}. Revisa columna de indicador {ind_cols}: "
            f"{df[ind_cols].drop_duplicates().to_dict(orient='records')[:5]}"
        )

    vals, status = parse_spanish_number(df["Total"], has_comma_decimal=has_comma_decimal)
    out = pd.DataFrame(
        {
            "cod_ine": df["cod_ine"].values,
            value_col_name: vals.values,
            f"{value_col_name}_status": status.values,
        }
    )

    counts = out[f"{value_col_name}_status"].value_counts().to_dict()
    print(
        f"[OK] {filename}: {total_muns_raw} mun. brutos (-{len(extinguidos)} extinguidos) -> "
        f"{len(out)} oficiales | estados={counts}"
    )
    return out


def impute_hierarchical_median(
    df: pd.DataFrame,
    val_col: str,
    status_col: str,
    fallback_to_101_1000: bool = False,
) -> Tuple[pd.Series, pd.Series, Dict[str, int]]:
    """
    Imputa exclusivamente filas con status == 'secreto' ('.'),
    preservando intactos los NaN con status == 'foral_na' ('..').
    """
    result = df[val_col].copy()
    status = df[status_col].fillna("secreto")
    to_impute_mask = (status == "secreto") & result.isna()
    imputed_flag = pd.Series(False, index=df.index)
    trace: Dict[str, int] = {
        "cpro+tramo": 0,
        "cpro+101-1.000": 0,
        "cpro": 0,
        "codauto+tramo": 0,
        "nacional+tramo": 0,
    }

    valid_df = df[df[val_col].notna()]
    med_cpro_tramo = valid_df.groupby(["cpro", "tramo_tamano"])[val_col].median()
    med_cpro = valid_df.groupby("cpro")[val_col].median()
    med_ccaa_tramo = valid_df.groupby(["codauto", "tramo_tamano"])[val_col].median()
    med_nac_tramo = valid_df.groupby("tramo_tamano")[val_col].median()

    for idx in df.index[to_impute_mask]:
        cpro = df.at[idx, "cpro"]
        codauto = df.at[idx, "codauto"]
        tramo = df.at[idx, "tramo_tamano"]

        val = np.nan
        level = None
        if (cpro, tramo) in med_cpro_tramo.index:
            val = med_cpro_tramo.loc[(cpro, tramo)]
            level = "cpro+tramo"
        elif fallback_to_101_1000 and (cpro, "101-1.000") in med_cpro_tramo.index:
            val = med_cpro_tramo.loc[(cpro, "101-1.000")]
            level = "cpro+101-1.000"
        elif cpro in med_cpro.index:
            val = med_cpro.loc[cpro]
            level = "cpro"
        elif (codauto, tramo) in med_ccaa_tramo.index:
            val = med_ccaa_tramo.loc[(codauto, tramo)]
            level = "codauto+tramo"
        elif tramo in med_nac_tramo.index:
            val = med_nac_tramo.loc[tramo]
            level = "nacional+tramo"

        if pd.notna(val) and level is not None:
            result.at[idx] = float(val)
            imputed_flag.at[idx] = True
            trace[level] += 1

    return result, imputed_flag, trace


def main() -> None:
    print("=" * 72)
    print("FASE 1 / 01_clean_ine.py — Demografía (2015-2025) y ADRH (2024)")
    print("=" * 72)

    base = load_diccionario_y_ccaa()
    valid_codes = set(base["cod_ine"])

    padron = load_padron_29005(valid_codes)
    censo = load_censo_68535(valid_codes)

    df = base.merge(censo, on="cod_ine", how="left", validate="1:1")
    df = df.merge(padron, on="cod_ine", how="left", validate="1:1")

    diff_pob = (df["pob_total"] - df["pob_2025_padron"]).abs()
    n_diff = int((diff_pob > 0).sum())
    print(
        f"[CHECK] Diferencia pob_total (68535) vs pob_2025 (29005): "
        f"{n_diff} municipios difieren | max diff = {diff_pob.max():.0f} hab."
    )

    df["anio_ref"] = 2025
    df["tramo_tamano"] = assign_tramo_tamano(df["pob_total"])
    df["tasa_envejecim"] = (df["pob_65_mas"] / df["pob_total"]) * 100.0
    df["tasa_fem_80"] = (df["pob_80_mas_muj"] / df["pob_total"]) * 100.0

    renta_per = load_adrh_file("30824_renta_persona.csv", "renta_media_per", valid_codes, has_comma_decimal=False)
    renta_hog = load_adrh_file("30824_renta_hogar.csv", "renta_media_hogar", valid_codes, has_comma_decimal=False)
    pensiones = load_adrh_file("30825_pensiones.csv", "pct_ing_pension", valid_codes, has_comma_decimal=True)
    otras_pr = load_adrh_file("30825_otras_prestaciones.csv", "pct_otras_prest", valid_codes, has_comma_decimal=True)

    for tbl in [renta_per, renta_hog, pensiones, otras_pr]:
        df = df.merge(tbl, on="cod_ine", how="left", validate="1:1")

    df["renta_media_per"], df["flag_renta_imputada"], tr_rp = impute_hierarchical_median(
        df, "renta_media_per", "renta_media_per_status", fallback_to_101_1000=True
    )
    df["renta_media_hogar"], _, tr_rh = impute_hierarchical_median(
        df, "renta_media_hogar", "renta_media_hogar_status", fallback_to_101_1000=True
    )
    df["pct_ing_pension"], df["flag_pension_imputada"], tr_pen = impute_hierarchical_median(
        df, "pct_ing_pension", "pct_ing_pension_status", fallback_to_101_1000=True
    )
    df["pct_otras_prest"], _, tr_otr = impute_hierarchical_median(
        df, "pct_otras_prest", "pct_otras_prest_status", fallback_to_101_1000=True
    )
    df["flag_pension_foral_na"] = df["pct_ing_pension_status"] == "foral_na"

    print("\n--- Auditoría de imputación ADRH ---")
    print(f"  renta_media_per   -> imputados={int(df['flag_renta_imputada'].sum())} | NaN finales={int(df['renta_media_per'].isna().sum())} | fallback={tr_rp}")
    print(f"  renta_media_hogar -> NaN finales={int(df['renta_media_hogar'].isna().sum())} | fallback={tr_rh}")
    print(f"  pct_ing_pension   -> imputados={int(df['flag_pension_imputada'].sum())} | NaN finales={int(df['pct_ing_pension'].isna().sum())} (foral={int(df['flag_pension_foral_na'].sum())}) | fallback={tr_pen}")
    print(f"  pct_otras_prest   -> NaN finales={int(df['pct_otras_prest'].isna().sum())} | fallback={tr_otr}")

    assert len(df) == 8132
    assert df["renta_media_per"].isna().sum() == 0, "Quedan NaN inesperados en renta_media_per"
    assert (df.loc[df["flag_pension_foral_na"], "pct_ing_pension"].isna()).all(), "Error: se imputó algún municipio foral '..'"
    non_foral_na = int(df.loc[~df["flag_pension_foral_na"], "pct_ing_pension"].isna().sum())
    assert non_foral_na == 0, f"Quedan {non_foral_na} NaN no forales en pct_ing_pension"

    cols_out = [
        "cod_ine",
        "nombre_mun",
        "codauto",
        "ccaa",
        "cpro",
        "provincia",
        "anio_ref",
        "tramo_tamano",
        "pob_total",
        "pob_65_mas",
        "pob_80_mas_muj",
        "pob_2015_padron",
        "pob_2025_padron",
        "var_pob_10a",
        "tasa_envejecim",
        "tasa_fem_80",
        "renta_media_per",
        "renta_media_hogar",
        "pct_ing_pension",
        "pct_otras_prest",
        "flag_renta_imputada",
        "flag_pension_imputada",
        "flag_pension_foral_na",
    ]
    out = df[cols_out].sort_values("cod_ine").reset_index(drop=True)

    print("\n--- Distribución por tramo_tamano ---")
    resumen_tramo = out.groupby("tramo_tamano", observed=False).agg(
        municipios=("cod_ine", "count"),
        pob_total=("pob_total", "sum"),
        tasa_env_med=("tasa_envejecim", "median"),
        renta_med=("renta_media_per", "median"),
    ).reindex(TRAMO_ORDEN)
    print(resumen_tramo.to_string())

    print("\n--- Casos ancla (León: Villaquilambre 24222 / Villasabariego 24225 / León 24089) ---")
    anclas = out[out["cod_ine"].isin(["24089", "24222", "24225"])][
        ["cod_ine", "nombre_mun", "pob_total", "tasa_envejecim", "tasa_fem_80", "renta_media_per", "pct_ing_pension", "var_pob_10a"]
    ]
    print(anclas.to_string(index=False))

    out.to_parquet(INTERIM_DIR / "ine_municipios.parquet", index=False)
    out.to_csv(INTERIM_DIR / "ine_municipios.csv", index=False, encoding="utf-8")
    print(f"\n[SAVED] {INTERIM_DIR / 'ine_municipios.parquet'} ({len(out)} filas x {len(out.columns)} cols)")


if __name__ == "__main__":
    main()