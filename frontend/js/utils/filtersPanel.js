import i18n from '../i18n.js';

// En el movil los filtros van plegados tras un boton que dice cuantos hay
// activos; en pantallas anchas el boton no se ve y el formulario sale siempre.
export const filtersToggleHtml = () => `
  <button type="button" class="btn btn-outline btn-block filters-toggle" id="filters-toggle" aria-expanded="false" aria-controls="filter-form">
    ${i18n.t('search.filters')}<span id="filters-count"></span>
  </button>`;

const setOpen = (open) => {
  const button = document.getElementById('filters-toggle');
  button?.setAttribute('aria-expanded', String(open));
  button?.closest('.search-filters')?.classList.toggle('is-open', open);
};

export const initFiltersPanel = () => {
  const button = document.getElementById('filters-toggle');
  button?.addEventListener('click', () => setOpen(button.getAttribute('aria-expanded') !== 'true'));
};

// Tras aplicar, se pliegan y se vuelve arriba, donde empiezan los resultados.
export const closeFiltersPanel = () => {
  setOpen(false);
  document.querySelector('.search-filters')?.scrollIntoView({ block: 'nearest' });
};

// Cada grupo cuenta una vez: entrada y salida son un filtro, no dos.
export const showFiltersCount = (groups) => {
  const params = new URLSearchParams(window.location.search);
  const active = groups.filter((keys) => keys.some((key) => params.get(key))).length;
  const count = document.getElementById('filters-count');
  if (count) count.textContent = active ? ` (${active})` : '';
};
