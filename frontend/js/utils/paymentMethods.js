import api from '../api.js';
import i18n from '../i18n.js';
import { escapeHtml } from './escape.js';

// Formas de pago que acepta el dueno de un anuncio (se le paga a el, en persona
// y al recibir el servicio). Mismas listas y reglas que
// backend/utils/paymentMethods.js, que es quien valida.
const GLOBAL_METHODS = ['cash', 'card', 'bank_transfer', 'paypal', 'wise', 'revolut', 'usdt'];
const COUNTRY_METHODS = {
  AR: ['mercado_pago', 'modo'],
  BO: ['qr_simple'],
  BR: ['pix', 'mercado_pago', 'picpay'],
  CL: ['mercado_pago', 'mach'],
  CO: ['bre_b', 'nequi', 'daviplata', 'mercado_pago'],
  CR: ['sinpe_movil'],
  EC: ['deuna'],
  ES: ['bizum'],
  MX: ['mercado_pago'],
  PA: ['yappy'],
  PE: ['yape', 'plin', 'mercado_pago'],
  PR: ['ath_movil'],
  US: ['zelle', 'venmo', 'cash_app'],
  UY: ['mercado_pago'],
  VE: ['pago_movil', 'zelle'],
};
const EXCLUSIVE_METHODS = {
  CU: ['cash', 'transfermovil', 'enzona', 'qvapay', 'usdt'],
};
const OTHER_MAX = 40;

// Las marcas no se traducen; las genericas salen de los locales.
const BRANDS = {
  paypal: 'PayPal', wise: 'Wise', revolut: 'Revolut', mercado_pago: 'Mercado Pago', modo: 'MODO',
  pix: 'PIX', picpay: 'PicPay', mach: 'MACH', bre_b: 'Bre-B', nequi: 'Nequi', daviplata: 'Daviplata',
  sinpe_movil: 'SINPE Móvil', deuna: 'DeUna', bizum: 'Bizum', yappy: 'Yappy', yape: 'Yape', plin: 'Plin',
  ath_movil: 'ATH Móvil', zelle: 'Zelle', venmo: 'Venmo', cash_app: 'Cash App', pago_movil: 'Pago Móvil',
  transfermovil: 'Transfermóvil', enzona: 'EnZona', qvapay: 'QvaPay',
};
const GENERIC_KEYS = ['cash', 'card', 'bank_transfer', 'usdt', 'qr_simple'];

const t = (key) => i18n.t(key);
const methodLabel = (code) => (GENERIC_KEYS.includes(code) ? t(`paymentMethods.names.${code}`) : BRANDS[code] || code);
const methodsForCountry = (country) => EXCLUSIVE_METHODS[country] || [...GLOBAL_METHODS, ...(COUNTRY_METHODS[country] || [])];
const isEmpty = (pm) => !pm?.methods?.length && !pm?.other;

// Las que se envian a distancia: con ellas se podria pedir un adelanto.
const isRemote = (pm) => Boolean(pm.other) || pm.methods.some((m) => !['cash', 'card'].includes(m));

// Lo que ve el cliente. '' si el anuncio no las declara (o es gratis).
export const paymentMethodsHtml = (pm, { notice = true } = {}) => {
  if (isEmpty(pm)) return '';
  const names = [...pm.methods.map(methodLabel), ...(pm.other ? [pm.other] : [])];
  return `
    <div class="amenities-grid payment-methods">${names.map((n) => `<span class="amenity">${escapeHtml(n)}</span>`).join('')}</div>
    ${notice && isRemote(pm) ? `<p class="payment-methods-notice">${t('paymentMethods.payOnService')}</p>` : ''}`;
};

// Aviso en la reserva de un evento cuando el organizador quito una forma de pago.
// En los alojamientos lo da offerChangedNoticeHtml (utils/propertyServices.js).
export const eventPaymentChangedHtml = (booking) => (
  booking.offer_changed_at && ['pending_approval', 'approved'].includes(booking.status) ? `
    <div class="offer-changed-notice" role="status">
      <strong>${t('paymentMethods.changedTitle')}</strong>
      <p>${t('paymentMethods.changedBody')}</p>
    </div>` : '');

// ===== Formulario del dueno =====

export const paymentMethodsFormHtml = ({ event = false } = {}) => `
  <div class="form-section" id="payment-methods-section">
    <h2>${t('paymentMethods.formTitle')}</h2>
    <p class="field-hint">${t('paymentMethods.formHint')}${event ? ` ${t('paymentMethods.formFreeHint')}` : ''}</p>
    <fieldset class="payment-methods-form" id="payment-methods-options" aria-label="${t('paymentMethods.formTitle')}"></fieldset>
    <div class="form-group">
      <label for="payment-other">${t('paymentMethods.otherLabel')}</label>
      <input type="text" id="payment-other" maxlength="${OTHER_MAX}">
      <small class="field-hint">${t('paymentMethods.otherHint')}</small>
    </div>
  </div>`;

const readForm = () => ({
  methods: [...document.querySelectorAll('#payment-methods-options input:checked')].map((el) => el.value),
  other: document.getElementById('payment-other')?.value.trim() || '',
});

// Pinta las opciones del pais elegido y las repinta al cambiarlo. En un anuncio
// nuevo copia las del ultimo del mismo pais (`previousUrl` devuelve los del
// dueno en `previousKey`) mientras el no haya tocado nada.
export const bindPaymentMethodsForm = ({ countryId, initial = null, previousUrl = '', previousKey = '' }) => {
  const box = document.getElementById('payment-methods-options');
  const otherEl = document.getElementById('payment-other');
  const countryEl = document.getElementById(countryId);
  if (!box || !otherEl || !countryEl) return;
  let touched = Boolean(initial);
  let previous = [];

  const paint = (pm) => {
    if (!countryEl.value) {
      box.innerHTML = `<p class="field-hint">${t('paymentMethods.chooseCountry')}</p>`;
      return;
    }
    box.innerHTML = `<div class="checkbox-group">${methodsForCountry(countryEl.value).map((code) => `
      <label><input type="checkbox" name="payment_methods" value="${code}" ${pm.methods?.includes(code) ? 'checked' : ''}> ${escapeHtml(methodLabel(code))}</label>`).join('')}</div>`;
    otherEl.value = pm.other || '';
  };
  const refresh = () => {
    const last = touched ? null : previous.find((l) => l.location?.country === countryEl.value && !isEmpty(l.payment_methods));
    // Sin tocar y sin anuncio previo en este pais se empieza en blanco.
    paint(touched ? readForm() : last?.payment_methods || {});
  };

  paint(initial || {});
  box.addEventListener('change', () => { touched = true; });
  otherEl.addEventListener('input', () => { touched = true; });
  countryEl.addEventListener('change', refresh);

  if (previousUrl) {
    api.get(previousUrl).then((res) => {
      previous = [...(res.data?.[previousKey] || [])]
        .sort((a, b) => new Date(b.created_at) - new Date(a.created_at));
      if (!touched) refresh();
    }).catch(() => {}); // Solo es una comodidad: sin red se marcan a mano.
  }
};

// Lo marcado, o null si falta (y entonces lleva al dueno a la seccion).
export const readPaymentMethods = () => {
  const value = readForm();
  if (!isEmpty(value)) return value;
  document.getElementById('payment-methods-section')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  return null;
};
