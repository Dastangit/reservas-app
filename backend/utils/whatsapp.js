// Utilidades de WhatsApp. Por ahora solo generamos links wa.me con un mensaje
// prellenado: el admin hace click y se abre WhatsApp con el texto listo para
// enviar (no requiere WhatsApp Business API ni credenciales).

const buildWhatsAppLink = (phone, message) => {
  if (!phone) return null;
  const cleanPhone = String(phone).replace(/\D/g, '');
  return `https://wa.me/${cleanPhone}?text=${encodeURIComponent(message)}`;
};

// Numero con WhatsApp de un usuario: el campo propio o el telefono si marco
// que tiene WhatsApp.
const whatsappNumber = (user) => user?.whatsapp_phone || (user?.phone_whatsapp ? user.phone : null) || null;

// Con anfitriones y organizadores no se hacen llamadas: todo va por WhatsApp,
// asi que deben tener un numero con WhatsApp (el telefono marcado o uno aparte).
const WHATSAPP_ROLES = ['host', 'organizer'];
const needsWhatsapp = (user) => WHATSAPP_ROLES.includes(user?.role) && !whatsappNumber(user);

const WHATSAPP_REQUIRED_ERROR = 'A WhatsApp number is required: mark your phone as WhatsApp or add one';

module.exports = { buildWhatsAppLink, whatsappNumber, WHATSAPP_ROLES, needsWhatsapp, WHATSAPP_REQUIRED_ERROR };
