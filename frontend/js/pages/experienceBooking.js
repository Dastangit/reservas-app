import api from '../api.js';
import auth from '../auth.js';
import { formatExperiencePrice, formatExperienceDate, formatExperienceTime } from '../utils/formatters.js';
import { validateInternationalPhone, sanitizePhone } from '../utils/validators.js';
import i18n from '../i18n.js';
import { escapeHtml } from '../utils/escape.js';
import { paymentMethodsHtml } from '../utils/paymentMethods.js';
import { formatPlace } from '../utils/places.js';
import { cardImgAttrs } from '../utils/images.js';
import { bookingErrorText } from '../utils/bookingRequest.js';
import { loadRequestReminder } from '../components/AccountPanel.js';
import { emailFieldHtml, initEmailField } from '../utils/contactPhone.js';

const ExperienceBookingPage = {
  experience: null,

  async render() {
    const t = (key) => i18n.t(key);

    if (!auth.isLoggedIn()) {
      return `<div class="container"><p>${t('experience.loginRequired')}</p></div>`;
    }

    const id = this._params?.id || window.location.pathname.split('/')[2];

    try {
      const response = await api.get(`/experiences/${id}`);
      this.experience = response.data?.experience;
      this.spotsAvailable = response.data?.spots_available ?? 0;
    } catch (error) {
      return `<div class="container"><p class="error">${t('experience.notFound')}</p></div>`;
    }

    if (!this.experience) {
      return `<div class="container"><p class="error">${t('experience.notFound')}</p></div>`;
    }

    const exp = this.experience;
    const pricingOptions = (exp.pricing || []).map((p) =>
      `<option value="${escapeHtml(p.audience)}|${escapeHtml(p.currency)}">${p.audience === 'local' ? t('experience.local') : t('experience.tourist')} -- ${formatExperiencePrice(p.amount, p.currency)}${t('experience.perSpot')}</option>`
    ).join('');

    return `
      <div class="booking-form-page">
        <div class="container">
          <h1>${t('experience.book')}: ${escapeHtml(exp.title)}</h1>

          <div class="booking-layout">
            <div class="booking-details">
              <div class="property-summary">
                <img loading="lazy" ${cardImgAttrs(exp.images?.[0]?.url)} alt="${escapeHtml(exp.title)}">
                <div>
                  <h3>${escapeHtml(exp.title)}</h3>
                  <p>${escapeHtml(formatPlace(exp.location))} · ${formatExperienceDate(exp.date, exp.timezone)} ${formatExperienceTime(exp.date, exp.timezone)}</p>
                </div>
              </div>

              <p style="margin:15px 0;color:var(--text-light);">
                ${escapeHtml(this.spotsAvailable)} ${t('experience.spotsAvailable')}
                ${exp.allows_mixed_audience ? ` ${t('experience.mixedAudienceNote')}` : ''}
              </p>

              <div id="spots-rows">
                <div class="form-group spots-row" style="display:flex;gap:10px;align-items:end;">
                  <div style="flex:2;">
                    <label>${t('experience.spotType')}</label>
                    <select class="spots-audience-currency" required>
                      ${pricingOptions}
                    </select>
                  </div>
                  <div style="flex:1;">
                    <label>${t('experience.quantity')}</label>
                    <input type="number" class="spots-count" min="1" value="1" required>
                  </div>
                  ${exp.allows_mixed_audience ? '<button type="button" class="btn btn-danger btn-sm remove-spots-row" style="display:none;">X</button>' : ''}
                </div>
              </div>

              ${exp.allows_mixed_audience ? `
                <button type="button" id="add-spots-row-btn" class="btn btn-outline btn-sm" style="margin-top:10px;">${t('experience.addAnotherType')}</button>
              ` : ''}

              ${paymentMethodsHtml(exp.payment_methods) ? `
                <div class="booking-offer property-offer">
                  <h3>${t('paymentMethods.title')}</h3>
                  ${paymentMethodsHtml(exp.payment_methods)}
                </div>` : ''}
            </div>

            <div class="booking-form-sidebar">
              <form id="experience-booking-form">
                <h3>${t('booking.yourInformation')}</h3>

                <div class="form-group">
                  <label>${t('auth.name')}</label>
                  <input type="text" id="tourist-name" value="${escapeHtml(auth.getUser()?.name || '')}" required>
                </div>

                ${emailFieldHtml({ id: 'tourist-email' })}

                <div class="form-group">
                  <label>${t('booking.phoneLabel')}</label>
                  <input type="tel" id="tourist-phone" placeholder="+34 600 000 000" required>
                  <small class="field-hint">${t('booking.phoneHint')}</small>
                </div>

                <div class="form-group">
                  <label>${t('booking.preferredContact')}</label>
                  <select id="contact-method">
                    <option value="whatsapp">WhatsApp</option>
                    <option value="email">${t('auth.email')}</option>
                  </select>
                </div>

                <div id="error-message" class="error-message" style="display:none;"></div>

                <button type="submit" class="btn btn-cta btn-block">${t('experience.reserveSpots')}</button>

                <p class="fee-notice">
                  ${t('experience.feeNotice')}
                </p>
                <p class="field-hint" id="request-reminder"></p>
              </form>
            </div>
          </div>
        </div>
      </div>
    `;
  },

  init() {
    initEmailField({ id: 'tourist-email', phoneId: 'tourist-phone' });
    loadRequestReminder();
    const addBtn = document.getElementById('add-spots-row-btn');
    if (addBtn) {
      addBtn.addEventListener('click', () => this.addSpotsRow());
    }

    this.attachRemoveHandlers();

    const form = document.getElementById('experience-booking-form');
    if (form) {
      form.addEventListener('submit', async (e) => {
        e.preventDefault();
        await this.handleBooking();
      });
    }
  },

  addSpotsRow() {
    const t = (key) => i18n.t(key);
    const container = document.getElementById('spots-rows');
    const pricingOptions = (this.experience.pricing || []).map((p) =>
      `<option value="${escapeHtml(p.audience)}|${escapeHtml(p.currency)}">${p.audience === 'local' ? t('experience.local') : t('experience.tourist')}</option>`
    ).join('');

    const div = document.createElement('div');
    div.className = 'form-group spots-row';
    div.style.cssText = 'display:flex;gap:10px;align-items:end;';
    div.innerHTML = `
      <div style="flex:2;">
        <label>${t('experience.spotType')}</label>
        <select class="spots-audience-currency" required>${pricingOptions}</select>
      </div>
      <div style="flex:1;">
        <label>${t('experience.quantity')}</label>
        <input type="number" class="spots-count" min="1" value="1" required>
      </div>
      <button type="button" class="btn btn-danger btn-sm remove-spots-row">X</button>
    `;
    container.appendChild(div);
    this.attachRemoveHandlers();
  },

  attachRemoveHandlers() {
    document.querySelectorAll('.remove-spots-row').forEach((btn) => {
      if (btn.dataset.bound) return;
      btn.dataset.bound = '1';
      btn.addEventListener('click', () => btn.closest('.spots-row').remove());
    });
  },

  async handleBooking() {
    const errorEl = document.getElementById('error-message');

    const phone = sanitizePhone(document.getElementById('tourist-phone')?.value?.trim());
    if (!validateInternationalPhone(phone)) {
      errorEl.textContent = i18n.t('booking.invalidPhone');
      errorEl.style.display = 'block';
      return;
    }

    const payment_info = Array.from(document.querySelectorAll('.spots-row')).map((row) => {
      const [audience, currency] = row.querySelector('.spots-audience-currency').value.split('|');
      const num_spots = parseInt(row.querySelector('.spots-count').value, 10);
      return { audience, currency, num_spots };
    });

    if (payment_info.length === 0 || payment_info.some((p) => !p.num_spots || p.num_spots < 1)) {
      errorEl.textContent = i18n.t('experience.checkSpots');
      errorEl.style.display = 'block';
      return;
    }

    const bookingData = {
      payment_info,
      tourist_data: {
        name: document.getElementById('tourist-name')?.value,
        email: document.getElementById('tourist-email')?.value,
        phone,
        // Sin correo solo se le puede escribir por WhatsApp.
        contact_method: document.getElementById('tourist-email')?.value ? document.getElementById('contact-method')?.value : 'whatsapp',
        language: window.i18n?.currentLang || 'es',
      },
    };

    try {
      const response = await api.post(`/experiences/${this.experience._id}/book`, bookingData);

      if (response.success) {
        window.location.href = `/experience-bookings/${response.data.booking_id}/confirmation`;
      }
    } catch (error) {
      if (error.message === 'NOT_ENOUGH_SPOTS' || /cupos/i.test(error.message || '')) {
        errorEl.innerHTML = `${i18n.t('experience.notEnoughSpots')} <a href="/experiences/${this.experience._id}" data-link>${i18n.t('experience.backToExperience')}</a>`;
      } else {
        errorEl.textContent = bookingErrorText(error) || i18n.t('experience.bookingFailed');
      }
      errorEl.style.display = 'block';
    }
  },
};

export default ExperienceBookingPage;
