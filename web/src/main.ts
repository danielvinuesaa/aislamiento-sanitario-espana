import './style.css';
import { geoConicConformalSpain } from 'd3-composite-projections';
import { loadAppDataset } from './data/loader';
import { createAppStore, fmtInt } from './state/store';
import { SpainMap } from './charts/spainMap';
import { hydrateNarrativeFromMetadata, initScrollytelling } from './scrolly/narrative';
import { initScatterH1 } from './charts/scatterH1';
import { initBoxplotH2 } from './charts/boxplotH2';
import { initModelsH3 } from './charts/modelsH3';
import { initDssExplorer } from './dss/explorer';

interface ProjectionCheck {
  ok: boolean;
  detail: string;
}

function verifySpainCompositeProjection(): ProjectionCheck {
  try {
    const proj = geoConicConformalSpain();
    const probes: Array<{ name: string; coords: [number, number] }> = [
      { name: 'Madrid', coords: [-3.7038, 40.4168] },
      { name: 'León', coords: [-5.5671, 42.5987] },
      { name: 'Las Palmas', coords: [-15.43, 28.12] },
    ];
    for (const p of probes) {
      const xy = proj(p.coords);
      if (!xy || !Number.isFinite(xy[0]) || !Number.isFinite(xy[1])) {
        return { ok: false, detail: `Fallo al proyectar ${p.name}` };
      }
    }
    const borders = proj.getCompositionBorders();
    if (!borders || borders.length < 5) {
      return { ok: false, detail: 'getCompositionBorders() vacío' };
    }
    return { ok: true, detail: 'Proyección cónica compuesta oficial (Canarias encuadrada)' };
  } catch (err) {
    return {
      ok: false,
      detail: err instanceof Error ? err.message : 'Error de proyección',
    };
  }
}

function createLazyMounter(
  sectionId: string,
  targetId: string,
  mountFn: (el: HTMLElement) => void
): () => void {
  let mounted = false;
  let observer: IntersectionObserver | null = null;

  const targetEl = document.getElementById(targetId);
  const sectionEl = document.getElementById(sectionId) ?? targetEl;

  const ensureMounted = (): void => {
    if (mounted || !targetEl) return;
    mounted = true;
    if (observer) {
      observer.disconnect();
      observer = null;
    }
    mountFn(targetEl);
  };

  if (sectionEl && 'IntersectionObserver' in window) {
    observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          ensureMounted();
        }
      },
      { rootMargin: '450px 0px' }
    );
    observer.observe(sectionEl);
  } else {
    ensureMounted();
  }

  return ensureMounted;
}

async function bootstrap(): Promise<void> {
  const statusEl = document.getElementById('app-status');

  const projCheck = verifySpainCompositeProjection();
  if (!projCheck.ok) {
    if (statusEl) {
      statusEl.className = 'status-banner error';
      statusEl.textContent = `Error en proyección cartográfica: ${projCheck.detail}`;
    }
    return;
  }

  try {
    const dataset = await loadAppDataset();
    const store = createAppStore(dataset);

    // 1. Hidratar cifras de la narrativa desde metadata_stats.json + ccaa_h3.json
    hydrateNarrativeFromMetadata(dataset);

    // 2. Montaje inmediato solo del escenario principal (above-the-fold)
    const mapContainer = document.getElementById('story-map-container');
    const legendContainer = document.getElementById('story-legend');
    if (!mapContainer) {
      throw new Error('Contenedor #story-map-container no encontrado en el DOM.');
    }

    const storyMap = new SpainMap({
      container: mapContainer,
      legendContainer,
      dataset,
      initialMetric: 'ind_aislamiento',
      initialHighlightMode: 'anclas_leon',
      showHospitales: true,
      showFronteras: true,
      onSelectMunicipio: (mun) => {
        store.setSelectedMun(mun ? mun.cod_ine : null);
      },
      onHoverMunicipio: (mun) => {
        store.setHoveredMun(mun ? mun.cod_ine : null);
      },
    });

    initScrollytelling(dataset, store, storyMap);

    // 3. Montaje diferido de H1, H2, H3 y DSS (evita tarea larga síncrona en arranque)
    const mountH1 = createLazyMounter('h1-section', 'chart-h1-container', (el) => {
      initScatterH1(el, dataset, store);
    });
    const mountH2 = createLazyMounter('h2-section', 'chart-h2-container', (el) => {
      initBoxplotH2(el, dataset);
    });
    const mountH3 = createLazyMounter('h3-section', 'chart-h3-container', (el) => {
      initModelsH3(el, dataset, store);
    });
    const mountDss = createLazyMounter('dss-explorer', 'dss-root', (el) => {
      initDssExplorer(el, dataset, store);
    });

    const mountByHash = (hash: string): void => {
      if (hash === '#h1-section') {
        mountH1();
      } else if (hash === '#h2-section') {
        mountH1();
        mountH2();
      } else if (hash === '#h3-section') {
        mountH1();
        mountH2();
        mountH3();
      } else if (hash === '#dss-explorer') {
        mountH1();
        mountH2();
        mountH3();
        mountDss();
      }
    };

    // Montaje instantáneo al pulsar enlaces de navegación o skip-link
    document.querySelectorAll<HTMLAnchorElement>('a[href^="#"]').forEach((link) => {
      link.addEventListener('click', (ev) => {
        const hash = link.getAttribute('href') ?? '';
        const target = hash.length > 1 ? document.querySelector(hash) : null;
        if (!target) return;
        ev.preventDefault();
        mountByHash(hash);
        window.history.replaceState(null, '', hash);
        window.requestAnimationFrame(() => {
          const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
          target.scrollIntoView({ behavior: reduced ? 'auto' : 'smooth', block: 'start' });
        });
      });
    });

    window.addEventListener('hashchange', () => mountByHash(window.location.hash));
    if (window.location.hash) {
      mountByHash(window.location.hash);
    }

    // Sincronizar brushing de H1 en storyMap y montar DSS al vuelo si H3 filtra una CC.AA.
    store.subscribe((state, topics) => {
      if (topics.has('filters')) {
        storyMap.setFilteredIds(state.filters.brushIds);
        if (state.filters.codauto !== null) {
          mountDss();
        }
      }
      if (topics.has('selection')) {
        storyMap.setSelectedMun(state.selectedMunId);
      }
    });

    if (statusEl) {
      statusEl.className = 'status-banner ok';
      statusEl.textContent =
        `Cobertura completa · ${fmtInt(dataset.municipios.length)} municipios · ` +
        `${fmtInt(dataset.hospitales.length)} hospitales generales · ` +
        `${fmtInt(dataset.geo.condominios.features.length)} territorios comunales · ${projCheck.detail}`;
    }
  } catch (err) {
    console.error('[Bootstrap Error]', err);
    if (statusEl) {
      statusEl.className = 'status-banner error';
      statusEl.textContent =
        err instanceof Error
          ? `Error cargando datos: ${err.message}`
          : 'Error inesperado al inicializar la aplicación.';
    }
  }
}

void bootstrap();