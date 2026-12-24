import api from '../api.js';
import BookingCard from '../components/BookingCard.js';
import auth from '../auth.js';
import i18n from '../i18n.js';
import { bookingErrorText, CLOSED_STATUSES } from '../utils/bookingRequest.js';
import { initCaseActions } from '../components/NoShowCase.js';
import { commissionNoticeSlot, loadCommissionNotice } from '../components/CommissionNotice.js';
import { showAlert, askConfirm, askText } from '../utils/dialog.js';

const HostReservationsPage = {
  async render() {
    const t = (key) => i18n.t(key);

    if (!auth.isLoggedIn() || !auth.isHost()) {
      return `<div class="container"><p>${t('host.accessDenied')}</p></div>`;
    }

    return `
      <div class="host-reservations-page">
        <div class="container">
          <h1>${t('host.myReservations')}</h1>
          <p class="subtitle">${t('bookingRequest.hostIntro')}</p>
          ${commissionNoticeSlot()}

          <div class="dashboard-tabs">
            <button class="tab-btn active" data-tab="all">${t('dashboard.all')}</button>
            <button class="tab-btn" data-tab="pending_approval">${t('dashboard.pending')}</button>
            <button class="tab-btn" data-tab="approved">${t('host.tabActive')}</button>
            <button class="tab-btn" data-tab="completed">${t('dashboard.completed')}</button>
            <button class="tab-btn" data-tab="closed">${t('bookingRequest.tabClosed')}</button>
          </div>

          <div id="bookings-list">
            <p class="loading">${t('host.loadingReservations')}</p>
          </div>
        </div>
      </div>
    `;
  },

  async init() {
    if (!auth.isLoggedIn() || !auth.isHost()) return;

    document.querySelectorAll('.tab-btn').forEach(btn => {
      btn.addEventListener('click', (e) => {
        document.querySelectorAll('.tab-btn').forEach(b => b.classList.remove('active'));
        e.target.classList.add('active');
        this.loadBookings(e.target.dataset.tab);
      });
    });

    loadCommissionNotice();
    await this.loadBookings('all');

    // Tras cada accion se recarga la pestana abierta, tambien si fallo: el
    // estado pudo cambiar (caduco, el cliente cancelo, fechas ya aceptadas).
    const reload = () => this.loadBookings(document.querySelector('.tab-btn.active')?.dataset.tab);
    initCaseActions(reload);

    window.approveBooking = async (id) => {
      if (!await askConfirm(i18n.t('bookingRequest.acceptConfirm'))) return;
      try {
        const res = await api.post(`/bookings/${id}/approve`);
        const others = res.data?.auto_rejected || 0;
        await showAlert(i18n.t('bookingRequest.accepted')
          + (others ? ` ${i18n.t('bookingRequest.autoRejected').replace('{n}', others)}` : ''));
      } catch (error) {
        await showAlert(i18n.t('common.errorPrefix') + bookingErrorText(error));
      }
      reload();
    };

    window.rejectBooking = async (id) => {
      const reason = await askText(i18n.t('bookingRequest.declineReason'));
      if (reason === null) return;
      try {
        await api.post(`/bookings/${id}/reject`, { reason: reason.trim() });
        await showAlert(i18n.t('bookingRequest.declined'));
      } catch (error) {
        await showAlert(i18n.t('common.errorPrefix') + bookingErrorText(error));
      }
      reload();
    };

    window.completeBooking = async (id) => {
      if (await askConfirm(i18n.t('host.completeConfirm'))) {
        try {
          await api.post(`/bookings/${id}/complete`);
          await showAlert(i18n.t('host.bookingCompleted'));
          reload();
        } catch (error) {
          await showAlert(i18n.t('common.errorPrefix') + bookingErrorText(error));
        }
      }
    };
  },

  async loadBookings(filter = 'all') {
    const list = document.getElementById('bookings-list');
    if (!list) return;

    list.innerHTML = `<p class="loading">${i18n.t('common.loading')}</p>`;

    try {
      const response = await api.get('/bookings/host');
      let bookings = response.data?.bookings || [];

      if (filter === 'closed') {
        bookings = bookings.filter(b => CLOSED_STATUSES.includes(b.status));
      } else if (filter !== 'all') {
        bookings = bookings.filter(b => b.status === filter);
      }

      if (bookings.length === 0) {
        list.innerHTML = `<p class="no-results">${i18n.t('host.noReservations')}</p>`;
        return;
      }

      list.innerHTML = BookingCard.renderList(bookings, 'host');
    } catch (error) {
      list.innerHTML = `<p class="error">${i18n.t('host.errorLoadingReservations')}</p>`;
    }
  }
};

export default HostReservationsPage;
