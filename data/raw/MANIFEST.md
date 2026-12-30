# Manifiesto de fuentes brutas (`data/raw/`)

Los 14 ficheros originales quedan excluidos del control de versiones por tamaño y política de reproducibilidad. Para reconstruir el pipeline completo, descarga cada recurso oficial y colócalo en `data/raw/` respetando exactamente el nombre de archivo indicado.

| # | Archivo | Organismo | Dataset / Corte | Licencia | Formato / Codificación | Notas de lectura |
|---|---|---|---|---|---|---|
| 1 | `diccionario25.xlsx` | INE | Relación de municipios y códigos (2025) | CC BY 4.0 | `.xlsx` (hoja `dic25`, `skiprows=1`) | Fuente de verdad: **8.132** municipios (`CPRO.zfill(2) + CMUN.zfill(3)`). |
| 2 | `ine_cod_ccaa_provincia.html` | INE | Relación de CCAA y provincias | CC BY 4.0 | HTML UTF-8 | 52 provincias válidas; filtrar fila separadora `Ciudades Autónomas:` por `CPRO` de 2 dígitos. |
| 3 | `29005.csv` | INE | Cifras oficiales de población (Padrón, 2015 y 2025) | CC BY 4.0 | CSV UTF-8 (`utf-8-sig`), sep `;`, miles `.` | 8.132/8.132 en 2025; 15 municipios sin dato en 2015 (`var_pob_10a = NaN`). |
| 4 | `68535.csv` | INE | Censo Anual de Población por edad y sexo (2025) | CC BY 4.0 | CSV UTF-8 con BOM (`utf-8-sig`), sep `;`, miles `.` | >100 MB; lectura obligatoria por `chunksize`. |
| 5 | `30824_renta_persona.csv` | INE | ADRH — Renta neta media por persona (2024) | CC BY 4.0 | CSV UTF-8 (`utf-8-sig`), sep `;`, miles `.` | 8.139 filas (+7 extinguidos). 80 con `.` (secreto) -> imputación jerárquica. |
| 6 | `30824_renta_hogar.csv` | INE | ADRH — Renta neta media por hogar (2024) | CC BY 4.0 | CSV UTF-8 (`utf-8-sig`), sep `;`, miles `.` | Mismo esquema y criterio de imputación que `30824_renta_persona.csv`. |
| 7 | `30825_pensiones.csv` | INE | ADRH — % ingresos por pensiones (2024) | CC BY 4.0 | CSV UTF-8 (`utf-8-sig`), sep `;`, decimal `,` | 252 `..` (País Vasco, régimen foral: **NO imputar**, `NaN`); 1.419 `.` -> imputación jerárquica. |
| 8 | `30825_otras_prestaciones.csv` | INE | ADRH — % ingresos por otras prestaciones (2024) | CC BY 4.0 | CSV UTF-8 (`utf-8-sig`), sep `;`, decimal `,` | Mismo tratamiento de `..` y `.` que `30825_pensiones.csv`. |
| 9 | `CNH_2025.xlsx` | Ministerio de Sanidad | Catálogo Nacional de Hospitales (ed. definitiva 2025) | RISP (Ley 37/2007) | `.xlsx` (`DIRECTORIO DE HOSPITALES`, `ESTRUCTURA FUNCIONAL`, `MUNICIPIOS`) | `Cód. Municipio` 6 dígitos -> `zfill(6)[:5]`. Filtrado a 320 hospitales generales (283 públicos civiles + 37 concierto sustitutorio/RUP). |
| 10 | `2026_C_Catal_Centros_AP.xlsx` | Ministerio de Sanidad | Catálogo de Centros de Atención Primaria (SIAP 2026) | RISP (Ley 37/2007) | `.xlsx` (hoja `Catálogo - 2026`) | 13.054 centros (9.987 consultorios + 3.067 centros de salud) en 7.902 municipios. |
| 11 | `2026_C_Catal_disp_urg.xlsx` | Ministerio de Sanidad | Catálogo de Dispositivos de Urgencias AP (SIAP 2026) | RISP (Ley 37/2007) | `.xlsx` (hoja `Catálogo - 2026`) | 2.100 dispositivos en 1.748 municipios (`tiene_cap = True`). |
| 12 | `MUNICIPIOS.csv` | IGN / CNIG | Nomenclátor Geográfico de Municipios y Entidades de Población (NGMEP) | CC BY 4.0 | CSV `cp1252`, sep `;`, decimal `,` | 8.132 filas (`COD_INE.zfill(11)[:5]`). `SUPERFICIE` en hectáreas (`/100` -> `superficie_km2`); coordenadas ETRS89/REGCAN95. |
| 13 | `lineas_limite.gpkg` | IGN / CNIG | Base de Datos de Líneas Límite Jurisdiccionales (BDLJE / INSPIRE) | CC BY 4.0 | GeoPackage (`EPSG:4258` península/Baleares + `EPSG:4326` Canarias) | 8.132 + 88 recintos (`NATCODE[-5:]`); conserva los 88 recintos de facerías/condominios como subcapa neutra. |
| 14 | `BTN_POI_Servicios_instalaciones_gpkg.gpkg` | IGN / CNIG | Base Topográfica Nacional — Puntos de Interés (BTN-POI) | CC BY 4.0 | GeoPackage (`Point Z`, `EPSG:4258`) | 109.830 filas (881 con `clase == 'Hospital'`). Nivel 1 de geolocalización hospitalaria (reproyectado a 2D `EPSG:4326`). |

## Atribución obligatoria
- **INE**: *Fuente: Instituto Nacional de Estadística (INE), www.ine.es (CC BY 4.0)*.
- **IGN / CNIG**: *Obra derivada de NGMEP / BDLJE / BTN-POI CC-BY 4.0 ign.es*.
- **Ministerio de Sanidad**: *Fuente: Ministerio de Sanidad — CNH / SIAP (Reutilización de la Información del Sector Público, Ley 37/2007)*.