import api from '../api.js';
import i18n from '../i18n.js';
import { escapeHtml } from './escape.js';
import { sanitizePhone, validateInternationalPhone } from './validators.js';

// El telefono de la cuenta es obligatorio: es la via del admin para contactar
// a anfitriones, organizadores y turistas. Las cuentas antiguas sin telefono
// se mandan a su perfil para agregarlo.
export const profilePathFor = (role) => (role === 'host' ? '/host/profile' : '/profile');

export const phoneRequiredPath = (role) => `${profilePathFor(role)}?phone=required`;

// Con anfitriones y organizadores no se hacen llamadas: todo va por WhatsApp,
// asi que necesitan un numero con WhatsApp (el telefono marcado o uno aparte).
// Mismo criterio que backend/utils/whatsapp.js.
export const WHATSAPP_ROLES = ['host', 'organizer'];
const hasWhatsapp = (user) => Boolean(user?.whatsapp_phone || (user?.phone_whatsapp && user?.phone));
export const needsWhatsapp = (user) => WHATSAPP_ROLES.includes(user?.role) && !hasWhatsapp(user);

// Datos de la cuenta desde el servidor (la sesion guardada no trae el telefono).
export async function fetchProfile() {
  try {
    const response = await api.get('/users/profile');
    return response.data || null;
  } catch {
    return null;
  }
}

// Aviso para cuentas sin telefono o (anfitrion/organizador) sin WhatsApp.
// Con `withLink` enlaza al perfil (desde otras paginas).
export const contactRequiredNotice = (user, { withLink = false } = {}) => {
  const key = !user?.phone ? 'profile.phoneRequiredNotice' : 'profile.whatsappRequiredNotice';
  const link = withLink
    ? ` <a href="${phoneRequiredPath(user?.role)}" data-link>${i18n.t(!user?.phone ? 'profile.addPhone' : 'profile.addWhatsapp')}</a>`
    : '';
  return `<div class="phone-required-notice" role="alert">${i18n.t(key)}${link}</div>`;
};

export const needsContact = (user) => (user?.role !== 'admin' && !user?.phone) || needsWhatsapp(user);

// El correo se pide siempre y solo es opcional con un telefono de Cuba (mismo
// criterio que emailMissing en backend/utils/accountContact.js). Los textos no
// nombran el pais: el aviso de que puede quedar vacio sale al escribir el numero.
// Acepta el numero sin + o con 00, como el login.
export const isCubanPhone = (phone) => /^(\+|00)?53\d/.test(sanitizePhone(phone));

export const emailFieldHtml = ({ id = 'email', placeholder = '' } = {}) => `
  <div class="form-group">
    <label for="${id}">${i18n.t('auth.email')}</label>
    <input type="email" id="${id}" required autocomplete="email" placeholder="${escapeHtml(placeholder)}">
    <small class="field-hint" id="${id}-optional" aria-live="polite" hidden>${i18n.t('auth.emailOptionalHint')}</small>
  </div>
`;

export function initEmailField({ id = 'email', phoneId = 'phone' } = {}) {
  const email = document.getElementById(id);
  const phone = document.getElementById(phoneId);
  if (!email || !phone) return;
  const hint = document.getElementById(`${id}-optional`);
  const update = () => {
    const optional = isCubanPhone(phone.value);
    email.required = !optional;
    if (hint) hint.hidden = !optional;
  };
  phone.addEventListener('input', update);
  phone.addEventListener('change', update);
  update();
}

// Telefono + «tiene WhatsApp» + numero de WhatsApp aparte. El campo aparte
// solo aparece a anfitriones y organizadores cuando el telefono no tiene
// WhatsApp, y entonces es obligatorio. initContactFields() lo muestra u oculta.
export const contactFieldsHtml = ({ phone = '', phoneWhatsapp = true, whatsappPhone = '', required = true, autofocus = false, label } = {}) => {
  const t = (key) => i18n.t(key);
  return `
    <div class="form-group">
      <label for="phone">${label || t('auth.phone')}</label>
      <input type="tel" id="phone" value="${escapeHtml(phone)}" ${required ? 'required' : ''} autocomplete="tel" placeholder="${t('auth.phonePlaceholder')}" ${autofocus ? 'autofocus' : ''}>
      <small class="field-hint">${t('auth.phoneHint')}</small>
      <div class="checkbox-group">
        <label><input type="checkbox" id="phone-whatsapp" ${phoneWhatsapp ? 'checked' : ''}> ${t('auth.phoneWhatsapp')}</label>
      </div>
      <small class="field-hint" id="whatsapp-role-note" hidden>${t('auth.whatsappRoleNote')}</small>
    </div>
    <div class="form-group" id="whatsapp-group" hidden>
      <label for="whatsapp">${t('auth.whatsappNumber')}</label>
      <input type="tel" id="whatsapp" value="${escapeHtml(whatsappPhone)}" autocomplete="tel" placeholder="${t('auth.phonePlaceholder')}">
      <small class="field-hint">${t('auth.whatsappNumberHint')}</small>
    </div>
  `;
};

const whatsappFieldShown = () => !document.getElementById('whatsapp-group')?.hidden;

// getRole: funcion que devuelve el rol actual (en el registro cambia con el select).
export function initContactFields(getRole, roleSelect = null) {
  const checkbox = document.getElementById('phone-whatsapp');
  const group = document.getElementById('whatsapp-group');
  const note = document.getElementById('whatsapp-role-note');
  const input = document.getElementById('whatsapp');
  if (!checkbox || !group || !input) return;
  const update = () => {
    const needs = WHATSAPP_ROLES.includes(getRole());
    group.hidden = !needs || checkbox.checked;
    input.required = !group.hidden;
    if (note) note.hidden = !needs;
  };
  checkbox.addEventListener('change', update);
  roleSelect?.addEventListener('change', update);
  update();
}

// Lee los campos. Devuelve { error } con el campo a enfocar si algo falla.
export function readContactFields({ phoneOptional = false } = {}) {
  const phone = sanitizePhone(document.getElementById('phone')?.value?.trim());
  const phoneWhatsapp = document.getElementById('phone-whatsapp')?.checked === true;
  const separate = whatsappFieldShown();
  const whatsappPhone = separate ? sanitizePhone(document.getElementById('whatsapp')?.value?.trim()) : '';

  if ((phone || !phoneOptional) && !validateInternationalPhone(phone)) {
    return { error: i18n.t('auth.phoneInvalid'), field: 'phone' };
  }
  if (separate && !validateInternationalPhone(whatsappPhone)) {
    return { error: i18n.t(whatsappPhone ? 'auth.phoneInvalid' : 'auth.whatsappRequired'), field: 'whatsapp' };
  }
  // Si el telefono tiene WhatsApp, el numero aparte sobra y se borra.
  return { data: { phone, phone_whatsapp: phoneWhatsapp, whatsapp_phone: whatsappPhone } };
}
