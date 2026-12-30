#!/usr/bin/env python3
"""
Fase 1 — Script 03: Geolocalización y validación espacial de los 320 hospitales CNH.
Entradas:
  - data/interim/hospitales_cnh_320.parquet
  - data/raw/BTN_POI_Servicios_instalaciones_gpkg.gpkg
  - data/raw/lineas_limite.gpkg
  - data/raw/MUNICIPIOS.csv
Caché:
  - data/interim/cartociudad_cache.json
Salidas:
  - data/interim/hospitales_geocodificados.parquet
  - data/interim/hospitales_geocodificados.csv
  - data/interim/hospitales_revisar.csv (si existen casos en fallback o fuera de polígono)
"""

from __future__ import annotations

import json
import math
import re
import time
import unicodedata
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

import geopandas as gpd
import numpy as np
import pandas as pd
import requests
from rapidfuzz import fuzz
from shapely import force_2d
from shapely.geometry import Point

ROOT = Path(__file__).resolve().parents[1]
RAW_DIR = ROOT / "data" / "raw"
INTERIM_DIR = ROOT / "data" / "interim"
INTERIM_DIR.mkdir(parents=True, exist_ok=True)

CACHE_PATH = INTERIM_DIR / "cartociudad_cache.json"
ENYE_TOKEN = "\x00ENYE\x00"

# Override manual de respaldo si tras la primera auditoría queda algún caso rebelde:
# formato: {"cod_cnh": (lat, lon, "motivo")}
MANUAL_OVERRIDES: Dict[str, Tuple[float, float, str]] = {}

GENERIC_HOSP_TOKENS = {
    "HOSPITAL", "HOSPITALES", "UNIVERSITARIO", "UNIVERSITARI", "UNIVERSITARIA",
    "GENERAL", "COMPLEJO", "COMPLEXO", "ASISTENCIAL", "HOSPITALARIO", "HOSPITALARI",
    "CLINICO", "CLINIC", "COMARCAL", "PROVINCIAL", "REGIONAL", "INSULAR", "CENTRAL",
    "PUBLICO", "PUBLIC", "AREA", "DE", "DEL", "LA", "LAS", "EL", "LOS", "L", "D",
    "Y", "I", "E", "EN", "AL", "A", "O", "OS", "AS", "DA", "DO", "DAS", "DOS",
    "FUNDACION", "FUNDACIO", "CONSORCIO", "CONSORCI", "CENTRE", "CENTRO", "PARC",
    "SANITARI", "SANITARIO", "SANITARIA", "SALUD", "SALUT", "SERGAS", "SACYL", "SAS",
}


def norm_text(val: object) -> str:
    if val is None or (isinstance(val, float) and pd.isna(val)):
        return ""
    s = str(val).strip().upper()
    s = s.replace("Ñ", ENYE_TOKEN)
    s = unicodedata.normalize("NFD", s)
    s = "".join(ch for ch in s if unicodedata.category(ch) != "Mn")
    s = s.replace(ENYE_TOKEN, "Ñ")
    s = re.sub(r"['`´’]", " ", s)
    s = re.sub(r"[^A-Z0-9Ñ\s]", " ", s)
    s = re.sub(r"\s+", " ", s).strip()
    return s


def core_tokens(name: str) -> str:
    """Extrae tokens distintivos del nombre del hospital (sin genéricos)."""
    tokens = [t for t in norm_text(name).split() if t not in GENERIC_HOSP_TOKENS and len(t) > 1]
    return " ".join(tokens)


def hospital_similarity(cnh_name: str, poi_name: str) -> float:
    """Combina similitud sobre nombre completo y sobre tokens distintivos."""
    n1, n2 = norm_text(cnh_name), norm_text(poi_name)
    if not n1 or not n2:
        return 0.0
    c1, c2 = core_tokens(cnh_name), core_tokens(poi_name)

    s_full = 0.5 * fuzz.token_set_ratio(n1, n2) + 0.5 * fuzz.token_sort_ratio(n1, n2)
    if c1 and c2:
        s_core = 0.6 * fuzz.token_set_ratio(c1, c2) + 0.4 * fuzz.token_sort_ratio(c1, c2)
        return max(s_core, 0.7 * s_core + 0.3 * s_full)
    return s_full


def haversine_km(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    r = 6371.0
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dp = math.radians(lat2 - lat1)
    dl = math.radians(lon2 - lon1)
    a = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 2.0 * r * math.asin(math.sqrt(min(1.0, a)))


def load_municipal_polygons(valid_codes: set[str]) -> gpd.GeoDataFrame:
    """Carga y unifica los polígonos oficiales de lineas_limite.gpkg en EPSG:4326."""
    gpkg = RAW_DIR / "lineas_limite.gpkg"
    pen = gpd.read_file(gpkg, layer="recintos_municipales_inspire_peninbal_etrs89")
    can = gpd.read_file(gpkg, layer="recintos_municipales_inspire_canarias_wgs84")

    if pen.crs is None or pen.crs.to_epsg() != 4326:
        pen = pen.to_crs(epsg=4326)
    if can.crs is None or can.crs.to_epsg() != 4326:
        can = can.to_crs(epsg=4326)

    gdf = pd.concat([pen[["NATCODE", "geometry"]], can[["NATCODE", "geometry"]]], ignore_index=True)
    gdf = gpd.GeoDataFrame(gdf, geometry="geometry", crs="EPSG:4326")
    gdf["cod_ine"] = gdf["NATCODE"].astype(str).str.strip().str[-5:]
    gdf = gdf[gdf["cod_ine"].isin(valid_codes)].copy()

    # Consolidar posibles polígonos múltiples por municipio
    gdf = gdf.dissolve(by="cod_ine", as_index=False)
    assert len(gdf) == len(valid_codes), (
        f"Polígonos municipales esperados={len(valid_codes)}, obtenidos={len(gdf)}"
    )
    print(f"[OK] Polígonos municipales cargados en EPSG:4326: {len(gdf)} municipios")
    return gdf


def load_ngmep_centroids(valid_codes: set[str]) -> pd.DataFrame:
    """Carga coordenadas de capital municipal desde MUNICIPIOS.csv (NGMEP, cp1252)."""
    path = RAW_DIR / "MUNICIPIOS.csv"
    df = pd.read_csv(path, sep=";", encoding="cp1252", dtype=str)
    df.columns = [c.strip() for c in df.columns]

    df["cod_ine"] = df["COD_INE"].astype(str).str.strip().str.zfill(11).str[:5]
    df = df[df["cod_ine"].isin(valid_codes)].copy()
    df["lat_mun"] = pd.to_numeric(df["LATITUD_ETRS89_REGCAN95"].str.replace(",", ".", regex=False), errors="coerce")
    df["lon_mun"] = pd.to_numeric(df["LONGITUD_ETRS89_REGCAN95"].str.replace(",", ".", regex=False), errors="coerce")

    assert len(df) == len(valid_codes), f"NGMEP: esperados {len(valid_codes)}, leídos {len(df)}"
    assert df["lat_mun"].notna().all() and df["lon_mun"].notna().all()
    return df[["cod_ine", "lat_mun", "lon_mun"]].copy()


def load_btn_hospital_pois(muns_gdf: gpd.GeoDataFrame) -> gpd.GeoDataFrame:
    """Carga los POI de clase == 'Hospital' (2D, EPSG:4326) y asigna cod_ine por sjoin."""
    poi_path = RAW_DIR / "BTN_POI_Servicios_instalaciones_gpkg.gpkg"
    pois = gpd.read_file(
        poi_path,
        layer="btn_poi_servicios_instalaciones",
        where="clase = 'Hospital'",
    )
    pois["geometry"] = force_2d(pois.geometry)
    if pois.crs is None or pois.crs.to_epsg() != 4326:
        pois = pois.to_crs(epsg=4326)

    pois = pois[pois.geometry.notna() & ~pois.geometry.is_empty].copy()
    pois["poi_id"] = np.arange(len(pois))
    pois["lon"] = pois.geometry.x
    pois["lat"] = pois.geometry.y

    # Spatial join con los polígonos municipales oficiales
    joined = gpd.sjoin(
        pois[["poi_id", "nombre", "clase", "municipio", "provincia", "lat", "lon", "geometry"]],
        muns_gdf[["cod_ine", "geometry"]],
        how="left",
        predicate="within",
    )
    # Si un punto cae justo en el borde y within falla, probar intersects
    miss = joined["cod_ine"].isna()
    if miss.any():
        joined_inter = gpd.sjoin(
            pois.loc[pois["poi_id"].isin(joined.loc[miss, "poi_id"]), ["poi_id", "geometry"]],
            muns_gdf[["cod_ine", "geometry"]],
            how="left",
            predicate="intersects",
        ).drop_duplicates(subset=["poi_id"])
        fill_map = joined_inter.set_index("poi_id")["cod_ine"].to_dict()
        joined.loc[miss, "cod_ine"] = joined.loc[miss, "poi_id"].map(fill_map)

    joined = joined.drop_duplicates(subset=["poi_id"]).reset_index(drop=True)
    print(
        f"[OK] BTN-POI Hospitales cargados: {len(joined)} puntos 2D | "
        f"con cod_ine por polígono: {int(joined['cod_ine'].notna().sum())}"
    )
    return joined


# ---------------------------------------------------------------------------
# Nivel 2: Cliente CartoCiudad con caché persistente
# ---------------------------------------------------------------------------

def load_cache() -> Dict[str, Any]:
    if CACHE_PATH.exists():
        with open(CACHE_PATH, "r", encoding="utf-8") as f:
            return json.load(f)
    return {}


def save_cache(cache: Dict[str, Any]) -> None:
    with open(CACHE_PATH, "w", encoding="utf-8") as f:
        json.dump(cache, f, ensure_ascii=False, indent=2)


def parse_jsonp_or_json(text: str) -> Any:
    t = text.strip()
    if t.startswith("callback(") and t.endswith(")"):
        t = t[len("callback("):-1]
    elif re.match(r"^[a-zA-Z_]\w*\(", t) and t.endswith(")"):
        t = re.sub(r"^[a-zA-Z_]\w*\(", "", t)[:-1]
    return json.loads(t)


def query_cartociudad(query_str: str, session: requests.Session, cache: Dict[str, Any]) -> List[Dict[str, Any]]:
    """Consulta candidates + find en CartoCiudad (IGN) con caché local."""
    key = norm_text(query_str)
    if key in cache:
        return cache[key]

    results: List[Dict[str, Any]] = []
    headers = {"User-Agent": "UOC-VD-AislamientoSanitario/1.0 (academic research)"}

    # 1) Endpoint find (resolución directa de dirección/POI)
    try:
        r = session.get(
            "https://www.cartociudad.es/geocoder/api/geocoder/find",
            params={"q": query_str},
            headers=headers,
            timeout=12,
        )
        if r.status_code == 200 and r.text.strip():
            data = parse_jsonp_or_json(r.text)
            if isinstance(data, dict) and data.get("lat") is not None and data.get("lng") is not None:
                results.append(data)
    except Exception:
        pass

    time.sleep(0.15)

    # 2) Endpoint candidates (top 5 candidatos alternativos)
    try:
        r2 = session.get(
            "https://www.cartociudad.es/geocoder/api/geocoder/candidates",
            params={"q": query_str, "limit": 5},
            headers=headers,
            timeout=12,
        )
        if r2.status_code == 200 and r2.text.strip():
            cands = parse_jsonp_or_json(r2.text)
            if isinstance(cands, list):
                for c in cands:
                    if isinstance(c, dict) and c.get("lat") is not None and c.get("lng") is not None:
                        results.append(c)
    except Exception:
        pass

    time.sleep(0.15)
    cache[key] = results
    save_cache(cache)
    return results


def point_in_or_near_poly(
    lon: float,
    lat: float,
    poly_geom: Any,
    max_border_deg: float = 0.015,
) -> Tuple[bool, float]:
    """
    Comprueba si (lon, lat) está dentro del polígono o a menos de ~1.5 km del borde.
    Devuelve (is_strictly_inside, dist_deg).
    """
    pt = Point(lon, lat)
    if poly_geom.contains(pt) or poly_geom.touches(pt):
        return True, 0.0
    dist_deg = float(poly_geom.distance(pt))
    return False, dist_deg


# ---------------------------------------------------------------------------
# Pipeline principal de geolocalización
# ---------------------------------------------------------------------------

def main() -> None:
    print("=" * 72)
    print("FASE 1 / 03_geocode_hospitals.py — BTN-POI + CartoCiudad + Punto-en-Polígono")
    print("=" * 72)

    ine = pd.read_parquet(INTERIM_DIR / "ine_municipios.parquet")
    valid_codes = set(ine["cod_ine"])

    hosp = pd.read_parquet(INTERIM_DIR / "hospitales_cnh_320.parquet")
    assert len(hosp) == 320, f"Se esperaban 320 hospitales en hospitales_cnh_320.parquet, hay {len(hosp)}"

    muns_gdf = load_municipal_polygons(valid_codes)
    poly_map = muns_gdf.set_index("cod_ine")["geometry"].to_dict()

    ngmep = load_ngmep_centroids(valid_codes)
    ngmep_map = ngmep.set_index("cod_ine")[["lat_mun", "lon_mun"]].to_dict(orient="index")

    pois = load_btn_hospital_pois(muns_gdf)
    pois_by_mun = {k: g for k, g in pois.groupby("cod_ine")}
    hosp_count_by_mun = hosp["cod_ine"].value_counts().to_dict()

    cache = load_cache()
    session = requests.Session()

    records: List[Dict[str, Any]] = []
    used_poi_ids: set[int] = set()

    # Ordenar primero los municipios con 1 solo hospital para asignaciones más limpias
    hosp["_n_mun"] = hosp["cod_ine"].map(hosp_count_by_mun)
    hosp_iter = hosp.sort_values(["_n_mun", "cod_ine", "camas"], ascending=[True, True, False])

    for _, row in hosp_iter.iterrows():
        cod_cnh = row["cod_cnh"]
        cod_ine = row["cod_ine"]
        nombre = row["nombre_hosp"]
        poly = poly_map[cod_ine]
        lat_m = float(ngmep_map[cod_ine]["lat_mun"])
        lon_m = float(ngmep_map[cod_ine]["lon_mun"])

        lat_out: Optional[float] = None
        lon_out: Optional[float] = None
        geo_source = ""
        geo_score = np.nan
        geo_matched_name = ""
        in_polygon_strict = False

        # 0) Override manual explícito (si existiera)
        if cod_cnh in MANUAL_OVERRIDES:
            lat_out, lon_out, reason = MANUAL_OVERRIDES[cod_cnh]
            in_polygon_strict, _ = point_in_or_near_poly(lon_out, lat_out, poly)
            geo_source = "MANUAL_OVERRIDE"
            geo_score = 100.0
            geo_matched_name = reason

        # 1) Nivel 1: BTN-POI dentro del mismo municipio (cod_ine)
        if lat_out is None:
            cand_df = pois_by_mun.get(cod_ine)
            if cand_df is not None and not cand_df.empty:
                scored = []
                for _, prow in cand_df.iterrows():
                    sc = hospital_similarity(nombre, str(prow["nombre"] or ""))
                    already_used = int(prow["poi_id"]) in used_poi_ids
                    scored.append((sc, not already_used, int(prow["poi_id"]), float(prow["lat"]), float(prow["lon"]), str(prow["nombre"] or "")))
                scored.sort(key=lambda x: (x[0], x[1]), reverse=True)
                best_sc, is_free, best_pid, best_lat, best_lon, best_pnom = scored[0]

                n_cnh_in_mun = hosp_count_by_mun[cod_ine]
                n_poi_in_mun = len(cand_df)

                if best_sc >= 72.0:
                    lat_out, lon_out = best_lat, best_lon
                    geo_source = "BTN_POI_MATCH"
                    geo_score = round(best_sc, 1)
                    geo_matched_name = best_pnom
                    in_polygon_strict = True
                    used_poi_ids.add(best_pid)
                elif n_cnh_in_mun == 1 and n_poi_in_mun == 1 and best_sc >= 40.0:
                    lat_out, lon_out = best_lat, best_lon
                    geo_source = "BTN_POI_UNIQUE_MUN"
                    geo_score = round(best_sc, 1)
                    geo_matched_name = best_pnom
                    in_polygon_strict = True
                    used_poi_ids.add(best_pid)

        # 1b) Nivel 1b: BTN-POI en margen limítrofe <= 1.5 km si el nombre coincide con mucha fuerza (>=85)
        if lat_out is None:
            buf_deg = 0.015  # ~1.5 km
            near_mask = (pois["lat"].sub(lat_m).abs() <= 0.25) & (pois["lon"].sub(lon_m).abs() <= 0.25)
            near_df = pois[near_mask]
            best_near = None
            for _, prow in near_df.iterrows():
                sc = hospital_similarity(nombre, str(prow["nombre"] or ""))
                if sc >= 85.0:
                    inside, dist_deg = point_in_or_near_poly(float(prow["lon"]), float(prow["lat"]), poly)
                    if inside or dist_deg <= buf_deg:
                        if best_near is None or sc > best_near[0]:
                            best_near = (sc, int(prow["poi_id"]), float(prow["lat"]), float(prow["lon"]), str(prow["nombre"] or ""), inside)
            if best_near is not None:
                best_sc, best_pid, best_lat, best_lon, best_pnom, inside = best_near
                lat_out, lon_out = best_lat, best_lon
                geo_source = "BTN_POI_BORDER"
                geo_score = round(best_sc, 1)
                geo_matched_name = best_pnom
                in_polygon_strict = inside
                used_poi_ids.add(best_pid)

        # 1c) Nivel 1c: BTN-POI en la misma provincia (adscripción administrativa en otro municipio, ej. 290517)
        if lat_out is None:
            cpro_hosp = cod_ine[:2]
            prov_df = pois[pois["cod_ine"].fillna("").str.startswith(cpro_hosp)]
            best_prov = None
            for _, prow in prov_df.iterrows():
                sc = hospital_similarity(nombre, str(prow["nombre"] or ""))
                if sc >= 82.0:
                    d_km = haversine_km(lat_m, lon_m, float(prow["lat"]), float(prow["lon"]))
                    if d_km <= 30.0:
                        if best_prov is None or sc > best_prov[0]:
                            best_prov = (
                                sc,
                                int(prow["poi_id"]),
                                float(prow["lat"]),
                                float(prow["lon"]),
                                str(prow["nombre"] or ""),
                                str(prow["cod_ine"] or ""),
                            )
            if best_prov is not None:
                best_sc, best_pid, best_lat, best_lon, best_pnom, phys_cod_ine = best_prov
                lat_out, lon_out = best_lat, best_lon
                geo_source = "BTN_POI_PROVINCE_ADJ"
                geo_score = round(best_sc, 1)
                geo_matched_name = f"{best_pnom} [fisico={phys_cod_ine}]"
                in_polygon_strict = phys_cod_ine == cod_ine
                used_poi_ids.add(best_pid)

        # 2) Nivel 2: API REST CartoCiudad (IGN) con validación punto-en-polígono
        if lat_out is None:
            direccion = str(row["direccion"] or "").strip()
            cp = str(row["cod_postal"] or "").strip()
            mun_txt = str(row["municipio_cnh"] or "").strip()
            prov_txt = str(row["provincia_cnh"] or "").strip()

            queries = []
            if direccion:
                queries.append(f"{direccion}, {cp} {mun_txt}, {prov_txt}".strip())
                queries.append(f"{direccion}, {mun_txt}, {prov_txt}".strip())
            queries.append(f"{nombre}, {mun_txt}, {prov_txt}".strip())

            best_cc = None  # (priority, inside, -dist_deg, lat, lon, label, ctype)
            for q in queries:
                cands = query_cartociudad(q, session, cache)
                for c in cands:
                    try:
                        clat = float(c["lat"])
                        clon = float(c["lng"])
                    except (TypeError, ValueError, KeyError):
                        continue
                    ctype = str(c.get("type") or "").lower()
                    # Evitar aceptar un resultado que sea meramente el centroide del municipio
                    if ctype in {"municipio", "provincia", "comunidad autónoma", "comunidad autonoma"}:
                        continue

                    inside, dist_deg = point_in_or_near_poly(clon, clat, poly)
                    if not inside and dist_deg > 0.015:
                        continue

                    # Priorizar portal/tramo/toponimo sobre genéricos y dentro estricto sobre borde
                    prio = 3 if ctype in {"portal", "pk", "toponimo", "poi"} else (2 if ctype in {"callejero", "tramo", "vial"} else 1)
                    label = f"{c.get('address', '')} [{ctype}]".strip()
                    cand_tuple = (1 if inside else 0, prio, -dist_deg, clat, clon, label)
                    if best_cc is None or cand_tuple[:3] > best_cc[:3]:
                        best_cc = cand_tuple
                if best_cc is not None and best_cc[0] == 1 and best_cc[1] >= 2:
                    break

            if best_cc is not None:
                inside_flag, _, _, clat, clon, label = best_cc
                lat_out, lon_out = clat, clon
                geo_source = "CARTOCIUDAD_EXACT" if inside_flag == 1 else "CARTOCIUDAD_BORDER"
                geo_score = np.nan
                geo_matched_name = label
                in_polygon_strict = bool(inside_flag == 1)

        # 3) Nivel 3: Fallback controlado a capital municipal NGMEP
        if lat_out is None:
            lat_out, lon_out = lat_m, lon_m
            geo_source = "NGMEP_FALLBACK"
            geo_score = np.nan
            geo_matched_name = "Capital municipal NGMEP"
            in_polygon_strict, _ = point_in_or_near_poly(lon_out, lat_out, poly)

        dist_to_mun_center = haversine_km(lat_out, lon_out, lat_m, lon_m)

        rec = row.drop(labels=["_n_mun"]).to_dict()
        rec.update(
            {
                "lat_hosp": round(float(lat_out), 6),
                "lon_hosp": round(float(lon_out), 6),
                "geo_source": geo_source,
                "geo_score": geo_score,
                "geo_matched_name": geo_matched_name,
                "in_polygon_strict": bool(in_polygon_strict),
                "dist_to_mun_center_km": round(dist_to_mun_center, 3),
            }
        )
        records.append(rec)

    out = pd.DataFrame(records).sort_values(["cod_ine", "cod_cnh"]).reset_index(drop=True)

    # Validaciones de integridad
    assert len(out) == 320, f"Esperados 320 hospitales geocodificados, obtenidos {len(out)}"
    assert out["lat_hosp"].notna().all() and out["lon_hosp"].notna().all(), "Coordenadas nulas detectadas"
    assert out["lat_hosp"].between(27.0, 44.0).all(), "Latitudes fuera del rango de España"
    assert out["lon_hosp"].between(-19.0, 5.0).all(), "Longitudes fuera del rango de España"

    print("\n--- Auditoría de geolocalización (320 hospitales) ---")
    print(out["geo_source"].value_counts().to_string())
    print(f"\n  Dentro estricto del polígono municipal: {int(out['in_polygon_strict'].sum())}/320")
    print(f"  Distancia al núcleo municipal (km): mediana={out['dist_to_mun_center_km'].median():.2f} | P95={out['dist_to_mun_center_km'].quantile(0.95):.2f} | max={out['dist_to_mun_center_km'].max():.2f}")

    # Validación ancla CAULE (León 24089)
    print("\n--- Validación ancla CAULE (León 24089) ---")
    caule = out[out["cod_ine"] == "24089"][
        ["cod_cnh", "nombre_hosp", "lat_hosp", "lon_hosp", "geo_source", "geo_score", "geo_matched_name", "in_polygon_strict"]
    ]
    print(caule.to_string(index=False))

    # Casos a revisar (fallback NGMEP, borde o distancia sospechosa > 12 km al núcleo)
    revisar = out[
        (out["geo_source"] == "NGMEP_FALLBACK")
        | (~out["in_polygon_strict"])
        | (out["dist_to_mun_center_km"] > 12.0)
    ].copy()
    print(f"\n--- Casos para revisión ({len(revisar)}) ---")
    if not revisar.empty:
        print(
            revisar[
                ["cod_cnh", "cod_ine", "municipio_cnh", "nombre_hosp", "geo_source", "in_polygon_strict", "dist_to_mun_center_km", "geo_matched_name"]
            ].to_string(index=False)
        )
        revisar.to_csv(INTERIM_DIR / "hospitales_revisar.csv", index=False, encoding="utf-8")

    out.to_parquet(INTERIM_DIR / "hospitales_geocodificados.parquet", index=False)
    out.to_csv(INTERIM_DIR / "hospitales_geocodificados.csv", index=False, encoding="utf-8")
    print(f"\n[SAVED] {INTERIM_DIR / 'hospitales_geocodificados.parquet'} ({len(out)} filas x {len(out.columns)} cols)")


if __name__ == "__main__":
    main()