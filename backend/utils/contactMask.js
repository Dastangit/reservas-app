// Tapa telefonos, correos, enlaces y usuarios de redes en los mensajes del chat
// mientras no haya una reserva confirmada. No pretende ser infalible (siempre se
// puede escribir un numero con letras): para eso esta el boton de reportar.
const HIDDEN = '•••';

const LINK = /\b(?:https?:\/\/|www\.)\S+/gi;
const DOMAIN = /\b(?:[a-z0-9-]+\.)+(?:(?:com|net|org|info|app|link|online|site|shop|store|biz|eu|cu|mx|ly|io|gl)\b(?:\/\S*)?|(?:me|es|fr|co|be|gg)\/\S+)/gi;
const EMAIL = /[\w.+-]+\s?(?:@|[([]\s?(?:at|arroba)\s?[)\]]|\s(?:arroba|arobase)\s)\s?[\w-]+(?:\s?(?:\.|\s(?:punto|dot|point)\s)\s?[a-z]{2,})*/gi;
const HANDLE = /(^|[\s(:,])@[\w.]{3,}/g;
const NUMBER = /\+?\(?\d(?:[\s().\-–_]{0,3}\d){6,}/g;

const DATE = /\b(?:20\d{2}[-/. ](?:0?[1-9]|1[0-2])[-/. ](?:0?[1-9]|[12]\d|3[01])|(?:0?[1-9]|[12]\d|3[01])[-/. ](?:0?[1-9]|1[0-2])[-/. ]20\d{2})\b/g;
const CURRENCY = /^\s?(?:[$€£]|[A-Z]{3,4}\b)/;
const CURRENCY_BEFORE = /(?:[$€£]|\b[A-Z]{3})\s?$/;
const GROUPED = /^\d{1,3}(?:[., ]\d{3})+$/;

const digits = (text) => text.replace(/\D/g, '').length;

function maskNumber(match, offset, whole) {
  // Fechas («2026-07-10», «10/07/2026 - 12/07/2026») y precios («1.500.000 COP»).
  if (digits(match.replace(DATE, '')) < 7) return match;
  const isPrice = GROUPED.test(match)
    && (CURRENCY.test(whole.slice(offset + match.length)) || CURRENCY_BEFORE.test(whole.slice(0, offset)));
  return isPrice ? match : HIDDEN;
}

// Devuelve { text, masked }. NFKC: los digitos de ancho completo cuentan igual.
function maskContacts(original) {
  const source = String(original || '').normalize('NFKC');
  const text = source
    .replace(LINK, HIDDEN)
    .replace(EMAIL, HIDDEN)
    .replace(DOMAIN, HIDDEN)
    .replace(HANDLE, `$1${HIDDEN}`)
    .replace(NUMBER, maskNumber);
  return text === source ? { text: original, masked: false } : { text, masked: true };
}

module.exports = { maskContacts, HIDDEN };
