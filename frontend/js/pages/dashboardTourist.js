import api from '../api.js';
import BookingCard from '../components/BookingCard.js';
import { accountPanelSlot, loadAccountPanel } from '../components/AccountPanel.js';
import { panelLinks } from '../components/PanelLinks.js';
import { initCaseActions } from '../components/NoShowCase.js';
import { CLOSED_STATUSES } from '../utils/bookingRequest.js';
import auth from '../auth.js';
import i18n from '../i18n.js';
import { showWelcomeModalIfNeeded } from '../utils/onboarding.js';

const DashboardTouristPage = {
  async render() {
    const t = (key) => i18n.t(key);

    if (!auth.isLoggedIn()) {
      return `<div class="container"><p>${t('dashboard.loginRequired')}</p></div>`;
    }

    return `
      <div class="dashboard-page">
        <div class="container">
          <h1>${t('dashboard.myBookings')}</h1>
          ${panelLinks('tourist')}
          ${accountPanelSlot()}

          <div class="dashboard-tabs">
            <button class="tab-btn active" data-tab="all">${t('dashboard.all')}</button>
            <button class="tab-btn" data-tab="pending_approval">${t('dashboard.pending')}</button>
            <button class="tab-btn" data-tab="approved">${t('dashboard.approved')}</button>
            <button class="tab-btn" data-tab="completed">${t('dashboard.completed')}</button>
            <button class="tab-btn" data-tab="closed">${t('bookingRequest.tabClosed')}</button>
          </div>

          <div id="bookings-list" class="bookings-list">
            <p class="loading">${t('common.loading')}</p>
          </div>
        </div>
      </div>
    `;
  },

  async init() {
    if (!auth.isLoggedIn()) return;

    showWelcomeModalIfNeeded();
    loadAccountPanel();
    initCaseActions(() => {
      loadAccountPanel(); // reconocer una ausencia cambia las marcas
      return this.loadBookings(document.querySelector('.tab-btn.active')?.dataset.tab);
    });

    document.querySelectorAll('.tab-btn').forEach(btn => {
      btn.addEventListener('click', (e) => {
        document.querySelectorAll('.tab-btn').forEach(b => b.classList.remove('active'));
        e.target.classList.add('active');
        this.loadBookings(e.target.dataset.tab);
      });
    });

    await this.loadBookings('all');
  },

  async loadBookings(filter = 'all') {
    const list = document.getElementById('bookings-list');
    if (!list) return;

    list.innerHTML = `<p class="loading">${i18n.t('common.loading')}</p>`;

    try {
      const response = await api.get('/bookings');
      let bookings = response.data?.bookings || [];

      if (filter === 'closed') {
        bookings = bookings.filter(b => CLOSED_STATUSES.includes(b.status));
      } else if (filter !== 'all') {
        bookings = bookings.filter(b => b.status === filter);
      }

      if (bookings.length === 0) {
        list.innerHTML = `<p class="no-results">${i18n.t('dashboard.noBookings')}</p>`;
        return;
      }

      list.innerHTML = BookingCard.renderList(bookings);
    } catch (error) {
      list.innerHTML = `<p class="error">${i18n.t('dashboard.errorLoading')}</p>`;
    }
  }
};

export default DashboardTouristPage;
