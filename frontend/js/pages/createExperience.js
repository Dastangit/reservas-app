import api from '../api.js';
import auth from '../auth.js';
import i18n from '../i18n.js';
import { bookingErrorText } from '../utils/bookingRequest.js';
import { escapeHtml } from '../utils/escape.js';
import { paymentMethodsFormHtml, bindPaymentMethodsForm, readPaymentMethods } from '../utils/paymentMethods.js';
import { fetchProfile, needsContact, contactRequiredNotice } from '../utils/contactPhone.js';
import { locationPickerHtml, bindLocationPicker, fillEmptyFields } from '../utils/locationPicker.js';
import { toExperienceInputValue } from '../utils/formatters.js';
import { countryOptions, timeZoneOptions, browserTimeZone } from '../utils/places.js';
import { currencyOptions, countryCurrency } from '../utils/currencies.js';
import { showAlert } from '../utils/dialog.js';

const CreateExperiencePage = {
  editId: null,
  images: [],

  async render() {
    const t = (key) => i18n.t(key);

    if (!auth.isLoggedIn() || !auth.isOrganizer()) {
      return `<div class="container"><p>${t('organizer.accessDenied')}</p></div>`;
    }

    this.editId = this._params?.id || null;

    // Sin WhatsApp el backend no deja publicar: se pide antes de llenar todo.
    const profile = this.editId ? null : await fetchProfile();
    this.blocked = Boolean(profile && needsContact(profile));
    if (this.blocked) {
      return `<div class="publish-property-page"><div class="container"><h1>${t('createExperience.newTitle')}</h1>${contactRequiredNotice(profile, { withLink: true })}</div></div>`;
    }
    let existing = null;

    if (this.editId) {
      try {
        const res = await api.get(`/organizer/experiences`);
        existing = (res.data?.experiences || []).find((e) => e._id === this.editId);
      } catch (error) {
        return `<div class="container"><p class="error">${t('createExperience.couldNotLoad')}</p></div>`;
      }
      if (!existing) {
        return `<div class="container"><p class="error">${t('experience.notFound')}</p></div>`;
      }
      this.images = existing.images || [];
    }
    this.existingGeo = existing?.location?.geo || null;
    this.existingPayment = existing ? existing.payment_methods || {} : null;

    return `
      <div class="publish-property-page">
        <div class="container">
          <h1>${this.editId ? t('createExperience.editTitle') : t('createExperience.newTitle')}</h1>

          <form id="experience-form">
            <div class="form-section">
              <h2>${t('propertyForm.basicInfo')}</h2>

              <div class="form-group">
                <label>${t('createExperience.titleLabel')}</label>
                <input type="text" id="exp-title" value="${escapeHtml(existing?.title || '')}" required>
              </div>

              <div class="form-group">
                <label>${t('createExperience.descriptionLabel')}</label>
                <textarea id="exp-description" rows="4" required>${escapeHtml(existing?.description || '')}</textarea>
              </div>

              <div class="form-group">
                <label>${t('createExperience.categoryLabel')}</label>
                <input type="text" id="exp-category" value="${escapeHtml(existing?.category || '')}" placeholder="${t('createExperience.categoryPlaceholder')}">
              </div>

              <div class="form-group">
                <label>${t('propertyForm.cityLabel')}</label>
                <input type="text" id="exp-city" value="${escapeHtml(existing?.location?.city || '')}" required>
              </div>

              <div class="form-group">
                <label>${t('places.countryLabel')}</label>
                <select id="exp-country" required>${countryOptions(existing?.location?.country || '', t('places.selectCountry'))}</select>
              </div>

              <div class="form-group">
                <label>${t('createExperience.addressLabel')}</label>
                <input type="text" id="exp-address" value="${escapeHtml(existing?.location?.address || '')}">
              </div>

              ${locationPickerHtml({ kind: 'meeting' })}

              <div class="form-group">
                <label>${t('createExperience.dateLabel')} (${t('experience.localTime')})</label>
                <input type="datetime-local" id="exp-date" value="${existing?.date ? toExperienceInputValue(existing.date, existing.timezone) : ''}" required>
              </div>

              <div class="form-group">
                <label>${t('places.timeZoneLabel')}</label>
                <select id="exp-timezone" required>${timeZoneOptions(existing?.timezone || browserTimeZone())}</select>
                <small class="field-hint">${t('places.timeZoneHint')}</small>
              </div>

              <div class="form-group">
                <label>${t('createExperience.durationLabel')}</label>
                <input type="number" id="exp-duration" min="0" value="${existing?.duration_hours || ''}">
              </div>

              <div class="form-group">
                <label>${t('createExperience.maxSpotsLabel')}</label>
                <input type="number" id="exp-max-participants" min="1" value="${existing?.max_participants || ''}" required>
              </div>
            </div>

            <div class="form-section">
              <h2>${t('createExperience.pricingSection')}</h2>
              <p style="color:var(--text-light);font-size:var(--fs-sm);">${t('createExperience.pricingHint')}</p>

              <div id="pricing-rows">
                ${(existing?.pricing?.length ? existing.pricing : [{ audience: 'tourist', amount: '' }]).map((p) => this.pricingRowHtml(p, existing?.location?.country)).join('')}
              </div>
              <button type="button" id="add-pricing-btn" class="btn btn-outline btn-sm">${t('createExperience.addPriceBtn')}</button>
            </div>

            ${paymentMethodsFormHtml({ event: true })}

            <div class="form-section">
              <h2>${t('createExperience.mixedAudienceSection')}</h2>
              <label style="display:flex;align-items:flex-start;gap:8px;">
                <input type="checkbox" id="exp-mixed-audience" ${escapeHtml(existing?.allows_mixed_audience ? 'checked' : '')} style="margin-top:4px;">
                <span>
                  ${t('createExperience.mixedAudienceLabel')}
                  <br><strong style="color:var(--error);">${t('createExperience.mixedAudienceWarning')}</strong>
                  ${t('createExperience.mixedAudienceNote')}
                </span>
              </label>
            </div>

            <div class="form-section">
              <h2>${t('createExperience.includesSection')}</h2>
              <div id="includes-rows">
                ${(existing?.includes?.length ? existing.includes : ['']).map((v) => `
                  <div class="form-group list-row"><input type="text" class="includes-input" value="${escapeHtml(v)}" placeholder="${t('createExperience.includesPlaceholder')}"></div>
                `).join('')}
              </div>
              <button type="button" id="add-includes-btn" class="btn btn-outline btn-sm">${t('createExperience.addBtn')}</button>
            </div>

            <div class="form-section">
              <h2>${t('createExperience.requirementsSection')}</h2>
              <div id="requirements-rows">
                ${(existing?.requirements?.length ? existing.requirements : ['']).map((v) => `
                  <div class="form-group list-row"><input type="text" class="requirements-input" value="${escapeHtml(v)}" placeholder="${t('createExperience.requirementsPlaceholder')}"></div>
                `).join('')}
              </div>
              <button type="button" id="add-requirements-btn" class="btn btn-outline btn-sm">${t('createExperience.addBtn')}</button>
            </div>

            <div class="form-section">
              <h2>${t('createExperience.cancellationPolicySection')}</h2>
              <textarea id="exp-cancellation-policy" rows="2">${escapeHtml(existing?.cancellation_policy || '')}</textarea>
            </div>

            <div class="form-section">
              <h2>${t('createExperience.photosSection')}</h2>
              <input type="file" id="exp-image-upload" accept="image/*" multiple>
              <div id="exp-images-preview" class="images-preview"></div>
            </div>

            <div id="error-message" class="error-message" style="display:none;"></div>

            <button type="submit" class="btn btn-primary btn-block">${this.editId ? t('profile.saveChanges') : t('propertyForm.submitBtn')}</button>
          </form>
        </div>
      </div>
    `;
  },

  pricingRowHtml(p = {}, country = '') {
    const t = (key) => i18n.t(key);
    return `
      <div class="form-group pricing-row" style="display:flex;gap:10px;align-items:end;">
        <div style="flex:1;">
          <label>${t('createExperience.audienceLabel')}</label>
          <select class="pricing-audience">
            <option value="tourist" ${p.audience === 'tourist' ? 'selected' : ''}>${t('experience.tourist')}</option>
            <option value="local" ${p.audience === 'local' ? 'selected' : ''}>${t('experience.local')}</option>
          </select>
        </div>
        <div style="flex:1;">
          <label>${t('createExperience.currencyLabel')}</label>
          <select class="pricing-currency">${currencyOptions(p.currency || countryCurrency(country), country)}</select>
        </div>
        <div style="flex:1;">
          <label>${t('createExperience.pricePerSpotLabel')}</label>
          <input type="number" class="pricing-amount" min="0" step="0.01" value="${escapeHtml(p.amount ?? '')}" required>
        </div>
        <button type="button" class="btn btn-danger btn-sm remove-pricing-row">X</button>
      </div>
    `;
  },

  init() {
    if (!auth.isLoggedIn() || !auth.isOrganizer() || this.blocked) return;

    this.renderImagePreview();
    bindPaymentMethodsForm({
      countryId: 'exp-country', initial: this.existingPayment,
      ...(this.editId ? {} : { previousUrl: '/organizer/experiences', previousKey: 'experiences' }),
    });
    this.picker = bindLocationPicker({
      initial: this.existingGeo,
      fill: (result) => fillEmptyFields(result, {
        address: 'exp-address', neighborhood: null, city: 'exp-city', country: 'exp-country',
      }),
      getCountry: () => document.getElementById('exp-country')?.value,
    });

    document.getElementById('add-pricing-btn')?.addEventListener('click', () => {
      document.getElementById('pricing-rows').insertAdjacentHTML('beforeend', this.pricingRowHtml({}, document.getElementById('exp-country')?.value));
      this.bindRemoveButtons();
    });
    // La moneda del pais elegido va primero; las filas sin precio todavia la toman.
    document.getElementById('exp-country')?.addEventListener('change', (e) => {
      document.querySelectorAll('.pricing-row').forEach((row) => {
        const select = row.querySelector('.pricing-currency');
        const pristine = !row.querySelector('.pricing-amount')?.value;
        select.innerHTML = currencyOptions(pristine ? countryCurrency(e.target.value) : select.value, e.target.value);
      });
    });
    document.getElementById('add-includes-btn')?.addEventListener('click', () => {
      document.getElementById('includes-rows').insertAdjacentHTML('beforeend', '<div class="form-group list-row"><input type="text" class="includes-input"></div>');
    });
    document.getElementById('add-requirements-btn')?.addEventListener('click', () => {
      document.getElementById('requirements-rows').insertAdjacentHTML('beforeend', '<div class="form-group list-row"><input type="text" class="requirements-input"></div>');
    });
    this.bindRemoveButtons();

    document.getElementById('exp-image-upload')?.addEventListener('change', (e) => this.handleImageUpload(e));

    document.getElementById('experience-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      await this.handleSubmit();
    });
  },

  bindRemoveButtons() {
    document.querySelectorAll('.remove-pricing-row').forEach((btn) => {
      if (btn.dataset.bound) return;
      btn.dataset.bound = '1';
      btn.addEventListener('click', () => btn.closest('.pricing-row').remove());
    });
  },

  renderImagePreview() {
    const preview = document.getElementById('exp-images-preview');
    if (!preview) return;
    preview.innerHTML = this.images.map((img, i) => `
      <div class="image-preview-item">
        <img loading="lazy" src="${escapeHtml(img.url)}" alt="">
        <button type="button" class="remove-image-btn" data-index="${i}">X</button>
      </div>
    `).join('');
    preview.querySelectorAll('.remove-image-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.images.splice(Number(btn.dataset.index), 1);
        this.renderImagePreview();
      });
    });
  },

  async handleImageUpload(e) {
    const files = Array.from(e.target.files || []);
    for (const file of files) {
      try {
        const response = await api.uploadFile('/uploads/image', file);
        this.images.push({ url: response.data.url, public_id: response.data.public_id, order: this.images.length, is_primary: this.images.length === 0 });
      } catch (error) {
        await showAlert(i18n.t('createExperience.imageUploadError') + error.message);
      }
    }
    this.renderImagePreview();
  },

  async handleSubmit() {
    const errorEl = document.getElementById('error-message');

    const pricing = Array.from(document.querySelectorAll('.pricing-row')).map((row) => ({
      audience: row.querySelector('.pricing-audience').value,
      currency: row.querySelector('.pricing-currency').value,
      amount: parseFloat(row.querySelector('.pricing-amount').value),
    }));

    if (pricing.length === 0 || pricing.some((p) => Number.isNaN(p.amount))) {
      errorEl.textContent = i18n.t('createExperience.pricingValidationError');
      errorEl.style.display = 'block';
      return;
    }

    const includes = Array.from(document.querySelectorAll('.includes-input')).map((i) => i.value.trim()).filter(Boolean);
    const requirements = Array.from(document.querySelectorAll('.requirements-input')).map((i) => i.value.trim()).filter(Boolean);

    const geo = this.picker?.getPoint();
    if (!geo) return;

    // Un evento gratis no necesita formas de pago.
    const isFree = pricing.every((p) => p.amount === 0);
    const payment_methods = isFree ? undefined : readPaymentMethods();
    if (payment_methods === null) {
      errorEl.textContent = i18n.t('bookingRequest.error.payment_methods_required');
      errorEl.style.display = 'block';
      return;
    }

    const payload = {
      title: document.getElementById('exp-title').value,
      description: document.getElementById('exp-description').value,
      category: document.getElementById('exp-category').value,
      location: {
        city: document.getElementById('exp-city').value,
        address: document.getElementById('exp-address').value,
        country: document.getElementById('exp-country').value,
        geo,
      },
      timezone: document.getElementById('exp-timezone').value,
      date: document.getElementById('exp-date').value,
      duration_hours: Number(document.getElementById('exp-duration').value) || undefined,
      max_participants: Number(document.getElementById('exp-max-participants').value),
      pricing,
      payment_methods,
      allows_mixed_audience: document.getElementById('exp-mixed-audience').checked,
      includes,
      requirements,
      cancellation_policy: document.getElementById('exp-cancellation-policy').value,
      images: this.images,
    };

    try {
      if (this.editId) {
        await api.put(`/organizer/experiences/${this.editId}`, payload);
        window.location.href = '/organizer/experiences';
      } else {
        const response = await api.post('/organizer/experiences', payload);
        await showAlert(i18n.t('createExperience.experienceSubmitted'));
        window.location.href = '/organizer/experiences';
      }
    } catch (error) {
      errorEl.textContent = bookingErrorText(error) || i18n.t('createExperience.saveFailed');
      errorEl.style.display = 'block';
    }
  },
};

export default CreateExperiencePage;
