// Plantillas de mensajes para que el admin le escriba manualmente al turista
// (por WhatsApp o correo, vía wa.me / mailto:). No hay envío automático:
// esta función solo arma el texto pre-llenado.
//
// Tipos soportados:
//  - booking_received: recibimos la solicitud y está pendiente de aprobación
//  - booking_complete: reserva aprobada, con dirección y anfitrión
// El turista no paga nada a la plataforma: el alojamiento se paga al anfitrión.

const TEMPLATES = {
  booking_received: {
    es: ({ touristName, propertyName, checkIn, checkOut }) => ({
      subject: `Solicitud recibida - ${propertyName}`,
      body: `Hola ${touristName}, recibimos tu solicitud de reserva en ${propertyName} del ${checkIn} al ${checkOut}. `
        + `Está pendiente de aprobación y te avisaremos apenas sea confirmada. `
        + `El alojamiento se paga directamente al anfitrión.`,
    }),
    en: ({ touristName, propertyName, checkIn, checkOut }) => ({
      subject: `Request received - ${propertyName}`,
      body: `Hi ${touristName}, we received your booking request at ${propertyName} from ${checkIn} to ${checkOut}. `
        + `It is pending approval and we'll let you know as soon as it's confirmed. `
        + `You pay for the stay directly to the host.`,
    }),
    fr: ({ touristName, propertyName, checkIn, checkOut }) => ({
      subject: `Demande reçue - ${propertyName}`,
      body: `Bonjour ${touristName}, nous avons reçu votre demande de réservation à ${propertyName} du ${checkIn} au ${checkOut}. `
        + `Elle est en attente d'approbation et nous vous informerons dès sa confirmation. `
        + `Le séjour se paie directement à l'hôte.`,
    }),
  },

  booking_complete: {
    es: ({ touristName, propertyName, address, checkIn, checkOut, hostName, hostPhone }) => ({
      subject: `Reserva confirmada - ${propertyName}`,
      body: `Hola ${touristName}, tu reserva en ${propertyName} quedó confirmada. `
        + `Fechas: del ${checkIn} al ${checkOut}. Dirección: ${address || 'te la confirmamos en breve'}. `
        + (hostName ? `Tu anfitrión es ${hostName}${hostPhone ? ` (WhatsApp: ${hostPhone})` : ''}. ` : '')
        + `¡Buen viaje!`,
    }),
    en: ({ touristName, propertyName, address, checkIn, checkOut, hostName, hostPhone }) => ({
      subject: `Booking confirmed - ${propertyName}`,
      body: `Hi ${touristName}, your booking at ${propertyName} is confirmed. `
        + `Dates: ${checkIn} to ${checkOut}. Address: ${address || 'we will confirm it shortly'}. `
        + (hostName ? `Your host is ${hostName}${hostPhone ? ` (WhatsApp: ${hostPhone})` : ''}. ` : '')
        + `Have a great trip!`,
    }),
    fr: ({ touristName, propertyName, address, checkIn, checkOut, hostName, hostPhone }) => ({
      subject: `Réservation confirmée - ${propertyName}`,
      body: `Bonjour ${touristName}, votre réservation à ${propertyName} est confirmée. `
        + `Dates : du ${checkIn} au ${checkOut}. Adresse : ${address || 'nous vous la confirmerons bientôt'}. `
        + (hostName ? `Votre hôte est ${hostName}${hostPhone ? ` (WhatsApp : ${hostPhone})` : ''}. ` : '')
        + `Bon voyage !`,
    }),
  },
};

function buildTouristMessage(type, lang, data) {
  const group = TEMPLATES[type];
  if (!group) return null;
  const builder = group[lang] || group.es;
  return builder(data);
}

module.exports = { buildTouristMessage, TOURIST_MESSAGE_TYPES: Object.keys(TEMPLATES) };
