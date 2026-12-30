import scrollama from 'scrollama';
import type {
  AppDataset,
  MapHighlightMode,
  MapMetricKey,
  MapZoomTarget,
} from '../types';
import type { SpainMap } from '../charts/spainMap';
import { announceSR, AppStore, fmtDec, fmtInt, fmtSci } from '../state/store';

interface KpiItem {
  label: string;
  value: string;
  sub?: string;
}

interface StoryChapter {
  index: number;
  shortLabel: string;
  badge: string;
  metric: MapMetricKey;
  highlightMode: MapHighlightMode;
  showHospitales: boolean;
  zoomTarget: MapZoomTarget;
  kpis: (dataset: AppDataset) => KpiItem[];
}

function setStatText(key: string, htmlOrText: string, isHtml = false): void {
  const nodes = document.querySelectorAll<HTMLElement>(`[data-stat="${key}"]`);
  for (const el of nodes) {
    if (isHtml) {
      el.innerHTML = htmlOrText;
    } else {
      el.textContent = htmlOrText;
    }
  }
}

function formatPValueHtml(p: number): string {
  if (!Number.isFinite(p)) return 'N/D';
  if (p >= 0.001) return fmtDec(p, 4);
  const [mant, exp] = p.toExponential(1).split('e');
  const expNum = Number(exp);
  const expSign = expNum < 0 ? '&minus;' : '';
  return `${mant.replace('.', ',')}&times;10<sup>${expSign}${Math.abs(expNum)}</sup>`;
}

export function hydrateNarrativeFromMetadata(dataset: AppDataset): void {
  const { meta, munById, ccaaH3 } = dataset;
  const nac = meta.nacionales;

  setStatText('n_municipios', fmtInt(nac.n_municipios));
  setStatText('n_hospitales', fmtInt(nac.n_hospitales));
  setStatText('n_desiertos', fmtInt(nac.n_desiertos));
  setStatText('pct_desiertos', `${fmtDec((nac.n_desiertos / nac.n_municipios) * 100, 1)} %`);
  setStatText('pob_desiertos', fmtInt(nac.pob_desiertos));
  setStatText('n_frontera', fmtInt(nac.n_efecto_frontera));
  setStatText('pct_frontera', `${fmtDec(nac.pct_efecto_frontera, 2)} %`);

  const leon = munById.get('24089');
  const villaq = munById.get('24222');
  const villasab = munById.get('24225');
  if (leon && villaq && villasab) {
    setStatText('caule_camas', fmtInt(leon.camas_hosp_ref));
    setStatText('leon_dist', `${fmtDec(leon.dist_hosp_km, 2)} km`);
    setStatText('leon_ind', fmtDec(leon.ind_aislamiento, 2));
    setStatText('villaq_dist', `${fmtDec(villaq.dist_hosp_km, 2)} km`);
    setStatText('villaq_ind', fmtDec(villaq.ind_aislamiento, 2));
    setStatText('villaq_env', `${fmtDec(villaq.tasa_envejecim, 1)} %`);
    setStatText('villaq_fem', `${fmtDec(villaq.tasa_fem_80, 1)} %`);
    setStatText('villasab_dist', `${fmtDec(villasab.dist_hosp_km, 2)} km`);
    setStatText('villasab_ind', fmtDec(villasab.ind_aislamiento, 2));
    setStatText('villasab_env', `${fmtDec(villasab.tasa_envejecim, 1)} %`);
    setStatText('villasab_fem', `${fmtDec(villasab.tasa_fem_80, 1)} %`);
    if (villaq.tasa_envejecim > 0) {
      setStatText(
        'villasab_env_ratio',
        `${fmtDec(villasab.tasa_envejecim / villaq.tasa_envejecim, 1)}&times;`,
        true
      );
    }
    if (villaq.tasa_fem_80 > 0) {
      setStatText(
        'villasab_fem_ratio',
        `${fmtDec(villasab.tasa_fem_80 / villaq.tasa_fem_80, 2)}&times;`,
        true
      );
    }
  }

  setStatText('q1_renta', `${fmtInt(meta.calibracion.q1_renta)} €`);
  setStatText('h1_n', fmtInt(meta.h1.n_grupo));
  setStatText('h1_pob', fmtInt(meta.h1.pob_grupo));
  setStatText('h1_dist_grupo', `${fmtDec(meta.h1.dist_med_grupo, 2)} km`);
  setStatText('h1_dist_resto', `${fmtDec(meta.h1.dist_med_resto, 2)} km`);
  setStatText('h1_var10a', `${fmtDec(meta.h1.var10a_med_grupo, 1)} %`);
  setStatText('h1_p', formatPValueHtml(meta.h1.p_value), true);

  const medDes = meta.h2.global.desierto.median;
  const medCon = meta.h2.global.conectado.median;
  setStatText('h2_med_desierto', `${fmtDec(medDes, 2)} %`);
  setStatText('h2_med_conectado', `${fmtDec(medCon, 2)} %`);
  setStatText('h2_diff_bruta', `+${fmtDec(medDes - medCon, 2)} pp`);
  setStatText('h2_p', formatPValueHtml(meta.h2.global.p_value), true);

  if (meta.h2.ols) {
    setStatText('h2_ols_r2', fmtDec(meta.h2.ols.r2, 4));
    const sign = meta.h2.ols.efecto_neto_pp >= 0 ? '+' : '';
    setStatText('h2_ols_eff', `${sign}${fmtDec(meta.h2.ols.efecto_neto_pp, 2)} pp`);
    setStatText('h2_ols_p', fmtDec(meta.h2.ols.p_value, 4));
  }

  const ast = ccaaH3.resumen_ccaa.find((c) => c.codauto === '03');
  const gal = ccaaH3.resumen_ccaa.find((c) => c.codauto === '12');
  if (ast) setStatText('ast_dist65', `${fmtDec(ast.dist_pond_65_km, 2)} km`);
  if (gal) setStatText('gal_dist65', `${fmtDec(gal.dist_pond_65_km, 2)} km`);
}

const STORY_CHAPTERS: StoryChapter[] = [
  {
    index: 0,
    shortLabel: '1. León',
    badge: 'Capítulo 1 · Anclaje territorial en León',
    metric: 'ind_aislamiento',
    highlightMode: 'anclas_leon',
    showHospitales: true,
    zoomTarget: { type: 'provincia', cpro: '24' },
    kpis: (ds) => {
      const leon = ds.munById.get('24089');
      const vq = ds.munById.get('24222');
      const vs = ds.munById.get('24225');
      return [
        {
          label: 'León capital (CAP Sí)',
          value: leon ? fmtDec(leon.ind_aislamiento, 2) : 'N/D',
          sub: leon ? `${fmtDec(leon.dist_hosp_km, 2)} km al CAULE` : '',
        },
        {
          label: 'Villaquilambre (CAP No)',
          value: vq ? fmtDec(vq.ind_aislamiento, 2) : 'N/D',
          sub: vq ? `${fmtDec(vq.dist_hosp_km, 2)} km · env. ${fmtDec(vq.tasa_envejecim, 1)} %` : '',
        },
        {
          label: 'Villasabariego (CAP No)',
          value: vs ? fmtDec(vs.ind_aislamiento, 2) : 'N/D',
          sub: vs ? `${fmtDec(vs.dist_hosp_km, 2)} km · fem80 ${fmtDec(vs.tasa_fem_80, 1)} %` : '',
        },
      ];
    },
  },
  {
    index: 1,
    shortLabel: '2. España',
    badge: 'Capítulo 2 · Índice de aislamiento (8.132 municipios)',
    metric: 'ind_aislamiento',
    highlightMode: 'none',
    showHospitales: false,
    zoomTarget: { type: 'spain' },
    kpis: (ds) => [
      {
        label: 'Municipios analizados',
        value: fmtInt(ds.meta.nacionales.n_municipios),
        sub: `${fmtInt(ds.meta.nacionales.n_hospitales)} hospitales generales`,
      },
      {
        label: 'Dist. mediana municipal',
        value: `${fmtDec(ds.meta.nacionales.dist_mediana_mun_km, 2)} km`,
        sub: `P99 calibración: ${fmtDec(ds.meta.calibracion.d_p99, 1)} km`,
      },
      {
        label: 'Dist. ponderada pob. ≥65',
        value: `${fmtDec(ds.meta.nacionales.dist_pond_65_nac_km, 2)} km`,
        sub: `${fmtInt(ds.meta.nacionales.n_sin_cap)} municipios sin CAP`,
      },
    ],
  },
  {
    index: 2,
    shortLabel: '3. Desiertos',
    badge: 'Capítulo 3 · Desiertos hospitalarios (>30 km y sin CAP)',
    metric: 'dist_hosp_km',
    highlightMode: 'desiertos',
    showHospitales: true,
    zoomTarget: { type: 'spain' },
    kpis: (ds) => [
      {
        label: 'Municipios en desierto',
        value: fmtInt(ds.meta.nacionales.n_desiertos),
        sub: `${fmtDec((ds.meta.nacionales.n_desiertos / ds.meta.nacionales.n_municipios) * 100, 1)} % del total`,
      },
      {
        label: 'Población residente',
        value: fmtInt(ds.meta.nacionales.pob_desiertos),
        sub: 'habitantes empadronados (2025)',
      },
      {
        label: 'Mayores de 65 años',
        value: fmtInt(ds.meta.nacionales.pob65_desiertos),
        sub: 'en desiertos hospitalarios',
      },
    ],
  },
  {
    index: 3,
    shortLabel: '4. Doble H1',
    badge: 'Capítulo 4 · H1: Doble penalización (edad + renta)',
    metric: 'ind_aislamiento',
    highlightMode: 'doble_penalizacion_h1',
    showHospitales: false,
    zoomTarget: { type: 'spain' },
    kpis: (ds) => [
      {
        label: 'Cuadrante crítico H1',
        value: `${fmtInt(ds.meta.h1.n_grupo)} mun.`,
        sub: `${fmtInt(ds.meta.h1.pob_grupo)} habitantes`,
      },
      {
        label: 'Distancia mediana',
        value: `${fmtDec(ds.meta.h1.dist_med_grupo, 2)} km`,
        sub: `vs. ${fmtDec(ds.meta.h1.dist_med_resto, 2)} km en el resto`,
      },
      {
        label: 'Variación pob. 10 años',
        value: `${fmtDec(ds.meta.h1.var10a_med_grupo, 1)} %`,
        sub: `vs. ${fmtDec(ds.meta.h1.var10a_med_resto, 1)} % · pensiones ${fmtDec(ds.meta.h1.pension_med_grupo, 1)} %`,
      },
    ],
  },
  {
    index: 4,
    shortLabel: '5. Fem +80',
    badge: 'Capítulo 5 · H2: Feminización ≥80 años en desiertos',
    metric: 'tasa_fem_80',
    highlightMode: 'desiertos',
    showHospitales: false,
    zoomTarget: { type: 'spain' },
    kpis: (ds) => {
      const d = ds.meta.h2.global.desierto.median;
      const c = ds.meta.h2.global.conectado.median;
      const ols = ds.meta.h2.ols;
      const olsVal = ols
        ? `${ols.efecto_neto_pp >= 0 ? '+' : ''}${fmtDec(ols.efecto_neto_pp, 2)} pp`
        : '+0,18 pp';
      const olsSub = ols
        ? `controlando edad (R² = ${fmtDec(ols.r2, 4)}, p = ${fmtDec(ols.p_value, 4)})`
        : 'controlando tasa_envejecim (R² = 0,5717, p = 0,0048)';
      return [
        {
          label: 'Mediana en desiertos',
          value: `${fmtDec(d, 2)} %`,
          sub: `vs. ${fmtDec(c, 2)} % conectados`,
        },
        {
          label: 'Brecha bruta',
          value: `+${fmtDec(d - c, 2)} pp`,
          sub: `Mann-Whitney p = ${fmtSci(ds.meta.h2.global.p_value)}`,
        },
        {
          label: 'Efecto neto (OLS)',
          value: olsVal,
          sub: olsSub,
        },
      ];
    },
  },
  {
    index: 5,
    shortLabel: '6. Frontera',
    badge: 'Capítulo 6 · H3: Modelos autonómicos y efecto frontera',
    metric: 'dist_hosp_km',
    highlightMode: 'efecto_frontera',
    showHospitales: true,
    zoomTarget: { type: 'spain' },
    kpis: (ds) => {
      const ast = ds.ccaaH3.resumen_ccaa.find((c) => c.codauto === '03');
      const gal = ds.ccaaH3.resumen_ccaa.find((c) => c.codauto === '12');
      return [
        {
          label: 'Efecto frontera CC.AA.',
          value: `${fmtInt(ds.meta.nacionales.n_efecto_frontera)} mun.`,
          sub: `${fmtDec(ds.meta.nacionales.pct_efecto_frontera, 2)} % del total nacional`,
        },
        {
          label: 'Asturias (dist. +65)',
          value: ast ? `${fmtDec(ast.dist_pond_65_km, 2)} km` : 'N/D',
          sub: ast ? `med. ${fmtInt(ast.camas_hosp_mediana_cat)} camas/hosp.` : '',
        },
        {
          label: 'Galicia (dist. +65)',
          value: gal ? `${fmtDec(gal.dist_pond_65_km, 2)} km` : 'N/D',
          sub: gal ? `med. ${fmtInt(gal.camas_hosp_mediana_cat)} camas/hosp.` : '',
        },
      ];
    },
  },
];

export interface ScrollyController {
  goToStep: (index: number, scrollIntoView?: boolean) => void;
  destroy: () => void;
}

export function initScrollytelling(
  dataset: AppDataset,
  store: AppStore,
  storyMap: SpainMap
): ScrollyController {
  const stepEls = Array.from(document.querySelectorAll<HTMLElement>('.scrolly-steps .step'));
  const badgeEl = document.getElementById('story-stage-badge');
  const kpiStripEl = document.getElementById('story-kpi-strip');
  const counterEl = document.getElementById('story-step-counter');
  const prevBtn = document.getElementById('story-prev-btn') as HTMLButtonElement | null;
  const nextBtn = document.getElementById('story-next-btn') as HTMLButtonElement | null;
  const dotsContainer = document.getElementById('story-step-dots');

  let currentStep = -1;
  let isProgrammaticScroll = false;
  let scrollLockTimer: number | null = null;

  const dotButtons: HTMLButtonElement[] = [];
  if (dotsContainer) {
    dotsContainer.innerHTML = '';
    for (const ch of STORY_CHAPTERS) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'story-dot-btn';
      btn.setAttribute('aria-pressed', ch.index === 0 ? 'true' : 'false');
      if (ch.index === 0) btn.setAttribute('aria-current', 'step');
      btn.textContent = ch.shortLabel;
      btn.addEventListener('click', () => goToStep(ch.index, true));
      dotsContainer.appendChild(btn);
      dotButtons.push(btn);
    }
  }

  const btnFrontera = document.getElementById('btn-focus-frontera');
  const btnAstGal = document.getElementById('btn-focus-ast-gal');

  btnFrontera?.addEventListener('click', () => {
    btnFrontera.classList.add('is-selected');
    btnAstGal?.classList.remove('is-selected');
    storyMap.setMetric('dist_hosp_km');
    storyMap.setHighlightMode('efecto_frontera');
    storyMap.setShowHospitales(true);
    storyMap.zoomTo({ type: 'spain' });
    announceSR(
      `Vista de efecto frontera: ${fmtInt(dataset.meta.nacionales.n_efecto_frontera)} municipios con hospital más próximo en otra comunidad autónoma.`
    );
  });

  btnAstGal?.addEventListener('click', () => {
    btnAstGal.classList.add('is-selected');
    btnFrontera?.classList.remove('is-selected');
    storyMap.setMetric('dist_hosp_km');
    storyMap.setHighlightMode('asturias_galicia');
    storyMap.setShowHospitales(true);
    storyMap.zoomTo({ type: 'ccaa_multi', codautos: ['03', '12'] });
    announceSR('Zoom comparativo sobre Asturias y Galicia por distancia hospitalaria.');
  });

  function applyStep(index: number): void {
    const clamped = Math.max(0, Math.min(STORY_CHAPTERS.length - 1, index));
    if (clamped === currentStep) return;
    currentStep = clamped;
    const ch = STORY_CHAPTERS[clamped];

    store.setActiveStoryStep(clamped);

    stepEls.forEach((el, i) => {
      el.classList.toggle('is-active', i === clamped);
      if (i === clamped) {
        el.setAttribute('aria-current', 'step');
      } else {
        el.removeAttribute('aria-current');
      }
    });

    dotButtons.forEach((btn, i) => {
      const active = i === clamped;
      btn.setAttribute('aria-pressed', active ? 'true' : 'false');
      if (active) {
        btn.setAttribute('aria-current', 'step');
      } else {
        btn.removeAttribute('aria-current');
      }
    });

    if (badgeEl) badgeEl.textContent = ch.badge;
    if (counterEl) counterEl.textContent = `${clamped + 1} / ${STORY_CHAPTERS.length}`;
    if (prevBtn) prevBtn.disabled = clamped === 0;
    if (nextBtn) nextBtn.disabled = clamped === STORY_CHAPTERS.length - 1;

    if (clamped === 5) {
      btnFrontera?.classList.add('is-selected');
      btnAstGal?.classList.remove('is-selected');
    }

    if (kpiStripEl) {
      const items = ch.kpis(dataset);
      kpiStripEl.innerHTML = items
        .map(
          (k) => `
          <div class="kpi-box">
            <span class="kpi-label">${k.label}</span>
            <span class="kpi-val">${k.value}</span>
            ${k.sub ? `<span class="kpi-sub">${k.sub}</span>` : ''}
          </div>
        `
        )
        .join('');
    }

    storyMap.setMetric(ch.metric);
    storyMap.setHighlightMode(ch.highlightMode);
    storyMap.setShowHospitales(ch.showHospitales);
    storyMap.zoomTo(ch.zoomTarget);

    announceSR(ch.badge);
  }

  function goToStep(index: number, scrollIntoView = false): void {
    const clamped = Math.max(0, Math.min(STORY_CHAPTERS.length - 1, index));
    if (scrollIntoView && stepEls[clamped]) {
      const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      isProgrammaticScroll = true;
      if (scrollLockTimer !== null) window.clearTimeout(scrollLockTimer);
      scrollLockTimer = window.setTimeout(
        () => {
          isProgrammaticScroll = false;
          scrollLockTimer = null;
        },
        reduced ? 80 : 750
      );
      stepEls[clamped].scrollIntoView({
        behavior: reduced ? 'auto' : 'smooth',
        block: 'center',
      });
    }
    applyStep(clamped);
  }

  prevBtn?.addEventListener('click', () => goToStep(currentStep - 1, true));
  nextBtn?.addEventListener('click', () => goToStep(currentStep + 1, true));

  const scroller = scrollama();
  scroller
    .setup({
      step: '.scrolly-steps .step',
      offset: 0.5,
      debug: false,
    })
    .onStepEnter((resp) => {
      if (isProgrammaticScroll) return;
      applyStep(resp.index);
    });

  const onResize = (): void => {
    scroller.resize();
  };
  window.addEventListener('resize', onResize);

  applyStep(0);

  return {
    goToStep,
    destroy: () => {
      if (scrollLockTimer !== null) window.clearTimeout(scrollLockTimer);
      window.removeEventListener('resize', onResize);
      scroller.destroy();
    },
  };
}