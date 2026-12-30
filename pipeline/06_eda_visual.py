#!/usr/bin/env python3
"""
Fase 1 (cierre) — Script 06: EDA visual y auditoría de decisiones de diseño.

Entradas (data/processed/):
  - municipios_master.parquet
  - hospitales_320.parquet
  - ccaa_resumen_h3.parquet

Salidas (docs/eda/):
  - 01_distribuciones_escalas.png
  - 02_extremos_y_montalvos.png
  - 03_h1_overplotting_y_correlaciones.png
  - 04_h2_fem80_vs_envejecimiento.png
  - 05_h3_modelos_ccaa_y_ap.png
"""

from __future__ import annotations

from pathlib import Path
from typing import List, Tuple

import matplotlib
matplotlib.use("Agg")

import matplotlib.pyplot as plt
import numpy as np
import pandas as pd
from scipy import stats

ROOT = Path(__file__).resolve().parents[1]
PROCESSED_DIR = ROOT / "data" / "processed"
EDA_DIR = ROOT / "docs" / "eda"
EDA_DIR.mkdir(parents=True, exist_ok=True)

plt.rcParams.update(
    {
        "figure.dpi": 150,
        "axes.spines.top": False,
        "axes.spines.right": False,
        "axes.grid": True,
        "grid.alpha": 0.25,
        "font.size": 9,
    }
)


def weighted_mean(values: pd.Series, weights: pd.Series) -> float:
    mask = values.notna() & weights.notna() & (weights > 0)
    return float(np.average(values[mask], weights=weights[mask])) if mask.any() else float("nan")


# ---------------------------------------------------------------------------
# 1. Auditoría por consola (extremos, Montalvos, País Vasco, correlaciones)
# ---------------------------------------------------------------------------

def print_console_audit(df: pd.DataFrame, hosp: pd.DataFrame, ccaa: pd.DataFrame) -> None:
    print("=" * 80)
    print("EDA VISUAL Y AUDITORÍA DE DISEÑO (8.132 municipios | 320 hospitales)")
    print("=" * 80)

    # A) Municipio(s) con tasa_envejecim == 0.0 y micropueblos extremos
    zero_env = df[df["tasa_envejecim"] == 0.0][
        ["cod_ine", "nombre_mun", "provincia", "ccaa", "pob_total", "pob_65_mas", "pob_80_mas_muj", "dist_hosp_km", "ind_aislamiento"]
    ]
    print(f"\n--- 1. Municipios con tasa_envejecim == 0.0 (n={len(zero_env)}) ---")
    print(zero_env.to_string(index=False))

    print("\n--- 2. Top 5 municipios menos poblados y Top 5 más envejecidos ---")
    cols_ext = ["cod_ine", "nombre_mun", "provincia", "pob_total", "tasa_envejecim", "tasa_fem_80", "dist_hosp_km", "ind_aislamiento"]
    print("  Menos poblados:")
    print(df.nsmallest(5, "pob_total")[cols_ext].to_string(index=False))
    print("  Más envejecidos:")
    print(df.nlargest(5, "tasa_envejecim")[cols_ext].to_string(index=False))

    # B) Auditoría Hospital Los Montalvos y complejos hospitalarios en Salamanca / España
    print("\n--- 3. Auditoría de Hospital Los Montalvos y complejos multi-centro ---")
    sal_hosp = hosp[hosp["cpro"] == "37"][
        ["cod_cnh", "nombre_hosp", "cod_ine", "municipio_cnh", "camas", "lat_hosp", "lon_hosp", "n_mun_asignados", "pob_asignada", "dist_max_asignada_km"]
    ]
    print("  Hospitales CNH en provincia de Salamanca (cpro=37):")
    print(sal_hosp.to_string(index=False))

    top10 = df.sort_values(["ind_aislamiento", "dist_hosp_km"], ascending=False).head(10)
    n_montalvos_top10 = int(top10["nombre_hosp_ref"].str.contains("Montalvos", case=False, na=False).sum())
    print(f"  Presencia de Los Montalvos en Top 10 ind_aislamiento: {n_montalvos_top10}/10 municipios.")

    # Comprobar municipios con múltiples hospitales generales en el mismo cod_ine o provincia con complejos
    complejos = hosp[hosp["nombre_hosp"].str.contains("Complejo|Complexo", case=False, na=False)]
    print(f"  Total centros con etiqueta 'Complejo/Complexo' en catálogo 320: {len(complejos)}")
    multi_complejo_prov = complejos.groupby("provincia").size()
    multi_complejo_prov = multi_complejo_prov[multi_complejo_prov > 1]
    if not multi_complejo_prov.empty:
        print("  Provincias con >1 centro de 'Complejo' en el catálogo 320:")
        print(multi_complejo_prov.to_string())

    # C) Auditoría de los 252 NaN forales del País Vasco
    pv = df[df["flag_pension_foral_na"]]
    print(f"\n--- 4. Auditoría de los {len(pv)} municipios forales (pct_ing_pension = NaN) ---")
    print(
        f"  CCAA presentes: {pv['ccaa'].unique().tolist()} | "
        f"En grupo H1 (renta<=Q1 & env>35%): {int(pv['es_doble_penalizacion_h1'].sum())} | "
        f"En desierto hospitalario: {int(pv['es_desierto_hosp'].sum())} | "
        f"dist_hosp_km med={pv['dist_hosp_km'].median():.2f} km (max={pv['dist_hosp_km'].max():.2f} km)"
    )

    # D) Asimetría y recomendación de escalas para las 6 variables continuas
    print("\n--- 5. Asimetría (skewness) y diagnóstico de escalas ---")
    vars_scale = [
        "renta_media_per",
        "densidad_pob",
        "dist_hosp_km",
        "tasa_envejecim",
        "tasa_fem_80",
        "var_pob_10a",
    ]
    rows_sk = []
    for v in vars_scale:
        s = df[v].dropna()
        sk = float(stats.skew(s))
        p01, p50, p99 = np.percentile(s, [1, 50, 99])
        rec = "Log10 (extrema)" if abs(sk) > 4 else ("Lineal con truncado visual P01-P99" if abs(sk) > 1.2 else "Lineal directa")
        rows_sk.append(
            {
                "variable": v,
                "n_valid": int(len(s)),
                "skew": round(sk, 2),
                "min": round(float(s.min()), 2),
                "P01": round(float(p01), 2),
                "P50": round(float(p50), 2),
                "P99": round(float(p99), 2),
                "max": round(float(s.max()), 2),
                "escala_sugerida": rec,
            }
        )
    print(pd.DataFrame(rows_sk).to_string(index=False))

    # E) Correlaciones H1 (Spearman)
    print("\n--- 6. Correlaciones Spearman clave para H1 ---")
    corr_cols = ["dist_hosp_km", "ind_aislamiento", "renta_media_per", "tasa_envejecim", "pct_ing_pension", "var_pob_10a"]
    print(df[corr_cols].corr(method="spearman").round(3).to_string())

    # F) Regresión lineal controlada H2: tasa_fem_80 ~ tasa_envejecim + es_desierto_hosp
    print("\n--- 7. Modelo lineal H2: tasa_fem_80 = b0 + b1*tasa_envejecim + b2*es_desierto_hosp ---")
    X = np.column_stack(
        [
            np.ones(len(df)),
            df["tasa_envejecim"].to_numpy(dtype=float),
            df["es_desierto_hosp"].astype(float).to_numpy(),
        ]
    )
    y = df["tasa_fem_80"].to_numpy(dtype=float)
    beta, _, _, _ = np.linalg.lstsq(X, y, rcond=None)
    yhat = X @ beta
    resid = y - yhat
    r2 = 1.0 - np.sum(resid ** 2) / np.sum((y - y.mean()) ** 2)
    dof = len(df) - X.shape[1]
    s2 = np.sum(resid ** 2) / dof
    se = np.sqrt(np.diag(s2 * np.linalg.inv(X.T @ X)))
    t_vals = beta / se
    p_vals = 2.0 * (1.0 - stats.t.cdf(np.abs(t_vals), df=dof))
    for name, b, s_err, tv, pv_t in zip(["Intercepto", "tasa_envejecim (+1 pp)", "es_desierto_hosp (True)"], beta, se, t_vals, p_vals):
        print(f"  {name:26s}: coef={b:+.4f} (SE={s_err:.4f}, t={tv:+.2f}, p={pv_t:.3e})")
    print(f"  R² = {r2:.4f} (efecto neto de desierto a igual tasa_envejecim: {beta[2]:+.2f} pp en mujeres 80+)")

    # G) Comparativa H3 consultorios vs. centros AP totales por CCAA
    print("\n--- 8. H3: Consultorios vs. Red AP total (Consultorios + Centros Salud) por CCAA ---")
    h3_show = ccaa[
        [
            "ccaa", "densidad_pob_ccaa", "tasa_envejecim_ccaa", "n_hospitales",
            "camas_hosp_mediana_cat", "dist_pond_65_km",
            "consultorios_x1000_hab", "centros_ap_x1000_hab", "pct_pob65_desierto",
        ]
    ].sort_values("dist_pond_65_km", ascending=False)
    print(h3_show.to_string(index=False))


# ---------------------------------------------------------------------------
# 2. Gráficos PNG en docs/eda/
# ---------------------------------------------------------------------------

def plot_01_distributions(df: pd.DataFrame) -> None:
    specs: List[Tuple[str, str, bool]] = [
        ("renta_media_per", "Renta neta media por persona (€)", False),
        ("densidad_pob", "Densidad de población (hab./km²) — eje X log10", True),
        ("dist_hosp_km", "Distancia geodésica al hospital (km)", False),
        ("tasa_envejecim", "Tasa de envejecimiento >=65 años (%)", False),
        ("tasa_fem_80", "Mujeres >=80 años sobre población total (%)", False),
        ("var_pob_10a", "Variación población 2015–2025 (%)", False),
    ]

    fig, axes = plt.subplots(2, 3, figsize=(14, 7.8))
    for ax, (col, title, use_log) in zip(axes.flat, specs):
        s = df[col].dropna()
        sk = float(stats.skew(s))
        p01, p50, p99 = np.percentile(s, [1, 50, 99])

        if use_log:
            vals = np.log10(s[s > 0])
            ax.hist(vals, bins=45, color="#0f766e", alpha=0.8, edgecolor="white", linewidth=0.3)
            ax.axvline(np.log10(p50), color="#0f172a", linestyle="--", lw=1.3, label=f"P50={p50:.1f}")
            ax.axvline(np.log10(p99), color="#b91c1c", linestyle=":", lw=1.3, label=f"P99={p99:.0f}")
            ax.set_xlabel("log10(hab./km²)")
        else:
            ax.hist(s, bins=45, color="#0f766e", alpha=0.8, edgecolor="white", linewidth=0.3)
            ax.axvline(p50, color="#0f172a", linestyle="--", lw=1.3, label=f"P50={p50:.1f}")
            ax.axvline(p99, color="#b91c1c", linestyle=":", lw=1.3, label=f"P99={p99:.1f}")
            if col == "var_pob_10a":
                ax.axvline(p01, color="#d97706", linestyle=":", lw=1.2, label=f"P01={p01:.1f}")

        ax.set_title(f"{title}\n(skew={sk:.2f}, max={s.max():.1f})", fontsize=9.5)
        ax.set_ylabel("Municipios")
        ax.legend(fontsize=7.5, frameon=True)

    fig.suptitle("EDA 01 — Distribuciones, asimetría y percentiles P50/P99 (decisión de escalas)", fontsize=12, fontweight="bold")
    fig.tight_layout()
    fig.savefig(EDA_DIR / "01_distribuciones_escalas.png")
    plt.close(fig)


def plot_02_extremes_and_montalvos(df: pd.DataFrame) -> None:
    fig, (ax1, ax2) = plt.subplots(1, 2, figsize=(14, 5.8))

    # Panel A: Top 15 ind_aislamiento señalando Hospital Los Montalvos
    top15 = df.sort_values(["ind_aislamiento", "dist_hosp_km"], ascending=False).head(15).iloc[::-1]
    is_mont = top15["nombre_hosp_ref"].str.contains("Montalvos", case=False, na=False)
    colors = ["#b91c1c" if m else "#0f766e" for m in is_mont]
    labels = [f"{r.nombre_mun} ({r.provincia[:3]}.)" for r in top15.itertuples()]

    y_pos = np.arange(len(top15))
    ax1.barh(y_pos, top15["ind_aislamiento"], color=colors, alpha=0.88)
    ax1.set_yticks(y_pos)
    ax1.set_yticklabels(labels, fontsize=8.5)
    for i, r in enumerate(top15.itertuples()):
        ax1.text(r.ind_aislamiento - 1.2, i, f"{r.dist_hosp_km:.1f} km | {r.pob_total} hab.", va="center", ha="right", color="white", fontsize=7.5, fontweight="bold")
    ax1.set_xlim(90, 101)
    ax1.set_xlabel("Índice de Aislamiento Sanitario (0–100)")
    ax1.set_title("Top 15 aislamiento: impacto de H. Los Montalvos (rojo)")

    # Panel B: pob_total (log) vs tasa_envejecim marcando tasa=0 y 252 forales PV
    normal = df[~df["flag_pension_foral_na"] & (df["tasa_envejecim"] > 0)]
    pv = df[df["flag_pension_foral_na"]]
    zero = df[df["tasa_envejecim"] == 0.0]

    ax2.scatter(normal["pob_total"], normal["tasa_envejecim"], s=8, alpha=0.22, color="#64748b", label="Resto España")
    ax2.scatter(pv["pob_total"], pv["tasa_envejecim"], s=14, alpha=0.65, color="#2563eb", label=f"País Vasco (NaN foral, n={len(pv)})")
    ax2.scatter(zero["pob_total"], zero["tasa_envejecim"], s=70, color="#dc2626", zorder=5, edgecolor="black", label=f"tasa_envejecim == 0 (n={len(zero)})")
    for r in zero.itertuples():
        ax2.annotate(f"{r.nombre_mun} ({r.pob_total} hab.)", (r.pob_total, r.tasa_envejecim), xytext=(8, 12), textcoords="offset points", fontsize=8, fontweight="bold", color="#b91c1c")

    ax2.set_xscale("log")
    ax2.axvline(100, color="#0f172a", linestyle="--", lw=1, alpha=0.6)
    ax2.text(105, 84, "Umbral <=100 hab.", fontsize=7.5, color="#334155")
    ax2.set_xlabel("Población total (escala log10)")
    ax2.set_ylabel("Tasa de envejecimiento (%)")
    ax2.set_title("Casos límite: micropueblos, tasa_envejecim == 0 y NaN forales")
    ax2.legend(fontsize=8, loc="upper right")

    fig.suptitle("EDA 02 — Auditoría de casos extremos, Hospital Los Montalvos y régimen foral", fontsize=12, fontweight="bold")
    fig.tight_layout()
    fig.savefig(EDA_DIR / "02_extremos_y_montalvos.png")
    plt.close(fig)


def plot_03_h1_overplotting(df: pd.DataFrame) -> None:
    q1_renta = float(df["renta_media_per"].quantile(0.25))
    fig, axes = plt.subplots(2, 2, figsize=(14, 9.5))

    # A) Scatter con alfa bajo (evalúa overplotting)
    ax = axes[0, 0]
    sc = ax.scatter(
        df["renta_media_per"],
        df["tasa_envejecim"],
        c=np.clip(df["dist_hosp_km"], 0, 70),
        cmap="viridis_r",
        s=9,
        alpha=0.28,
        edgecolors="none",
    )
    ax.axvline(q1_renta, color="#b91c1c", linestyle="--", lw=1.2)
    ax.axhline(35.0, color="#b91c1c", linestyle="--", lw=1.2)
    ax.set_xlim(7500, 26000)
    ax.set_ylim(0, 75)
    ax.set_xlabel("Renta neta media por persona (€)")
    ax.set_ylabel("Tasa de envejecimiento (%)")
    ax.set_title("A) Scatter (alpha=0.28, 8.132 pts) — color = dist_hosp_km")
    cb = fig.colorbar(sc, ax=ax, shrink=0.85)
    cb.set_label("km (acotado a 70)")

    # B) Hexbin con mediana de distancia por celda (evalúa alternativa anti-overplotting)
    ax = axes[0, 1]
    sub = df[(df["renta_media_per"] <= 26000) & (df["tasa_envejecim"] <= 75)]
    hb = ax.hexbin(
        sub["renta_media_per"],
        sub["tasa_envejecim"],
        C=sub["dist_hosp_km"],
        reduce_C_function=np.median,
        gridsize=32,
        mincnt=3,
        cmap="viridis_r",
        vmin=0,
        vmax=55,
    )
    ax.axvline(q1_renta, color="#b91c1c", linestyle="--", lw=1.2)
    ax.axhline(35.0, color="#b91c1c", linestyle="--", lw=1.2)
    ax.set_xlim(7500, 26000)
    ax.set_ylim(0, 75)
    ax.set_xlabel("Renta neta media por persona (€)")
    ax.set_ylabel("Tasa de envejecimiento (%)")
    ax.set_title("B) Hexbin (mincnt=3) — color = mediana dist_hosp_km")
    cb2 = fig.colorbar(hb, ax=ax, shrink=0.85)
    cb2.set_label("Mediana dist_hosp_km")

    # C) Relación con pct_ing_pension (explicitando los 252 NaN forales)
    ax = axes[1, 0]
    pen_df = df[df["pct_ing_pension"].notna()]
    rest_p = pen_df[~pen_df["es_doble_penalizacion_h1"]]
    h1_p = pen_df[pen_df["es_doble_penalizacion_h1"]]
    ax.scatter(rest_p["tasa_envejecim"], rest_p["pct_ing_pension"], s=8, alpha=0.2, color="#64748b", label=f"Resto (n={len(rest_p)})")
    ax.scatter(h1_p["tasa_envejecim"], h1_p["pct_ing_pension"], s=16, alpha=0.65, color="#b91c1c", label=f"Grupo H1 (n={len(h1_p)})")
    ax.set_xlabel("Tasa de envejecimiento (%)")
    ax.set_ylabel("Peso de pensiones en la renta (%)")
    ax.set_title("C) Envejecimiento vs. % Pensiones (excl. 252 NaN País Vasco)")
    ax.legend(fontsize=8)

    # D) Relación con var_pob_10a (truncado visual P01-P99)
    ax = axes[1, 1]
    vp_df = df[df["var_pob_10a"].notna()]
    rest_v = vp_df[~vp_df["es_doble_penalizacion_h1"]]
    h1_v = vp_df[vp_df["es_doble_penalizacion_h1"]]
    ax.scatter(rest_v["dist_hosp_km"], np.clip(rest_v["var_pob_10a"], -45, 45), s=8, alpha=0.18, color="#64748b", label="Resto")
    ax.scatter(h1_v["dist_hosp_km"], np.clip(h1_v["var_pob_10a"], -45, 45), s=16, alpha=0.65, color="#b91c1c", label="Grupo H1")
    ax.axhline(0, color="#0f172a", linestyle="--", lw=1)
    ax.axvline(30, color="#d97706", linestyle=":", lw=1.2)
    ax.set_xlabel("Distancia al hospital (km)")
    ax.set_ylabel("Variación población 10 años (%) [acotado ±45 %]")
    ax.set_title("D) Distancia hospitalaria vs. evolución demográfica 2015–2025")
    ax.legend(fontsize=8)

    fig.suptitle("EDA 03 — Hipótesis 1: overplotting (scatter vs. hexbin) y variables secundarias", fontsize=12, fontweight="bold")
    fig.tight_layout()
    fig.savefig(EDA_DIR / "03_h1_overplotting_y_correlaciones.png")
    plt.close(fig)


def plot_04_h2_fem80_curve(df: pd.DataFrame) -> None:
    fig, (ax1, ax2) = plt.subplots(1, 2, figsize=(14, 5.8))

    # Panel A: tasa_fem_80 vs tasa_envejecim con curvas suavizadas por cuantiles móviles (Q25-Q50-Q75)
    for is_des, color, lbl in [(False, "#0f766e", "Conectado (<=30 km o con CAP)"), (True, "#b91c1c", "Desierto (>30 km y sin CAP)")]:
        sub = df[df["es_desierto_hosp"] == is_des]
        ax1.scatter(sub["tasa_envejecim"], sub["tasa_fem_80"], s=7, alpha=0.14, color=color, edgecolors="none")

        # Ventanas de 4 pp entre 12% y 60% para curva suavizada robusta (mediana + IQR)
        bins = np.arange(12, 62, 4)
        xs, meds, q25s, q75s = [], [], [], []
        for b0, b1 in zip(bins[:-1], bins[1:]):
            vals = sub.loc[(sub["tasa_envejecim"] >= b0) & (sub["tasa_envejecim"] < b1), "tasa_fem_80"]
            if len(vals) >= 12:
                xs.append((b0 + b1) / 2.0)
                meds.append(float(np.median(vals)))
                q25s.append(float(np.percentile(vals, 25)))
                q75s.append(float(np.percentile(vals, 75)))
        ax1.fill_between(xs, q25s, q75s, color=color, alpha=0.18)
        ax1.plot(xs, meds, color=color, lw=2.4, marker="o", markersize=4, label=f"{lbl} (mediana + IQR)")

    ax1.set_xlim(5, 65)
    ax1.set_ylim(0, 22)
    ax1.set_xlabel("Tasa de envejecimiento >=65 años (%)")
    ax1.set_ylabel("Mujeres >=80 años sobre población total (%)")
    ax1.set_title("A) Relación continua: mediana móvil e IQR (Desierto vs. Conectado)")
    ax1.legend(fontsize=8, loc="upper left")

    # Panel B: Boxplots estratificados por las 4 bandas de envejecimiento (8.132 exactos)
    bandas = ["<=20%", "20-30%", "30-40%", ">40%"]
    b_ser = pd.cut(df["tasa_envejecim"], bins=[-1, 20, 30, 40, 100], labels=bandas)
    positions_con = np.arange(len(bandas)) * 2.4
    positions_des = positions_con + 0.85

    data_con = [df.loc[(b_ser == b) & (~df["es_desierto_hosp"]), "tasa_fem_80"].to_numpy() for b in bandas]
    data_des = [df.loc[(b_ser == b) & (df["es_desierto_hosp"]), "tasa_fem_80"].to_numpy() for b in bandas]

    bp1 = ax2.boxplot(data_con, positions=positions_con, widths=0.65, patch_artist=True, showfliers=False)
    bp2 = ax2.boxplot(data_des, positions=positions_des, widths=0.65, patch_artist=True, showfliers=False)

    for box in bp1["boxes"]:
        box.set(facecolor="#99f6e4", edgecolor="#0f766e", linewidth=1.2)
    for med in bp1["medians"]:
        med.set(color="#0f172a", linewidth=1.8)
    for box in bp2["boxes"]:
        box.set(facecolor="#fecaca", edgecolor="#b91c1c", linewidth=1.2)
    for med in bp2["medians"]:
        med.set(color="#7f1d1d", linewidth=1.8)

    # Anotar brecha de medianas sobre cada par
    for i, (dc, dd) in enumerate(zip(data_con, data_des)):
        diff_med = float(np.median(dd) - np.median(dc))
        y_top = max(float(np.percentile(dc, 90)), float(np.percentile(dd, 90))) + 0.6
        ax2.text(positions_con[i] + 0.42, y_top, f"+{diff_med:.2f} pp\n(n={len(dd)} vs {len(dc)})", ha="center", va="bottom", fontsize=7.5, color="#334155")

    ax2.set_xticks(positions_con + 0.425)
    ax2.set_xticklabels(bandas)
    ax2.set_xlabel("Banda de envejecimiento municipal (tasa_envejecim)")
    ax2.set_ylabel("tasa_fem_80 (%) [sin outliers visuales]")
    ax2.set_ylim(0, 20)
    ax2.set_title("B) Boxplots estratificados (verde=Conectado, rojo=Desierto)")

    fig.suptitle("EDA 04 — Hipótesis 2: contraste continuo vs. estratificado de sobrelongevidad femenina +80", fontsize=12, fontweight="bold")
    fig.tight_layout()
    fig.savefig(EDA_DIR / "04_h2_fem80_vs_envejecimiento.png")
    plt.close(fig)


def plot_05_h3_ccaa(ccaa: pd.DataFrame) -> None:
    fig, (ax1, ax2) = plt.subplots(1, 2, figsize=(15, 6.5))

    # Panel A: Dumbbell consultorios_x1000_hab vs centros_ap_x1000_hab por CCAA
    c_ord = ccaa.sort_values("centros_ap_x1000_hab", ascending=True).reset_index(drop=True)
    y = np.arange(len(c_ord))

    for i, r in c_ord.iterrows():
        ax1.plot([r["consultorios_x1000_hab"], r["centros_ap_x1000_hab"]], [i, i], color="#94a3b8", lw=2.0, zorder=1)
    ax1.scatter(c_ord["consultorios_x1000_hab"], y, color="#d97706", s=42, zorder=3, label="Solo Consultorios Locales / 1.000 hab.")
    ax1.scatter(c_ord["centros_ap_x1000_hab"], y, color="#0f766e", s=48, zorder=4, label="Red AP total (Consultorios + C. Salud) / 1.000 hab.")

    ax1.set_yticks(y)
    ax1.set_yticklabels(c_ord["ccaa"], fontsize=8.5)
    ax1.set_xlabel("Centros por cada 1.000 habitantes")
    ax1.set_title("A) Sesgo de clasificación SIAP: Consultorios vs. AP total")
    ax1.legend(fontsize=8, loc="lower right")

    # Panel B: Densidad (log) vs dist_pond_65_km, tamaño=camas_hosp_mediana_cat, color=tasa_envejecim_ccaa
    # Excluir Ceuta/Melilla solo del rango extremo o incluirlas con escala log completa
    sc = ax2.scatter(
        ccaa["densidad_pob_ccaa"],
        ccaa["dist_pond_65_km"],
        s=ccaa["camas_hosp_mediana_cat"] * 0.85,
        c=ccaa["tasa_envejecim_ccaa"],
        cmap="magma_r",
        alpha=0.85,
        edgecolor="#0f172a",
        linewidth=0.8,
    )
    ax2.set_xscale("log")
    for r in ccaa.itertuples():
        short_name = (
            r.ccaa.replace(", Comunidad Foral de", "")
            .replace(", Principado de", "")
            .replace(", Comunidad de", "")
            .replace(", Región de", "")
            .replace("Balears, Illes", "Baleares")
            .replace("Rioja, La", "La Rioja")
            .replace("Comunitat Valenciana", "C. Valenciana")
        )
        ax2.annotate(short_name, (r.densidad_pob_ccaa, r.dist_pond_65_km), xytext=(5, 4), textcoords="offset points", fontsize=7.5)

    # Destacar visualmente el par Galicia vs Asturias
    gal = ccaa[ccaa["ccaa"] == "Galicia"].iloc[0]
    ast = ccaa[ccaa["ccaa"].str.contains("Asturias")].iloc[0]
    ax2.plot(
        [gal["densidad_pob_ccaa"], ast["densidad_pob_ccaa"]],
        [gal["dist_pond_65_km"], ast["dist_pond_65_km"]],
        color="#b91c1c",
        linestyle="--",
        lw=1.3,
    )

    cb = fig.colorbar(sc, ax=ax2, shrink=0.85)
    cb.set_label("Tasa envejecimiento CCAA (%)")
    ax2.set_xlabel("Densidad de población CCAA (hab./km², escala log10)")
    ax2.set_ylabel("Distancia media ponderada pob. >=65 (km)")
    ax2.set_title("B) Modelos autonómicos (tamaño burbuja = mediana camas hospital)")

    fig.suptitle("EDA 05 — Hipótesis 3: artefacto SIAP en Primaria y divergencia de modelos hospitalarios", fontsize=12, fontweight="bold")
    fig.tight_layout()
    fig.savefig(EDA_DIR / "05_h3_modelos_ccaa_y_ap.png")
    plt.close(fig)


def main() -> None:
    df = pd.read_parquet(PROCESSED_DIR / "municipios_master.parquet")
    hosp = pd.read_parquet(PROCESSED_DIR / "hospitales_320.parquet")
    ccaa = pd.read_parquet(PROCESSED_DIR / "ccaa_resumen_h3.parquet")

    # Respaldo defensivo si se ejecuta antes de re-correr 04_spatial_metrics.py
    if "centros_ap_x1000" not in df.columns:
        df["centros_ap_x1000"] = np.round(
            ((df["num_consultorios"] + df["num_centros_salud"]) / df["pob_total"]) * 1000.0, 3
        )
    if "centros_ap_x1000_hab" not in ccaa.columns:
        ap_tot = (
            df.groupby("codauto", as_index=False)
            .apply(lambda g: (g["num_consultorios"].sum() + g["num_centros_salud"].sum()) / g["pob_total"].sum() * 1000.0, include_groups=False)
            .rename(columns={None: "centros_ap_x1000_hab"})
        )
        ccaa = ccaa.merge(ap_tot, on="codauto", how="left")

    print_console_audit(df, hosp, ccaa)

    plot_01_distributions(df)
    plot_02_extremes_and_montalvos(df)
    plot_03_h1_overplotting(df)
    plot_04_h2_fem80_curve(df)
    plot_05_h3_ccaa(ccaa)

    print(f"\n[SAVED] 5 gráficos EDA generados en {EDA_DIR}")


if __name__ == "__main__":
    main()