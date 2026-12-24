import i18n from '../i18n.js';
import { escapeHtml } from './escape.js';
import { icon } from './icons.js';

// Boton de mostrar/ocultar contrasena, para colocar justo despues del <input>.
// La accion (togglePasswordVisibility) esta en app.js.
export function passwordToggleButton(inputId) {
  return `<button type="button" class="password-toggle-btn" data-action="togglePasswordVisibility" data-arg="${escapeHtml(inputId)}" aria-label="${escapeHtml(i18n.t('auth.showPassword'))}" tabindex="-1">${icon('eye')}</button>`;
}
