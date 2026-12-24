import i18n from '../i18n.js';
import { escapeHtml } from './escape.js';

// Desglose de lo que paga el turista: reservar es gratis (nada a Elysio) y la
// estancia se le paga al anfitrion. Mismos rotulos en la ficha y el formulario,
// para que nunca parezca que se paga algo online.
// Los ids stay-detail / total-amount permiten actualizarlo al cambiar fechas.
export function paymentSplitHtml({ stayAmount = '', stayDetail = '' } = {}) {
  const t = (key) => i18n.t(key);
  return `
    <div class="payment-split">
      <div class="payment-split-row now">
        <span><strong>${t('booking.bookFreeLabel')}</strong><small>${t('booking.bookFreeHint')}</small></span>
        <b>${t('booking.free')}</b>
      </div>
      <div class="payment-split-row">
        <span><strong>${t('booking.payAtStayLabel')}</strong><small id="stay-detail">${escapeHtml(stayDetail)}</small></span>
        <b id="total-amount">${escapeHtml(stayAmount)}</b>
      </div>
    </div>`;
}
