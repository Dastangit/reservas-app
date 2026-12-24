import api from '../api.js';
import PropertyCard from '../components/PropertyCard.js';
import i18n from '../i18n.js';
import { escapeHtml } from '../utils/escape.js';
import seo from '../utils/seo.js';
import { countryOptions, countryName, syncDestinationFilters, showResultsCount } from '../utils/places.js';
import { propertyTypeOptions } from '../utils/propertyTypes.js';
import { filtersToggleHtml, initFiltersPanel, closeFiltersPanel, showFiltersCount } from '../utils/filtersPanel.js';

const FILTER_GROUPS = [['country'], ['city'], ['check_in', 'check_out'], ['min_price', 'max_price'], ['type']];

const SearchPage = {
  meta() {
    return { title: i18n.t('seo.search.title'), description: i18n.t('seo.search.description') };
  },

  currentFilters: {},

  async render() {
    const t = (key) => i18n.t(key);
    const params = new URLSearchParams(window.location.search);
    this.currentFilters = {
      country: params.get('country') || '',
      city: params.get('city') || '',
      check_in: params.get('check_in') || '',
      check_out: params.get('check_out') || '',
      min_price: params.get('min_price') || '',
      max_price: params.get('max_price') || '',
      type: params.get('type') || '',
      sort_by: params.get('sort_by') || 'newest',
    };

    return `
      <div class="search-page">
        <div class="container">
          <div class="search-header">
            <h1>${t('search.title')}</h1>
          </div>
          <div id="destination-chips" class="destination-chips"></div>
          
          <div class="search-layout">
            <aside class="search-filters">
              ${filtersToggleHtml()}
              <h3>${t('search.filters')}</h3>
              <form id="filter-form">
                <div class="filter-group">
                  <label for="filter-country">${t('places.countryLabel')}</label>
                  <select id="filter-country">${countryOptions(this.currentFilters.country, t('places.allCountries'))}</select>
                </div>

                <div class="filter-group">
                  <label for="filter-city">${t('search.city')}</label>
                  <input type="text" id="filter-city" value="${escapeHtml(this.currentFilters.city)}" placeholder="${t('search.cityPlaceholder')}">
                </div>
                
                <div class="filter-group">
                  <label for="filter-checkin">${t('booking.checkIn')}</label>
                  <input type="date" id="filter-checkin" value="${escapeHtml(this.currentFilters.check_in)}">
                </div>
                
                <div class="filter-group">
                  <label for="filter-checkout">${t('booking.checkOut')}</label>
                  <input type="date" id="filter-checkout" value="${escapeHtml(this.currentFilters.check_out)}">
                </div>
                
                <div class="filter-group">
                  <label>${t('search.priceRange')}</label>
                  <div class="price-range">
                    <input type="number" id="filter-min-price" value="${escapeHtml(this.currentFilters.min_price)}" placeholder="${t('search.min')}" aria-label="${t('search.priceRange')}: ${t('search.min')}">
                    <span>-</span>
                    <input type="number" id="filter-max-price" value="${escapeHtml(this.currentFilters.max_price)}" placeholder="${t('search.max')}" aria-label="${t('search.priceRange')}: ${t('search.max')}">
                  </div>
                </div>
                
                <div class="filter-group">
                  <label for="filter-type">${t('search.type')}</label>
                  <select id="filter-type">
                    ${propertyTypeOptions(this.currentFilters.type, t('search.allTypes'))}
                  </select>
                </div>
                
                <div class="filter-group">
                  <label for="filter-sort">${t('search.sortBy')}</label>
                  <select id="filter-sort">
                    <option value="newest" ${this.currentFilters.sort_by === 'newest' ? 'selected' : ''}>${t('search.newest')}</option>
                    <option value="price_asc" ${this.currentFilters.sort_by === 'price_asc' ? 'selected' : ''}>${t('search.priceLowHigh')}</option>
                    <option value="price_desc" ${this.currentFilters.sort_by === 'price_desc' ? 'selected' : ''}>${t('search.priceHighLow')}</option>
                    <option value="rating_desc" ${this.currentFilters.sort_by === 'rating_desc' ? 'selected' : ''}>${t('search.rating')}</option>
                  </select>
                </div>
                
                <button type="submit" class="btn btn-primary btn-block">${t('search.applyFilters')}</button>
              </form>
            </aside>
            
            <main class="search-results">
              <div id="results-count" class="results-count"></div>
              <div id="properties-grid" class="properties-grid">
                <p class="loading">${t('search.loadingProperties')}</p>
              </div>
            </main>
          </div>
        </div>
      </div>
    `;
  },

  async init() {
    initFiltersPanel();
    const form = document.getElementById('filter-form');
    if (form) {
      form.addEventListener('submit', (e) => {
        e.preventDefault();
        this.applyFilters();
      });
    }

    // Elegir un destino de la lista («Cuba · 12») filtra ese pais.
    document.getElementById('destination-chips')?.addEventListener('click', (e) => {
      const chip = e.target.closest('[data-country]');
      if (!chip) return;
      document.getElementById('filter-country').value = chip.dataset.country;
      document.getElementById('filter-city').value = '';
      this.applyFilters();
    });

    await this.loadProperties();
  },

  async applyFilters() {
    const filters = {
      country: document.getElementById('filter-country')?.value || '',
      city: document.getElementById('filter-city')?.value || '',
      check_in: document.getElementById('filter-checkin')?.value || '',
      check_out: document.getElementById('filter-checkout')?.value || '',
      min_price: document.getElementById('filter-min-price')?.value || '',
      max_price: document.getElementById('filter-max-price')?.value || '',
      type: document.getElementById('filter-type')?.value || '',
      sort_by: document.getElementById('filter-sort')?.value || 'newest',
    };

    let url = '/search?';
    Object.entries(filters).forEach(([key, value]) => {
      if (value) url += `${key}=${encodeURIComponent(value)}&`;
    });

    window.history.pushState({}, '', url);
    closeFiltersPanel();
    await this.loadProperties();
  },

  async loadProperties() {
    const grid = document.getElementById('properties-grid');
    const countEl = document.getElementById('results-count');
    if (!grid) return;

    grid.innerHTML = `<p class="loading">${i18n.t('common.loading')}</p>`;

    try {
      const params = new URLSearchParams(window.location.search);
      const response = await api.get(`/search?${params.toString()}`);
      const properties = response.data?.results || [];
      const total = response.data?.total_count || 0;

      const applied = response.data?.filters_applied || {};
      syncDestinationFilters('/search', applied);
      showFiltersCount(FILTER_GROUPS);
      showResultsCount(countEl, `${total} ${i18n.t('search.resultsFound')}`, applied);
      seo.setListIndexable(total);
      grid.innerHTML = PropertyCard.renderGrid(properties);
      await this.renderDestinationChips(applied, total);
    } catch (error) {
      grid.innerHTML = `<p class="error">${i18n.t('search.errorLoading')}</p>`;
    }
  },

  // Sin destino, o sin resultados, se ofrecen los paises que tienen anuncios
  // para que el cliente elija uno; nunca se mezclan paises a ciegas.
  async renderDestinationChips(applied, total) {
    const box = document.getElementById('destination-chips');
    if (!box) return;
    const noDestination = !applied.country && !applied.city;
    let countries = [];
    if (noDestination || total === 0) {
      try {
        countries = (await api.get('/search/countries')).data?.countries || [];
      } catch {
        countries = [];
      }
    }
    countries = countries.filter((c) => c.country !== applied.country);
    if (countries.length === 0) {
      box.innerHTML = '';
      return;
    }
    const title = i18n.t(noDestination ? 'search.chooseDestination' : 'search.otherDestinations');
    box.innerHTML = `
      <p class="destination-chips-title">${title}</p>
      <div class="destination-chips-list">
        ${countries.map((c) => `<button type="button" class="btn btn-outline btn-sm" data-country="${escapeHtml(c.country)}">${escapeHtml(countryName(c.country))} · ${Number(c.count)}</button>`).join('')}
      </div>`;
  }
};

export default SearchPage;
