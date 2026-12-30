#!/usr/bin/env python3
"""
Fase 1 — Script 02: Limpieza y normalización territorial de catálogos de Sanidad.
Entradas (data/raw/):
  - diccionario25.xlsx
  - ine_cod_ccaa_provincia.html
  - CNH_2025.xlsx
  - 2026_C_Catal_Centros_AP.xlsx
  - 2026_C_Catal_disp_urg.xlsx
Salidas (data/interim/):
  - hospitales_cnh_320.parquet / .csv
  - sanidad_ap_municipios.parquet / .csv
"""

from __future__ import annotations

import re
import unicodedata
from pathlib import Path
from typing import Dict, Iterable, List, Optional, Tuple

import pandas as pd

ROOT = Path(__file__).resolve().parents[1]
RAW_DIR = ROOT / "data" / "raw"
INTERIM_DIR = ROOT / "data" / "interim"
INTERIM_DIR.mkdir(parents=True, exist_ok=True)

ENYE_TOKEN = "\x00ENYE\x00"


# ---------------------------------------------------------------------------
# Utilidades de normalización de texto (preservando Ñ) y lectura Excel
# ---------------------------------------------------------------------------

def norm_text(val: object) -> str:
    """Mayúsculas sin tildes (preservando Ñ), puntuación colapsada a espacios simples."""
    if val is None or (isinstance(val, float) and pd.isna(val)):
        return ""
    s = str(val).strip().upper()
    # Proteger Ñ antes de descomponer NFD
    s = s.replace("Ñ", ENYE_TOKEN)
    s = unicodedata.normalize("NFD", s)
    s = "".join(ch for ch in s if unicodedata.category(ch) != "Mn")
    s = s.replace(ENYE_TOKEN, "Ñ")
    s = re.sub(r"['`´’]", " ", s)
    s = re.sub(r"[-–—.,;()]", " ", s)
    s = re.sub(r"\s+", " ", s).strip()
    return s


def strip_leading_article(norm_s: str) -> str:
    """Elimina artículos iniciales habituales para la Pasada 2 (bare_lookup)."""
    return re.sub(
        r"^(EL|LA|LOS|LAS|LO|LES|ELS|L|S|A|O|OS|AS|SA|ES|SES)\s+",
        "",
        norm_s,
    ).strip()


def generate_exact_variants(raw_name: str) -> List[str]:
    """
    Pasada 1 (exact_lookup):
      - Nombre completo normalizado
      - Reordenación 'Nombre, Art' -> 'Art Nombre' y 'Nombre (Art)' -> 'Art Nombre'
      - Mitades bilingües separadas por '/'
    NO parte por '-' ni añade formas sin artículo (n_bare).
    """
    if not raw_name or (isinstance(raw_name, float) and pd.isna(raw_name)):
        return []

    raw = str(raw_name).strip()
    candidates = set()
    parts = [raw] + [p.strip() for p in raw.split("/") if p.strip()]

    for p in parts:
        n = norm_text(p)
        if n:
            candidates.add(n)

        if "," in p:
            left, right = [x.strip() for x in p.split(",", 1)]
            n_reord = norm_text(f"{right} {left}")
            if n_reord:
                candidates.add(n_reord)

        m_par = re.match(r"^(.*?)\s*\(([^)]+)\)\s*$", p)
        if m_par:
            base_p, inside = m_par.group(1).strip(), m_par.group(2).strip()
            n_par = norm_text(f"{inside} {base_p}")
            if n_par:
                candidates.add(n_par)

    return [c for c in candidates if c]


def generate_bare_variants(raw_name: str) -> List[str]:
    """
    Pasada 2 (bare_lookup): variantes sin artículo (n_bare y sin artículo inicial),
    aisladas del nivel exacto para evitar colisiones.
    """
    if not raw_name or (isinstance(raw_name, float) and pd.isna(raw_name)):
        return []

    raw = str(raw_name).strip()
    candidates = set()
    parts = [raw] + [p.strip() for p in raw.split("/") if p.strip()]

    for p in parts:
        n = norm_text(p)
        b = strip_leading_article(n)
        if b:
            candidates.add(b)

        if "," in p:
            left, _ = [x.strip() for x in p.split(",", 1)]
            n_bare = strip_leading_article(norm_text(left))
            if n_bare:
                candidates.add(n_bare)

        m_par = re.match(r"^(.*?)\s*\(([^)]+)\)\s*$", p)
        if m_par:
            base_p = m_par.group(1).strip()
            n_bare = strip_leading_article(norm_text(base_p))
            if n_bare:
                candidates.add(n_bare)

    return [c for c in candidates if c]


def read_excel_autoheader(
    path: Path,
    sheet_name: str,
    required_substrings: Iterable[str],
    max_scan_rows: int = 12,
) -> pd.DataFrame:
    """Detecta automáticamente la fila de cabecera en ficheros Excel de Sanidad."""
    preview = pd.read_excel(path, sheet_name=sheet_name, header=None, nrows=max_scan_rows, dtype=str)
    req_norm = [norm_text(r) for r in required_substrings]

    header_row = 0
    for idx in range(len(preview)):
        row_vals = [norm_text(v) for v in preview.iloc[idx].tolist()]
        if all(any(r in cell for cell in row_vals) for r in req_norm):
            header_row = idx
            break

    df = pd.read_excel(path, sheet_name=sheet_name, header=header_row, dtype=str)
    df.columns = [str(c).strip() for c in df.columns]
    return df


def find_col(df: pd.DataFrame, patterns: List[str], required: bool = True) -> Optional[str]:
    """Busca una columna comparando nombres normalizados."""
    norm_map = {norm_text(c): c for c in df.columns}
    for pat in patterns:
        p = norm_text(pat)
        if p in norm_map:
            return norm_map[p]
    for pat in patterns:
        p = norm_text(pat)
        for nc, orig in norm_map.items():
            if p in nc:
                return orig
    if required:
        raise KeyError(f"No se encontró columna para {patterns}. Disponibles: {list(df.columns)}")
    return None


# ---------------------------------------------------------------------------
# Diccionario territorial (diccionario25 + HTML provincias + CNH MUNICIPIOS)
# ---------------------------------------------------------------------------

def build_territorial_lookups() -> Tuple[
    pd.DataFrame,
    Dict[str, str],
    Dict[Tuple[str, str], str],
    Dict[Tuple[str, str], str],
]:
    """
    Construye:
      - base_muns: DataFrame con los 8.132 municipios oficiales
      - prov_to_cpro: dict nombre_provincia_norm -> CPRO (2 dígitos)
      - exact_lookup: (cpro, exact_variant) -> cod_ine  (Pasada 1)
      - bare_lookup:  (cpro, bare_variant)  -> cod_ine  (Pasada 2)
    """
    dic = pd.read_excel(RAW_DIR / "diccionario25.xlsx", sheet_name="dic25", skiprows=1, dtype=str)
    dic.columns = [str(c).strip() for c in dic.columns]
    dic = dic[dic["CPRO"].str.strip().str.match(r"^\d{1,2}$") & dic["CMUN"].str.strip().str.match(r"^\d{1,3}$")].copy()
    dic["cpro"] = dic["CPRO"].str.strip().str.zfill(2)
    dic["cod_ine"] = dic["cpro"] + dic["CMUN"].str.strip().str.zfill(3)
    dic["nombre_mun"] = dic["NOMBRE"].str.strip()
    assert len(dic) == 8132

    tables = pd.read_html(
        RAW_DIR / "ine_cod_ccaa_provincia.html",
        converters={0: str, 1: str, 2: str, 3: str},
    )
    geo = tables[0].copy()
    geo.columns = [str(c).strip() for c in geo.columns]
    col_cpro = find_col(geo, ["CPRO"])
    col_prov = find_col(geo, ["Provincia"])
    geo[col_cpro] = geo[col_cpro].fillna("").astype(str).str.strip()
    geo = geo[geo[col_cpro].str.match(r"^\d{2}$")].copy()

    prov_to_cpro: Dict[str, str] = {}
    for _, row in geo.iterrows():
        cpro = row[col_cpro].zfill(2)
        for v in generate_exact_variants(row[col_prov]):
            prov_to_cpro[v] = cpro
        for v in generate_bare_variants(row[col_prov]):
            prov_to_cpro[v] = cpro

    extra_prov_aliases = {
        "ALAVA": "01", "ARABA": "01", "ARABA ALAVA": "01", "ARABA/ALAVA": "01",
        "ALICANTE": "03", "ALACANT": "03",
        "BALEARES": "07", "ILLES BALEARS": "07", "ISLAS BALEARES": "07", "BALEARS ILLES": "07",
        "CASTELLON": "12", "CASTELLO": "12",
        "CORUNA": "15", "CORUÑA": "15", "A CORUÑA": "15", "LA CORUÑA": "15",
        "GERONA": "17", "GIRONA": "17",
        "GUIPUZCOA": "20", "GIPUZKOA": "20",
        "LERIDA": "25", "LLEIDA": "25",
        "RIOJA": "26", "LA RIOJA": "26",
        "ORENSE": "32", "OURENSE": "32",
        "ASTURIAS": "33", "PRINCIPADO DE ASTURIAS": "33",
        "PALMAS": "35", "LAS PALMAS": "35",
        "SANTA CRUZ DE TENERIFE": "38", "S C TENERIFE": "38", "TENERIFE": "38",
        "CANTABRIA": "39",
        "VALENCIA": "46",
        "VIZCAYA": "48", "BIZKAIA": "48",
        "NAVARRA": "31", "COMUNIDAD FORAL DE NAVARRA": "31",
        "MURCIA": "30", "REGION DE MURCIA": "30",
        "MADRID": "28", "COMUNIDAD DE MADRID": "28",
        "CEUTA": "51", "CIUDAD AUTONOMA DE CEUTA": "51",
        "MELILLA": "52", "CIUDAD AUTONOMA DE MELILLA": "52",
    }
    for k, v in extra_prov_aliases.items():
        prov_to_cpro[norm_text(k)] = v

    exact_candidates: Dict[Tuple[str, str], set[str]] = {}
    bare_candidates: Dict[Tuple[str, str], set[str]] = {}

    def register(cpro: str, raw_name: str, cod_ine: str) -> None:
        for var in generate_exact_variants(raw_name):
            exact_candidates.setdefault((cpro, var), set()).add(cod_ine)
        for bare in generate_bare_variants(raw_name):
            bare_candidates.setdefault((cpro, bare), set()).add(cod_ine)

    # 1) diccionario25.xlsx
    for _, row in dic.iterrows():
        register(row["cpro"], row["nombre_mun"], row["cod_ine"])

    # 2) Alias de la hoja MUNICIPIOS de CNH_2025.xlsx
    valid_codes = set(dic["cod_ine"])
    cnh_muns = read_excel_autoheader(RAW_DIR / "CNH_2025.xlsx", "MUNICIPIOS", ["MUNICIPIO"])
    cod_col = find_col(cnh_muns, ["Cod. Municipio", "CODMU", "Codigo Municipio", "CODIGO", "COD_MUN"], required=False)
    if cod_col is None:
        cod_col = cnh_muns.columns[0]
    name_cols = [
        c for c in cnh_muns.columns
        if c != cod_col and any(k in norm_text(c) for k in ["MUNICIPIO", "NOMBRE", "DENOMINACION", "DESCRIPCION"])
    ]
    if not name_cols:
        name_cols = [c for c in cnh_muns.columns if c != cod_col]

    for _, row in cnh_muns.iterrows():
        raw_c = re.sub(r"\D", "", str(row[cod_col] or ""))
        if not raw_c:
            continue
        cod_ine = raw_c.zfill(6)[:5] if len(raw_c) >= 6 else raw_c.zfill(5)
        if cod_ine not in valid_codes:
            continue
        cpro = cod_ine[:2]
        for nc in name_cols:
            val = row[nc]
            if pd.notna(val) and str(val).strip():
                register(cpro, str(val), cod_ine)

    exact_lookup = {k: next(iter(v)) for k, v in exact_candidates.items() if len(v) == 1}
    bare_lookup = {k: next(iter(v)) for k, v in bare_candidates.items() if len(v) == 1}

    return dic[["cod_ine", "cpro", "nombre_mun"]].copy(), prov_to_cpro, exact_lookup, bare_lookup


def resolve_municipio(
    prov_raw: str,
    mun_raw: str,
    prov_to_cpro: Dict[str, str],
    exact_lookup: Dict[Tuple[str, str], str],
    bare_lookup: Dict[Tuple[str, str], str],
) -> Optional[str]:
    """Resuelve (provincia, municipio) en dos pasadas limpias: exact -> bare."""
    p_norm = norm_text(prov_raw)
    cpro = prov_to_cpro.get(p_norm) or prov_to_cpro.get(strip_leading_article(p_norm))
    if not cpro:
        for pv in generate_exact_variants(prov_raw):
            cpro = prov_to_cpro.get(pv)
            if cpro:
                break
    if not cpro:
        return None

    # Pasada 1: nivel exacto
    for v in generate_exact_variants(mun_raw):
        if (cpro, v) in exact_lookup:
            return exact_lookup[(cpro, v)]

    # Pasada 2: nivel sin artículo (bare)
    for b in generate_bare_variants(mun_raw):
        if (cpro, b) in bare_lookup:
            return bare_lookup[(cpro, b)]

    return None


# ---------------------------------------------------------------------------
# 1) Catálogo Nacional de Hospitales (CNH_2025.xlsx)
# ---------------------------------------------------------------------------

# Lista blanca explícita de dependencias públicas civiles del SNS/AAPP
# (excluye Ministerio de Defensa / Interior; Zaragoza entra por Concierto sustitutorio)
PUBLICA_CIVIL_WHITELIST = {
    norm_text("Servicios e Institutos de Salud de las Comunidades Autónomas"),
    norm_text("Otros Centros o Establecimientos Públicos de Dependencia Autonómica"),
    norm_text("Otros Centros o Establecimientos Públicos de Dependencia Estatal"),
    norm_text("Instituto de Gestión Sanitaria-Ingesa"),
    norm_text("Instituto Nacional de Gestión Sanitaria"),
    norm_text("INGESA"),
    norm_text("Diputación o Cabildo"),
    norm_text("Municipio"),
    norm_text("Otras Entidades u Organismos Públicos"),
    norm_text("Otras Entidades u o rganismos Públicos"),  # literal exacto con typo en CNH_2025.xlsx
}


def process_cnh(valid_codes: set[str]) -> pd.DataFrame:
    cnh_path = RAW_DIR / "CNH_2025.xlsx"

    dir_df = read_excel_autoheader(cnh_path, "DIRECTORIO DE HOSPITALES", ["CODCNH", "Municipio"])
    est_df = read_excel_autoheader(cnh_path, "ESTRUCTURA FUNCIONAL", ["CODCNH", "Concierto"])

    col_id_d = find_col(dir_df, ["CODCNH"])
    col_id_e = find_col(est_df, ["CODCNH"])
    col_nom = find_col(dir_df, ["Nombre Centro", "NOMBRE"])
    col_cmun = find_col(dir_df, ["Cód. Municipio", "Cod. Municipio", "CODMU"])
    col_mun = find_col(dir_df, ["Municipio"])
    col_prov = find_col(dir_df, ["Provincia"])
    col_dir = find_col(dir_df, ["Dirección", "Direccion"], required=False)
    col_cp = find_col(dir_df, ["Cód. Postal", "Cod. Postal", "CP"], required=False)
    col_clase = find_col(dir_df, ["Clase de Centro", "Finalidad Asistencial"])
    col_dep = find_col(dir_df, ["Dependencia Funcional", "Dependencia"])
    col_camas = find_col(dir_df, ["Camas", "NCAMAS"])
    col_conc = find_col(est_df, ["Concierto"])

    dir_df["cod_cnh"] = dir_df[col_id_d].astype(str).str.strip()
    est_df["cod_cnh"] = est_df[col_id_e].astype(str).str.strip()

    dir_df = dir_df[dir_df["cod_cnh"].str.match(r"^\d+$")].copy()
    est_df = est_df[est_df["cod_cnh"].str.match(r"^\d+$")].copy()

    cnh = dir_df.merge(
        est_df[["cod_cnh", col_conc]].drop_duplicates(subset=["cod_cnh"]),
        on="cod_cnh",
        how="left",
        validate="1:1",
    )

    raw_cmun = cnh[col_cmun].astype(str).str.strip().str.replace(r"\.0$", "", regex=True)
    cnh["cod_ine"] = raw_cmun.str.zfill(6).str[:5]

    unmatched_cnh = set(cnh["cod_ine"]) - valid_codes
    assert len(unmatched_cnh) == 0, f"Códigos INE no reconocidos en CNH: {unmatched_cnh}"
    print(
        f"[OK] CNH_2025.xlsx leído: {len(cnh)} hospitales totales | "
        f"{cnh['cod_ine'].nunique()} municipios únicos (100 % cruce INE)"
    )

    clase_norm = cnh[col_clase].fillna("").astype(str).str.strip().apply(norm_text)
    hosp_gen = cnh[clase_norm == "HOSPITALES GENERALES"].copy()

    dep_norm = hosp_gen[col_dep].fillna("").astype(str).str.strip().apply(norm_text)
    conc_norm = hosp_gen[col_conc].fillna("").astype(str).str.strip().apply(norm_text)

    es_publico_directo = dep_norm.isin(PUBLICA_CIVIL_WHITELIST)
    es_concierto_rup = (~es_publico_directo) & conc_norm.str.contains(
        r"SUSTITUTORIO|RED DE UTILIZACION PUBLICA|RUP", regex=True
    )

    hosp_gen["dep_hosp_cercano"] = None
    hosp_gen.loc[es_publico_directo, "dep_hosp_cercano"] = "Pública directa"
    hosp_gen.loc[es_concierto_rup, "dep_hosp_cercano"] = "Concierto sustitutorio / RUP"

    print("\n--- Auditoría CNH (Hospitales Generales: Dependencia x Concierto) ---")
    ct = pd.crosstab(
        hosp_gen[col_dep].fillna("(vacío)").str.strip(),
        hosp_gen[col_conc].fillna("(vacío)").str.strip(),
        margins=True,
    )
    print(ct.to_string())

    sel = hosp_gen[hosp_gen["dep_hosp_cercano"].notna()].copy()
    sel["camas"] = pd.to_numeric(
        sel[col_camas].astype(str).str.replace(".", "", regex=False).str.replace(",", ".", regex=False),
        errors="coerce",
    ).fillna(0).round().astype(int)

    out = pd.DataFrame(
        {
            "cod_cnh": sel["cod_cnh"].values,
            "nombre_hosp": sel[col_nom].astype(str).str.strip().values,
            "cod_ine": sel["cod_ine"].values,
            "municipio_cnh": sel[col_mun].astype(str).str.strip().values,
            "provincia_cnh": sel[col_prov].astype(str).str.strip().values,
            "direccion": sel[col_dir].fillna("").astype(str).str.strip().values if col_dir else "",
            "cod_postal": sel[col_cp].fillna("").astype(str).str.strip().str.zfill(5).values if col_cp else "",
            "camas": sel["camas"].values,
            "dep_funcional_raw": sel[col_dep].astype(str).str.strip().values,
            "concierto_raw": sel[col_conc].fillna("").astype(str).str.strip().values,
            "dep_hosp_cercano": sel["dep_hosp_cercano"].values,
        }
    ).sort_values(["cod_ine", "cod_cnh"]).reset_index(drop=True)

    counts_dep = out["dep_hosp_cercano"].value_counts().to_dict()
    print(f"\n[CHECK] Hospitales generales seleccionados: {len(out)} | desglose={counts_dep}")
    assert len(out) == 320, f"Esperados 320 hospitales generales (283 + 37), obtenidos {len(out)}"
    assert counts_dep.get("Pública directa") == 283, f"Esperados 283 en Pública directa, obtenidos {counts_dep}"
    assert counts_dep.get("Concierto sustitutorio / RUP") == 37, f"Esperados 37 en Concierto/RUP, obtenidos {counts_dep}"

    caule = out[out["cod_ine"] == "24089"][["cod_cnh", "nombre_hosp", "camas", "dep_hosp_cercano"]]
    print("\n--- Validación ancla León (cod_ine=24089) ---")
    print(caule.to_string(index=False))

    return out


# ---------------------------------------------------------------------------
# 2) Atención Primaria y Dispositivos de Urgencias (SIAP 2026)
# ---------------------------------------------------------------------------

def process_siap_ap_y_urgencias(
    base_muns: pd.DataFrame,
    prov_to_cpro: Dict[str, str],
    exact_lookup: Dict[Tuple[str, str], str],
    bare_lookup: Dict[Tuple[str, str], str],
) -> pd.DataFrame:
    # A) Centros de Atención Primaria
    ap_path = RAW_DIR / "2026_C_Catal_Centros_AP.xlsx"
    ap = read_excel_autoheader(ap_path, "Catálogo - 2026", ["SIAP_PROVINCIAS", "MUNICIPIO", "TIPOCENTRO"])

    col_prov_ap = find_col(ap, ["SIAP_PROVINCIAS.NOMBRE", "PROVINCIA"])
    col_mun_ap = find_col(ap, ["MUNICIPIO"])
    col_tipo_ap = find_col(ap, ["TIPOCENTRO"])

    ap = ap[ap[col_mun_ap].notna() & (ap[col_mun_ap].astype(str).str.strip() != "")].copy()
    ap["tipo_norm"] = ap[col_tipo_ap].astype(str).str.strip().apply(norm_text)

    pairs_ap = ap[[col_prov_ap, col_mun_ap]].drop_duplicates().copy()
    pairs_ap["cod_ine"] = [
        resolve_municipio(p, m, prov_to_cpro, exact_lookup, bare_lookup)
        for p, m in zip(pairs_ap[col_prov_ap], pairs_ap[col_mun_ap])
    ]

    unmatched_ap = pairs_ap[pairs_ap["cod_ine"].isna()]
    if not unmatched_ap.empty:
        print(f"[ERROR] {len(unmatched_ap)} pares sin resolver en 2026_C_Catal_Centros_AP.xlsx:")
        print(unmatched_ap.head(30).to_string(index=False))
        raise ValueError("Cruce incompleto en 2026_C_Catal_Centros_AP.xlsx")

    ap = ap.merge(pairs_ap, on=[col_prov_ap, col_mun_ap], how="left")
    ap_agg = (
        ap.groupby("cod_ine", as_index=False)
        .agg(
            num_consultorios=("tipo_norm", lambda s: int((s == "CONSULTORIO LOCAL").sum())),
            num_centros_salud=("tipo_norm", lambda s: int((s == "CENTRO SALUD").sum())),
        )
    )

    print(
        f"\n[OK] 2026_C_Catal_Centros_AP.xlsx: {len(ap)} filas | "
        f"{ap_agg['cod_ine'].nunique()} municipios (100 % cruce) | "
        f"consultorios={ap_agg['num_consultorios'].sum()} | centros_salud={ap_agg['num_centros_salud'].sum()}"
    )

    # B) Dispositivos de Urgencias (CAP / PAC)
    urg_path = RAW_DIR / "2026_C_Catal_disp_urg.xlsx"
    urg = read_excel_autoheader(urg_path, "Catálogo - 2026", ["SIAP_PROVINCIAS", "MUNICIPIO"])

    col_prov_u = find_col(urg, ["SIAP_PROVINCIAS.NOMBRE", "PROVINCIA"])
    col_mun_u = find_col(urg, ["MUNICIPIO"])

    urg = urg[urg[col_mun_u].notna() & (urg[col_mun_u].astype(str).str.strip() != "")].copy()
    pairs_u = urg[[col_prov_u, col_mun_u]].drop_duplicates().copy()
    pairs_u["cod_ine"] = [
        resolve_municipio(p, m, prov_to_cpro, exact_lookup, bare_lookup)
        for p, m in zip(pairs_u[col_prov_u], pairs_u[col_mun_u])
    ]

    unmatched_u = pairs_u[pairs_u["cod_ine"].isna()]
    if not unmatched_u.empty:
        print(f"[ERROR] {len(unmatched_u)} pares sin resolver en 2026_C_Catal_disp_urg.xlsx:")
        print(unmatched_u.head(30).to_string(index=False))
        raise ValueError("Cruce incompleto en 2026_C_Catal_disp_urg.xlsx")

    urg = urg.merge(pairs_u, on=[col_prov_u, col_mun_u], how="left")
    urg_agg = (
        urg.groupby("cod_ine", as_index=False)
        .size()
        .rename(columns={"size": "num_disp_urg"})
    )
    urg_agg["tiene_cap"] = True

    print(
        f"[OK] 2026_C_Catal_disp_urg.xlsx: {len(urg)} dispositivos | "
        f"{len(urg_agg)} municipios con urgencias AP (100 % cruce)"
    )

    # Consolidación sobre los 8.132 municipios oficiales
    out = base_muns[["cod_ine"]].merge(ap_agg, on="cod_ine", how="left")
    out = out.merge(urg_agg, on="cod_ine", how="left")
    out["num_consultorios"] = out["num_consultorios"].fillna(0).astype(int)
    out["num_centros_salud"] = out["num_centros_salud"].fillna(0).astype(int)
    out["num_disp_urg"] = out["num_disp_urg"].fillna(0).astype(int)
    out["tiene_cap"] = out["tiene_cap"].fillna(False).astype(bool)

    assert len(out) == 8132
    assert int(out["tiene_cap"].sum()) == 1748, (
        f"Esperados 1.748 municipios con tiene_cap=True, obtenidos {int(out['tiene_cap'].sum())}"
    )

    print(
        f"[OK] Tabla AP consolidada: 8.132 municipios | "
        f"tiene_cap=True: {int(out['tiene_cap'].sum())} | tiene_cap=False: {int((~out['tiene_cap']).sum())}"
    )

    print("\n--- Validación anclas León (AP y Urgencias) ---")
    anclas = out[out["cod_ine"].isin(["24089", "24222", "24225"])].merge(
        base_muns[["cod_ine", "nombre_mun"]], on="cod_ine", how="left"
    )
    print(anclas[["cod_ine", "nombre_mun", "num_consultorios", "num_centros_salud", "num_disp_urg", "tiene_cap"]].to_string(index=False))

    return out.sort_values("cod_ine").reset_index(drop=True)


def main() -> None:
    print("=" * 72)
    print("FASE 1 / 02_clean_sanidad.py — CNH 2025 + SIAP AP y Urgencias 2026")
    print("=" * 72)

    base_muns, prov_to_cpro, exact_lookup, bare_lookup = build_territorial_lookups()
    valid_codes = set(base_muns["cod_ine"])

    hosp_df = process_cnh(valid_codes)
    ap_df = process_siap_ap_y_urgencias(base_muns, prov_to_cpro, exact_lookup, bare_lookup)

    hosp_df.to_parquet(INTERIM_DIR / "hospitales_cnh_320.parquet", index=False)
    hosp_df.to_csv(INTERIM_DIR / "hospitales_cnh_320.csv", index=False, encoding="utf-8")

    ap_df.to_parquet(INTERIM_DIR / "sanidad_ap_municipios.parquet", index=False)
    ap_df.to_csv(INTERIM_DIR / "sanidad_ap_municipios.csv", index=False, encoding="utf-8")

    print(f"\n[SAVED] {INTERIM_DIR / 'hospitales_cnh_320.parquet'} ({len(hosp_df)} filas)")
    print(f"[SAVED] {INTERIM_DIR / 'sanidad_ap_municipios.parquet'} ({len(ap_df)} filas)")


if __name__ == "__main__":
    main()