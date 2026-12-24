const Experience = require('../models/Experience');
const ExperienceBooking = require('../models/ExperienceBooking');
const { notifyUser } = require('./pushNotifications');
const { whatsappNumber } = require('./whatsapp');

// Piezas comunes de las reservas de eventos: plazas, cambios de estado y avisos.

// Avisos push, en el idioma de cada uno. Sin datos personales.
const PUSH = {
  new_request: {
    es: ['Nueva solicitud para tu evento', 'Tienes una solicitud nueva. Acéptala o recházala antes de que caduque.'],
    en: ['New request for your event', 'You have a new request. Accept or decline it before it expires.'],
    fr: ['Nouvelle demande pour votre événement', 'Vous avez une nouvelle demande. Acceptez-la ou refusez-la avant son expiration.'],
  },
  approved: {
    es: ['Reserva aceptada', 'El organizador aceptó tu solicitud. Ya puedes ver su contacto.'],
    en: ['Booking accepted', 'The organizer accepted your request. You can now see their contact details.'],
    fr: ['Réservation acceptée', 'L\'organisateur a accepté votre demande. Vous pouvez voir son contact.'],
  },
  rejected: {
    es: ['Solicitud rechazada', 'El organizador no aceptó tu solicitud. Puedes pedir plaza en otro evento.'],
    en: ['Request declined', 'The organizer did not accept your request. You can request another event.'],
    fr: ['Demande refusée', 'L\'organisateur n\'a pas accepté votre demande. Vous pouvez demander un autre événement.'],
  },
  full: {
    es: ['Evento sin plazas suficientes', 'Ya no quedan plazas para tu solicitud. Puedes ver el evento o apuntarte a la lista de espera.'],
    en: ['Not enough spots left', 'There are no spots left for your request. You can check the event or join the waitlist.'],
    fr: ['Plus assez de places', 'Il ne reste plus de places pour votre demande. Vous pouvez voir l\'événement ou rejoindre la liste d\'attente.'],
  },
  tourist_cancelled: {
    es: ['Reserva cancelada', 'Un cliente canceló su reserva en tu evento. Sus plazas vuelven a estar libres.'],
    en: ['Booking cancelled', 'A guest cancelled their booking for your event. Their spots are free again.'],
    fr: ['Réservation annulée', 'Un client a annulé sa réservation pour votre événement. Ses places sont de nouveau libres.'],
  },
  expired_tourist: {
    es: ['Solicitud caducada', 'El organizador no respondió a tiempo. Puedes pedir plaza de nuevo o elegir otro evento.'],
    en: ['Request expired', 'The organizer did not answer in time. You can request again or choose another event.'],
    fr: ['Demande expirée', 'L\'organisateur n\'a pas répondu à temps. Vous pouvez refaire une demande ou choisir un autre événement.'],
  },
  expired_organizer: {
    es: ['Solicitud caducada', 'Una solicitud para tu evento caducó sin respuesta. Responde a tiempo para no perder clientes.'],
    en: ['Request expired', 'A request for your event expired without an answer. Reply in time so you do not lose guests.'],
    fr: ['Demande expirée', 'Une demande pour votre événement a expiré sans réponse. Répondez à temps pour ne pas perdre de clients.'],
  },
  upcoming: {
    es: ['Tu evento se acerca', '¿Sigues yendo? Si ya no vas, cancela gratis desde tus reservas para liberar tu plaza.'],
    en: ['Your event is coming up', 'Still going? If not, cancel for free from your bookings to free your spot.'],
    fr: ['Votre événement approche', 'Vous venez toujours ? Sinon, annulez gratuitement depuis vos réservations pour libérer votre place.'],
  },
  waitlist: {
    es: ['¡Se liberó tu plaza!', 'La tienes apartada por poco tiempo (2 h como máximo). Confírmala antes de que pase al siguiente.'],
    en: ['A spot opened up for you!', 'It is held for a short time (2 h at most). Confirm it before it goes to the next person.'],
    fr: ['Une place s\'est libérée !', 'Elle vous est réservée peu de temps (2 h maximum). Confirmez-la avant qu\'elle ne passe au suivant.'],
  },
};
function pushToExperienceUser(userId, kind, url) {
  const messages = Object.fromEntries(
    Object.entries(PUSH[kind]).map(([lang, [title, body]]) => [lang, { title, body }]),
  );
  notifyUser(userId, { messages, url });
}

// Ocupa plazas solo si caben (atomico: evita sobrevender). Devuelve si pudo.
async function takeSpots(tenantId, experienceId, spots) {
  const result = await Experience.updateOne(
    {
      _id: experienceId,
      tenant_id: tenantId,
      $expr: { $lte: [{ $add: ['$current_participants', spots] }, '$max_participants'] },
    },
    { $inc: { current_participants: spots } },
  );
  return result.modifiedCount === 1;
}

const releaseSpots = (tenantId, experienceId, spots) => Experience.updateOne(
  { _id: experienceId, tenant_id: tenantId },
  { $inc: { current_participants: -spots } },
);

// Las reservas anteriores a este campo ocupaban plaza desde que se creaban.
const holdsSpots = (booking) => booking.holds_spots !== false;

// Cambio de estado atomico: solo si la reserva sigue en el estado esperado.
async function transitionExperienceBooking(id, fromStatus, set, changedBy) {
  const result = await ExperienceBooking.updateOne(
    // Con un caso «no vino» abierto solo lo mueve utils/noShow.js.
    { _id: id, status: fromStatus, 'no_show.state': { $nin: ['open', 'disputed'] } },
    {
      $set: set,
      $push: { status_history: { status: set.status, changed_at: new Date(), changed_by: String(changedBy) } },
    },
  );
  return result.modifiedCount === 1;
}

// El contacto de la otra parte se da solo con la reserva aceptada (igual que en
// alojamientos): evita que se salten la plataforma.
const CONTACT_STATUSES = ['approved', 'completed'];

function withoutTouristContact(booking) {
  const data = booking.toObject();
  delete data.admin_notes;
  if (CONTACT_STATUSES.includes(data.status)) return data;
  if (data.tourist_data) {
    delete data.tourist_data.email;
    delete data.tourist_data.phone;
  }
  if (data.tourist_id?._id) delete data.tourist_id.email;
  return data;
}

// Lo que ve el cliente: el correo y el WhatsApp del organizador, ya aceptada.
// Requiere organizer_id con 'name email phone phone_whatsapp whatsapp_phone'.
function withOrganizerContact(booking) {
  const data = booking.toObject();
  delete data.admin_notes;
  delete data.organizer_notes;
  const organizer = data.organizer_id;
  if (organizer?._id) {
    data.organizer_id = { _id: organizer._id, name: organizer.name };
    if (CONTACT_STATUSES.includes(data.status)) {
      data.organizer_id.email = organizer.email;
      data.organizer_id.whatsapp = whatsappNumber(organizer);
    }
  }
  return data;
}
const ORGANIZER_CONTACT_FIELDS = 'name email phone phone_whatsapp whatsapp_phone';

module.exports = {
  withoutTouristContact, withOrganizerContact, ORGANIZER_CONTACT_FIELDS,
  pushToExperienceUser, takeSpots, releaseSpots, holdsSpots, transitionExperienceBooking,
};
