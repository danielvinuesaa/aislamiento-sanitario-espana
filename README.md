# Envejecimiento, renta y aislamiento sanitario en la España rural

Visualización interactiva multivariable a escala municipal (**8.132 municipios** y **320 hospitales generales**) desarrollada como **Práctica 2 (PR2)** de *Visualización de Datos* (Máster en Ingeniería Informática, Universitat Oberta de Catalunya).

- **Demo pública (GitHub Pages):** `https://danielvinuesaa.github.io/aislamiento-sanitario-espana/` *(accesible sin registro ni backend)*
- **Autor:** Daniel Vinuesa Sánchez
- **Licencia del código fuente:** [MIT](./LICENSE)

---

## Arquitectura y decisiones técnicas

- **Patrón Martini Glass:** recorrido narrativo guiado de 6 capítulos (*Scrollama* + controles accesibles por teclado) → análisis empírico interactivo de tres hipótesis (**H1, H2 y H3**) → **Explorador DSS libre** con ficha municipal comparativa, tabla accesible ordenable y exportación CSV.
- **Stack frontend (`web/`):** Vite + TypeScript estricto + D3.js híbrido (**Canvas 2D con `Path2D[]` precomputados** para los 8.132 municipios y 88 recintos comunales/facerías + **SVG** para fronteras administrativas, 320 hospitales y enlaces) + TopoJSON + `d3-composite-projections` (`geoConicConformalSpain`, con encuadre integrado de Canarias) + Scrollama.
- **Rendimiento y accesibilidad verificados (Lighthouse Desktop sobre build local sin compresión):**
  - **100/100 en Accessibility:** contraste WCAG AA ≥ 4,5:1 en todos los estados (incluidos capítulos inactivos y etiquetas textuales SVG), paleta daltonismo-segura Okabe-Ito (`#0072B2` / `#D55E00`), navegación completa por teclado con foco visible, *skip-link*, `prefers-reduced-motion`, regiones `aria-live` y tabla alternativa paginada.
  - **80 en Performance** (`LCP 0,5 s`, `CLS 0,016`, `DOM 531 elementos`): hit-testing en Canvas offscreen validado geométricamente con `isPointInPath` (0 falsos positivos) y montaje diferido mediante `IntersectionObserver` (`rootMargin: 450px`) con precarga encadenada en navegación por anclas.

---

## Estructura del repositorio

```text
aislamiento-sanitario-espana/
├── .github/workflows/deploy.yml   # CI/CD automático hacia GitHub Pages
├── .gitignore
├── LICENSE                        # Licencia MIT (código fuente)
├── README.md
├── requirements.txt               # Dependencias del pipeline ETL y EDA en Python
├── data/
│   ├── raw/
│   │   └── MANIFEST.md            # Inventario y origen de los 14 ficheros oficiales (excluidos de Git)
│   ├── interim/                   # Tablas intermedias y caché CartoCiudad (excluido de Git)
│   └── processed/                 # Dataset maestro tidy (municipios_master, hospitales_320, ccaa_resumen_h3)
├── pipeline/
│   ├── 01_clean_ine.py            # Padrón 2015-2025, Censo 68535 (chunks) y ADRH 2024
│   ├── 02_clean_sanidad.py        # CNH 2025 (320 hospitales generales) y SIAP AP/Urgencias 2026
│   ├── 03_geocode_hospitals.py    # Geolocalización 320/320 (BTN-POI + CartoCiudad + punto-en-polígono)
│   ├── 04_spatial_metrics.py      # Haversine por 14 masas/islas, ind_aislamiento (P99) y agregados H3
│   ├── 05_export_web_assets.py    # Exportación de activos web y compilación TopoJSON con mapshaper
│   └── 06_eda_visual.py           # EDA visual, contrastes estadísticos y validación de escalas
├── docs/
│   └── eda/                       # Gráficos PNG de auditoría EDA
└── web/
    ├── index.html
    ├── package.json
    ├── package-lock.json
    ├── tsconfig.json
    ├── vite.config.ts             # Configurado con base: './' para GitHub Pages y servidor local
    ├── public/data/               # 5 activos estáticos ligeros servidos por la aplicación
    │   ├── municipios.csv         # 8.132 municipios (cod_ine 5 dígitos)
    │   ├── hospitales.json        # 320 hospitales generales geocodificados
    │   ├── ccaa_h3.json           # Agregaciones regionales ponderadas y por tramo de tamaño
    │   ├── metadata_stats.json    # Métricas nacionales, calibración P99 y contrastes H1/H2
    │   └── espana_municipios.topojson
    ├── src/
    │   ├── ambient.d.ts           # Declaraciones TS para d3-composite-projections
    │   ├── types.ts               # Contratos de datos 1:1 con el pipeline
    │   ├── style.css              # Diseño responsive y WCAG AA
    │   ├── main.ts                # Arranque, test de proyección y lazy-mount
    │   ├── data/loader.ts         # Carga paralela y desempaquetado TopoJSON
    │   ├── state/store.ts         # Store reactivo y formateadores es-ES
    │   ├── scrolly/narrative.ts   # Hidratación dinámica y motor Scrollama
    │   ├── charts/spainMap.ts     # Mapa híbrido Canvas 2D + SVG
    │   ├── charts/scatterH1.ts    # H1: Hexbin SVG / Scatter Canvas + brushing bidireccional
    │   ├── charts/boxplotH2.ts    # H2: Boxplots estratificados + mediana móvil IQR
    │   ├── charts/modelsH3.ts     # H3: Burbujas autonómicas + Dumbbell SIAP
    │   └── dss/explorer.ts        # Explorador DSS, ficha comparativa, tabla ordenable y CSV
    └── dist/                      # Build de producción estático autoportante
```

---

## Ejecución local

### Opción A · Servir el build estático (`web/dist`) sin Node.js

El proyecto está compilado con `base: './'` en `web/vite.config.ts` y no requiere servidor backend ni llamadas a APIs externas en tiempo de ejecución:

```bash
python -m http.server 8080 --directory web/dist
# Abrir http://localhost:8080 en el navegador
```

### Opción B · Compilación y entorno de desarrollo (Node.js ≥ 20)

```bash
cd web
npm ci
npm run build      # Ejecuta tsc --noEmit y genera web/dist/
npm run dev        # Servidor local de desarrollo (http://localhost:5173)
```

### Opción C · Reproducción completa del pipeline ETL y EDA (Python 3.10+)

Coloca los 14 ficheros oficiales descritos en [`data/raw/MANIFEST.md`](./data/raw/MANIFEST.md) dentro de `data/raw/` y ejecuta desde la raíz del repositorio:

```bash
python -m venv .venv
# Windows PowerShell: .venv\Scripts\Activate.ps1
# Linux / macOS:      source .venv/bin/activate
pip install -r requirements.txt

python pipeline/01_clean_ine.py
python pipeline/02_clean_sanidad.py
python pipeline/03_geocode_hospitals.py
python pipeline/04_spatial_metrics.py
python pipeline/05_export_web_assets.py
python pipeline/06_eda_visual.py
```

---

## Hallazgos clave y notas metodológicas

- **Índice de Aislamiento Sanitario (0–100):** combinación ponderada de distancia geodésica Haversine (`r = 6.371 km`, restringida a cada una de las 14 masas terrestres/insulares, separando Formentera `07024`, peso **50 %**), tasa de envejecimiento ≥65 (**30 %**), ambas normalizadas Min-Max acotadas al percentil P99, y penalización binaria por ausencia de urgencias de Atención Primaria / CAP (**20 %**).
- **Hipótesis 1 (Doble penalización):** la correlación global renta–distancia es nula (`ρ = 0,000`; el gradiente principal es vertical con envejecimiento `ρ = +0,563` y evolución demográfica `ρ = −0,472`). No obstante, el cuadrante crítico (`tasa_envejecim > 35 %` y `renta_media_per <= Q1 = 13.519 €`) agrupa **305 municipios** (197.897 hab.) con una distancia mediana de **29,73 km** frente a **22,12 km** en el resto (Mann-Whitney `p = 4,1 × 10⁻¹⁴`), mayor dependencia de pensiones (`36,6 %` vs. `25,5 %`) y caída demográfica decenal (`−14,5 %` vs. `−3,1 %`).
- **Hipótesis 2 (Feminización de la longevidad ≥80):** los **2.405 desiertos hospitalarios** (`>30 km` y sin CAP; 864.229 hab.) registran una mediana bruta de **7,83 %** de mujeres ≥80 frente a **4,59 %** en municipios conectados (**+3,24 pp**, `p = 1,8 × 10⁻²⁴⁹`). Al controlar por `tasa_envejecim` mediante OLS (`R² = 0,5717`), persiste un efecto neto residual significativo aunque modesto (**+0,18 pp**, `p = 0,0048`).
- **Hipótesis 3 (Modelos autonómicos y artefacto SIAP):** con densidades análogas, **Asturias** mantiene una distancia ponderada para mayores de **6,64 km** (mediana 216 camas/hospital) frente a **11,84 km** en **Galicia** (mediana 469 camas); en baja densidad, **Aragón** (`11,00 km`) mejora a **Castilla y León** (`15,63 km`, `13,59 %` de ≥65 en desierto pese a liderar en AP con `1,600` centros/1.000 hab.) y **Castilla-La Mancha** (`16,91 km`). El gráfico *dumbbell* corrige el sesgo de clasificación del SIAP en Galicia (`0,022` consultorios → `0,170` centros AP/1.000 hab., al catalogarse el 86,8 % de su red como Centros de Salud). Además, **761 municipios (9,36 %)** presentan efecto frontera autonómico.
- **Casos límite y rigor de agregación:** `camas_hosp_ref` es no aditiva a escala municipal (se resume por mediana o sobre el catálogo deduplicado de 320 centros); las agregaciones regionales ponderan renta por `pob_total` y distancia por `pob_65_mas`. Se documentan la volatilidad de tasas en `<50 hab.` (p. ej. `09184 Jaramillo Quemado`, 12 hab., `0,0 %` ≥65), la fragmentación CNH del *Hospital Los Montalvos* (183 de 997 camas del complejo CAUSA, asignado a 199 municipios incluido `37190 Mieza`, n.º 1 en aislamiento) y los 252 `NaN` forales en pensiones del País Vasco (0 casos en H1 y 0 en desiertos).

---

## Fuentes de datos y licencias

| Fuente | Conjuntos de datos | Licencia y atribución obligatoria |
| :--- | :--- | :--- |
| **Instituto Nacional de Estadística (INE)** | Padrón Continuo / Censo Anual (2015–2025), Relación de municipios (`diccionario25`) y ADRH (2024) | CC BY 4.0 · *Fuente: Instituto Nacional de Estadística (INE), www.ine.es* |
| **Instituto Geográfico Nacional (IGN / CNIG)** | NGMEP (`MUNICIPIOS.csv`), BDLJE (`lineas_limite.gpkg`), BTN-POI (`Servicios e instalaciones`) y CartoCiudad | CC BY 4.0 · *Obra derivada de NGMEP / BDLJE / BTN-POI CC-BY 4.0 ign.es* |
| **Ministerio de Sanidad (`datos.gob.es`)** | Catálogo Nacional de Hospitales (`CNH_2025`) y Catálogos SIAP de Atención Primaria y Urgencias (`2026`) | Reutilización de la Información del Sector Público (RISP, Ley 37/2007) |
| **Código fuente de este repositorio** | Pipeline Python (`pipeline/`) y aplicación web (`web/`) | [Licencia MIT](./LICENSE) |

---

## Integridad académica y uso de la IA

De acuerdo con la normativa de la UOC sobre el uso limitado y supervisado de herramientas de inteligencia artificial generativa, durante el desarrollo de la PR1 y la PR2 se empleó **Google Gemini** como asistente técnico para apoyar la escritura de borradores de scripts Python (ETL/EDA) y módulos frontend (Vite + TypeScript + D3.js), bajo dirección, verificación empírica en local y depuración crítica continua por parte del autor. La declaración completa —incluyendo el flujo de trabajo modular, extractos de prompts reales, auditoría de resultados y bibliografía íntegra con enlaces— se entrega en el documento anexo **`Vinuesa_Sanchez_Daniel_PR2_Enlaces_Bibliografia_UsoIA.pdf`**.