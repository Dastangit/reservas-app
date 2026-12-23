// Vercel Routing Middleware — Markdown Negotiation for AI agents + dynamic sitemap
// 1) Serves a markdown version of key public pages (static + dynamic, in en/es/fr)
//    when Accept: text/markdown is requested, OR when the request comes from a known
//    AI/agent crawler User-Agent (most of these do not execute JavaScript, so
//    without this they would see an empty SPA shell). Browsers keep receiving
//    the normal SPA HTML in all cases. See RFC/Cloudflare "Markdown for Agents".
// 2) Serves /sitemap.xml generated on the fly from live property/experience
//    data plus the localized (/es, /fr) variants of every static page.
// 3) Adds x-elysio-proxy = PROXY_SECRET to every /api request, so the backend
//    trusts x-forwarded-for and sees the user's real IP (backend/utils/clientIp.js).
// 4) Real 404s: routes that app.js does not know, and /property/:id or
//    /experiences/:id that the API does not find, get status 404 with the SPA
//    shell as body (the SPA then shows its own 404 or "not found" page).

// APP_SHELL, ROUTES and SECURITY_HEADERS come from app.html, js/app.js and
// vercel.json; regenerate with node scripts/prerender.mjs (CI checks it).
import { APP_SHELL, ROUTES, SECURITY_HEADERS } from './prerendered/shell.js';

export const config = {
  matcher: [
    '/api/:path*',
    '/sitemap.xml',
    // Every page path (same pattern as the app.html rewrite in vercel.json).
    '/((?!api/)(?!.*\\..*).*)',
  ],
};

const SITE = 'https://reservas-app-blue.vercel.app';
const API_BASE = 'https://reservas.179-66-134-238.sslip.io/api';

// Known AI/agent crawlers that generally do NOT execute JavaScript.
// These get markdown even without an explicit Accept: text/markdown header.
const BOT_UA_PATTERN = /GPTBot|ChatGPT-User|OAI-SearchBot|ClaudeBot|Claude-User|Claude-SearchBot|anthropic-ai|PerplexityBot|Perplexity-User|Google-Extended|CCBot|Diffbot|YouBot|Applebot-Extended/i;

// ---- URL <-> locale helpers (standalone: this file runs on Vercel Edge Runtime,
// which has no localStorage, so it cannot import frontend/js/i18n.js) ----

function getLocaleFromPath(pathname) {
  const seg = pathname.split('/')[1];
  return ['es', 'fr'].includes(seg) ? seg : 'en';
}

function stripLocaleFromPath(pathname) {
  const parts = pathname.split('/');
  if (['es', 'fr'].includes(parts[1])) {
    const rest = '/' + parts.slice(2).join('/');
    return rest.length > 1 ? rest.replace(/\/$/, '') : '/';
  }
  return pathname;
}

// ---- Static markdown content, per locale ----

const LOCALE_MD = {
  en: {
    HOME: `# Elysio Experiences

Vacation rentals and experiences around the world.

## What this platform does

Elysio Experiences is a booking platform that connects travelers with local hosts who offer vacation rentals in many countries. Its Experiences section gathers local events and activities of every kind: parties, concerts, restaurants, cultural events, tours and classes.

- The team approves every host account and reviews every listing before it goes live.
- To book, the tourist pays a 7 USD fee with QvaPay or PayPal. The rest of the stay is paid to the host at the property.

## Key links

- Search properties: ${SITE}/search
- Experiences: ${SITE}/experiences
- How it works: ${SITE}/how-it-works
- FAQ: ${SITE}/faq
- API catalog (for agents): ${SITE}/.well-known/api-catalog

## Contact / support

- Email: elysio.support@gmail.com
- WhatsApp: +1 6055003653
`,
    HOW_IT_WORKS: `# How It Works — Elysio Experiences

## For tourists

1. **Search stays** — Browse reviewed stays around the world. Filter by location, price, guests and amenities. No login required to search. Before booking, you see the neighborhood and an approximate area on the map.
2. **Book and pay the fee** — Choose dates and number of guests, accept what the stay offers and pay a 7 USD booking fee with QvaPay or PayPal. The payment is confirmed in minutes. The rest is paid directly at the property.
3. **Admin approval** — The team reviews the booking, usually in less than 24 hours, and lets the tourist know by WhatsApp or email. The status is also shown in My bookings.
4. **Enjoy your stay** — Once the booking is approved, the tourist gets the exact address, the host's contact and the check-in details. After the stay, guest and host leave blind reviews.

## For hosts

1. **Register as host** — Create an account and choose "List my property". The team reviews and approves host accounts.
2. **Publish your property** — Add photos, description, prices, availability and location, and answer item by item what the stay offers, including what it does not offer.
3. **Get approved** — The team reviews the listing before it becomes visible to tourists. Listing a property is free.
4. **Receive bookings** — After admin approval, the host gets the guest's contact to coordinate check-in. The guest pays the stay directly at the property.

## What the stay offers

Each booking saves what the listing offered at booking time. If the listing changes later, what the tourist saw when booking prevails. Changes that make the offer worse go to admin review.

## Payment process

- A 7 USD booking fee, paid with QvaPay (card or balance) or PayPal (manual transfer), secures the reservation. The payment is confirmed in minutes.
- The remaining balance is paid in cash directly at the property, either in full on arrival or day by day. That money goes to the host and never passes through the platform.

## Cancellation policy

The 7 USD fee is not refunded if the tourist cancels or the booking is rejected for not meeting the requirements. Exception: if the problem is the platform's fault (for example, a system error or a duplicate charge), the refund is coordinated with the tourist. Once a booking is approved, cancellation terms are between the tourist and the host.

## Support

- Email: elysio.support@gmail.com
- WhatsApp: +1 6055003653
`,
    FAQ: `# Frequently Asked Questions — Elysio Experiences

## How does the booking process work?
Search properties without logging in, book by paying a 7 USD fee with QvaPay or PayPal, wait for admin approval (usually less than 24 hours, notified by WhatsApp or email), then pay the rest directly at the property.

## What happens if my booking is rejected?
You are notified by WhatsApp or email with the reason, if one is given, and you can see it in My bookings. If the rejection is due to a platform error, the refund of the 7 USD fee is coordinated with you; otherwise the fee covers processing and reviewing the booking.

## Can I cancel my booking? Do I get a refund?
You can cancel before admin approval. The 7 USD fee is refunded only if the problem is the platform's fault (for example, a system error or a duplicate charge). After approval, cancellation terms are between you and the host.

## How do I pay?
The 7 USD fee is paid with QvaPay (card or balance) or PayPal (manual transfer, no PayPal account needed), and the payment is confirmed in minutes. The rest of the stay is paid directly to the host at the property.

## How do I become a host?
Register and choose "List my property", get approved by the admin team, then publish your property with photos, description, prices, availability, location and what the stay offers. There is no fee to list a property: the 7 USD fee is paid by the tourist.

## Is it safe to use Elysio Experiences?
Host accounts and listings are reviewed by the admin team before going live. The exact address is shared only after the booking is approved, each booking keeps what the stay offered at booking time, and reviews are blind so both sides can be honest. Passwords are hashed with bcrypt and data travels over HTTPS.

## How do I contact support?
- Email: elysio.support@gmail.com
- WhatsApp: +1 6055003653
- Feedback form: ${SITE}/feedback

## What happens with my personal data?
Name, email, phone and booking information are collected. Contact data is shared with the host only after the booking is approved, and payment data with the payment processor. Read the full privacy policy: ${SITE}/privacy
`,
    SEARCH: `# Search Properties — Elysio Experiences

Browse reviewed vacation rentals around the world. No login required to search. Listings show the neighborhood and an approximate area; the exact address is shared after the booking is approved.

## Filters available

Location, price range, number of guests, and amenities.

## Machine-readable data

For a structured, real-time list of properties, use the public read-only API instead of scraping this page:

- \`GET ${SITE}/api/properties\`
- API catalog: ${SITE}/.well-known/api-catalog

## Related pages

- Home: ${SITE}/
- How it works: ${SITE}/how-it-works
- FAQ: ${SITE}/faq
`,
    EXPERIENCES: `# Experiences — Elysio Experiences

Local events and activities around the world: parties, concerts, restaurants, cultural events, tours and classes, posted by local organizers reviewed by the team. Each organizer sets prices in their own currency, and they may vary by audience (local/tourist).

## Machine-readable data

For a structured, real-time list of experiences, use the public read-only API instead of scraping this page:

- \`GET ${SITE}/api/experiences\`
- API catalog: ${SITE}/.well-known/api-catalog

## Related pages

- Home: ${SITE}/
- How it works: ${SITE}/how-it-works
- FAQ: ${SITE}/faq
`,
  },

  es: {
    HOME: `# Elysio Experiences

Alquileres vacacionales y experiencias en todo el mundo.

## Qué hace esta plataforma

Elysio Experiences es una plataforma de reservas que conecta a viajeros con anfitriones locales que ofrecen alquileres vacacionales en distintos países. Su sección Experiencias reúne eventos y actividades locales de todo tipo: fiestas, conciertos, restaurantes, eventos culturales, excursiones y clases.

- El equipo aprueba cada cuenta de anfitrión y revisa cada alojamiento antes de publicarlo.
- Para reservar, el turista paga una tarifa de 7 USD con QvaPay o PayPal. El resto de la estadía se le paga al anfitrión en el alojamiento.

## Enlaces clave

- Buscar alojamientos: ${SITE}/es/search
- Experiencias: ${SITE}/es/experiences
- Cómo funciona: ${SITE}/es/how-it-works
- Preguntas frecuentes: ${SITE}/es/faq
- Catálogo de API (para agentes): ${SITE}/.well-known/api-catalog

## Contacto / soporte

- Correo: elysio.support@gmail.com
- WhatsApp: +1 6055003653
`,
    HOW_IT_WORKS: `# Cómo funciona — Elysio Experiences

## Para turistas

1. **Busca alojamientos** — Explora alojamientos revisados en todo el mundo. Filtra por ubicación, precio, huéspedes y comodidades. No hace falta iniciar sesión para buscar. Antes de reservar ves el barrio y una zona aproximada en el mapa.
2. **Reserva y paga la tarifa** — Elige fechas y número de huéspedes, acepta lo que ofrece el alojamiento y paga una tarifa de reserva de 7 USD con QvaPay o PayPal. El pago se confirma en minutos. El resto se paga directamente en el alojamiento.
3. **Aprobación del admin** — El equipo revisa la reserva, normalmente en menos de 24 horas, y te avisa por WhatsApp o correo. También puedes ver el estado en Mis reservas.
4. **Disfruta tu estadía** — Cuando se aprueba la reserva, recibes la dirección exacta, el contacto del anfitrión y los detalles del check-in. Después de la estadía, huésped y anfitrión se dejan reseñas a ciegas.

## Para anfitriones

1. **Regístrate como anfitrión** — Crea una cuenta y elige "Publicar mi alojamiento". El equipo revisa y aprueba las cuentas de anfitrión.
2. **Publica tu alojamiento** — Agrega fotos, descripción, precios, disponibilidad y ubicación, y responde punto por punto qué ofrece el alojamiento, también lo que no ofrece.
3. **Obtén la aprobación** — El equipo revisa el anuncio antes de que sea visible para los turistas. Publicar es gratis.
4. **Recibe reservas** — Tras la aprobación del admin, recibes el contacto del huésped para coordinar el check-in. El huésped paga la estadía directamente en el alojamiento.

## Lo que ofrece el alojamiento

Cada reserva guarda lo que ofrecía el anuncio en el momento de reservar. Si el anuncio cambia después, vale lo que vio el turista al reservar. Los cambios que empeoran la oferta pasan por revisión del admin.

## Proceso de pago

- Una tarifa de reserva de 7 USD, pagada con QvaPay (tarjeta o saldo) o PayPal (transferencia manual), asegura la reserva. El pago se confirma en minutos.
- El saldo restante se paga en efectivo directamente en el alojamiento, completo al llegar o día a día. Ese dinero va al anfitrión y no pasa por la plataforma.

## Política de cancelación

La tarifa de 7 USD no se devuelve si el turista cancela o si la reserva se rechaza por no cumplir los requisitos. Excepción: si el problema es de la plataforma (por ejemplo, un error del sistema o un cobro duplicado), se coordina el reembolso con el turista. Una vez aprobada la reserva, los términos de cancelación son entre el turista y el anfitrión.

## Soporte

- Correo: elysio.support@gmail.com
- WhatsApp: +1 6055003653
`,
    FAQ: `# Preguntas frecuentes — Elysio Experiences

## ¿Cómo funciona el proceso de reserva?
Busca alojamientos sin iniciar sesión, reserva pagando una tarifa de 7 USD con QvaPay o PayPal, espera la aprobación del admin (normalmente en menos de 24 horas; te avisamos por WhatsApp o correo) y después paga el resto directamente en el alojamiento.

## ¿Qué pasa si rechazan mi reserva?
Te avisamos por WhatsApp o correo con el motivo, si se indica, y también lo ves en Mis reservas. Si el rechazo se debe a un error de la plataforma, coordinamos contigo el reembolso de la tarifa de 7 USD; en los demás casos, la tarifa cubre el servicio de procesar y revisar tu reserva.

## ¿Puedo cancelar mi reserva? ¿Me devuelven el dinero?
Puedes cancelar antes de que el admin apruebe la reserva. La tarifa de 7 USD solo se devuelve si el problema es de la plataforma (por ejemplo, un error del sistema o un cobro duplicado). Después de la aprobación, los términos de cancelación son entre tú y el anfitrión.

## ¿Cómo pago?
La tarifa de 7 USD se paga con QvaPay (tarjeta o saldo) o PayPal (transferencia manual, sin necesidad de cuenta de PayPal), y el pago se confirma en minutos. El resto de la estadía se le paga directamente al anfitrión en el alojamiento.

## ¿Cómo me convierto en anfitrión?
Regístrate y elige "Publicar mi alojamiento", espera la aprobación del equipo y publica tu alojamiento con fotos, descripción, precios, disponibilidad, ubicación y lo que ofrece. Publicar no cuesta nada: la tarifa de 7 USD la paga el turista.

## ¿Es seguro usar Elysio Experiences?
El equipo revisa las cuentas de anfitrión y los anuncios antes de publicarlos. La dirección exacta solo se comparte cuando se aprueba la reserva, cada reserva guarda lo que ofrecía el alojamiento al reservar y las reseñas son a ciegas para que ambas partes opinen con sinceridad. Las contraseñas se guardan cifradas con bcrypt y los datos viajan por HTTPS.

## ¿Cómo contacto con soporte?
- Correo: elysio.support@gmail.com
- WhatsApp: +1 6055003653
- Formulario de comentarios: ${SITE}/feedback

## ¿Qué pasa con mis datos personales?
Se recopilan nombre, correo, teléfono e información de la reserva. Los datos de contacto se comparten con el anfitrión solo cuando se aprueba la reserva, y los del pago con el procesador de pagos. Lee la política de privacidad completa: ${SITE}/es/privacy
`,
    SEARCH: `# Buscar alojamientos — Elysio Experiences

Explora alquileres vacacionales revisados en todo el mundo. No hace falta iniciar sesión para buscar. Los anuncios muestran el barrio y una zona aproximada; la dirección exacta se comparte cuando se aprueba la reserva.

## Filtros disponibles

Ubicación, rango de precio, número de huéspedes y comodidades.

## Datos legibles por máquina

Para obtener una lista estructurada y en tiempo real de alojamientos, usa la API pública de solo lectura en lugar de extraer los datos de esta página:

- \`GET ${SITE}/api/properties\`
- Catálogo de API: ${SITE}/.well-known/api-catalog

## Páginas relacionadas

- Inicio: ${SITE}/es
- Cómo funciona: ${SITE}/es/how-it-works
- Preguntas frecuentes: ${SITE}/es/faq
`,
    EXPERIENCES: `# Experiencias — Elysio Experiences

Eventos y actividades locales en todo el mundo: fiestas, conciertos, restaurantes, eventos culturales, excursiones y clases, publicados por organizadores locales que revisa el equipo. Cada organizador fija los precios en su moneda, y pueden variar según el público (local o turista).

## Datos legibles por máquina

Para obtener una lista estructurada y en tiempo real de experiencias, usa la API pública de solo lectura en lugar de extraer los datos de esta página:

- \`GET ${SITE}/api/experiences\`
- Catálogo de API: ${SITE}/.well-known/api-catalog

## Páginas relacionadas

- Inicio: ${SITE}/es
- Cómo funciona: ${SITE}/es/how-it-works
- Preguntas frecuentes: ${SITE}/es/faq
`,
  },

  fr: {
    HOME: `# Elysio Experiences

Locations de vacances et expériences dans le monde entier.

## Ce que fait cette plateforme

Elysio Experiences est une plateforme de réservation qui met en relation des voyageurs avec des hôtes locaux proposant des locations de vacances dans de nombreux pays. Sa section Expériences réunit des événements et activités locaux de toute sorte : fêtes, concerts, restaurants, événements culturels, excursions et cours.

- L'équipe approuve chaque compte d'hôte et vérifie chaque logement avant sa mise en ligne.
- Pour réserver, le voyageur paie des frais de 7 USD par QvaPay ou PayPal. Le reste du séjour est réglé à l'hôte sur place.

## Liens clés

- Rechercher des logements : ${SITE}/fr/search
- Expériences : ${SITE}/fr/experiences
- Comment ça marche : ${SITE}/fr/how-it-works
- FAQ : ${SITE}/fr/faq
- Catalogue API (pour agents) : ${SITE}/.well-known/api-catalog

## Contact / support

- Email : elysio.support@gmail.com
- WhatsApp : +1 6055003653
`,
    HOW_IT_WORKS: `# Comment ça marche — Elysio Experiences

## Pour les voyageurs

1. **Rechercher un logement** — Parcourez des logements vérifiés dans le monde entier. Filtrez par lieu, prix, nombre de voyageurs et équipements. Aucune connexion requise pour rechercher. Avant de réserver, vous voyez le quartier et une zone approximative sur la carte.
2. **Réserver et payer les frais** — Choisissez les dates et le nombre de voyageurs, acceptez ce que propose le logement et payez des frais de réservation de 7 USD par QvaPay ou PayPal. Le paiement est confirmé en quelques minutes. Le reste est réglé directement sur place.
3. **Approbation de l'administrateur** — L'équipe examine la réservation, généralement en moins de 24 heures, et prévient le voyageur par WhatsApp ou email. Le statut est aussi visible dans Mes réservations.
4. **Profitez de votre séjour** — Une fois la réservation approuvée, le voyageur reçoit l'adresse exacte, le contact de l'hôte et les détails d'arrivée. Après le séjour, voyageur et hôte se laissent des avis à l'aveugle.

## Pour les hôtes

1. **S'inscrire comme hôte** — Créez un compte et choisissez "Publier ma propriété". L'équipe examine et approuve les comptes d'hôte.
2. **Publier votre logement** — Ajoutez photos, description, tarifs, disponibilités et emplacement, et indiquez point par point ce que propose le logement, y compris ce qu'il ne propose pas.
3. **Obtenir l'approbation** — L'équipe examine l'annonce avant qu'elle ne soit visible pour les voyageurs. La publication est gratuite.
4. **Recevoir des réservations** — Après approbation de l'administrateur, l'hôte reçoit le contact du voyageur pour organiser l'arrivée. Le voyageur règle le séjour directement sur place.

## Ce que propose le logement

Chaque réservation enregistre ce que proposait l'annonce au moment de réserver. Si l'annonce change ensuite, c'est ce que le voyageur a vu en réservant qui compte. Les changements qui dégradent l'offre passent par une vérification de l'administrateur.

## Processus de paiement

- Des frais de réservation de 7 USD, payés par QvaPay (carte ou solde) ou PayPal (virement manuel), sécurisent la réservation. Le paiement est confirmé en quelques minutes.
- Le solde est réglé en espèces directement sur place, en une fois à l'arrivée ou jour après jour. Cet argent va à l'hôte et ne passe pas par la plateforme.

## Politique d'annulation

Les frais de 7 USD ne sont pas remboursés si le voyageur annule ou si la réservation est rejetée pour non-respect des conditions. Exception : si le problème vient de la plateforme (par exemple une erreur du système ou un double paiement), le remboursement est organisé avec le voyageur. Une fois la réservation approuvée, les conditions d'annulation sont convenues entre le voyageur et l'hôte.

## Support

- Email : elysio.support@gmail.com
- WhatsApp : +1 6055003653
`,
    FAQ: `# Questions fréquentes — Elysio Experiences

## Comment fonctionne le processus de réservation ?
Recherchez des logements sans vous connecter, réservez en payant des frais de 7 USD par QvaPay ou PayPal, attendez l'approbation de l'administrateur (généralement en moins de 24 heures ; nous vous prévenons par WhatsApp ou email), puis réglez le reste directement sur place.

## Que se passe-t-il si ma réservation est rejetée ?
Nous vous prévenons par WhatsApp ou email avec le motif, s'il est indiqué, et vous le voyez aussi dans Mes réservations. Si le rejet est dû à une erreur de la plateforme, nous organisons avec vous le remboursement des frais de 7 USD ; sinon, les frais couvrent le traitement et l'examen de votre réservation.

## Puis-je annuler ma réservation ? Suis-je remboursé ?
Vous pouvez annuler avant l'approbation de l'administrateur. Les frais de 7 USD ne sont remboursés que si le problème vient de la plateforme (par exemple une erreur du système ou un double paiement). Après approbation, les conditions d'annulation sont convenues entre vous et l'hôte.

## Comment payer ?
Les frais de 7 USD se paient par QvaPay (carte ou solde) ou PayPal (virement manuel, sans compte PayPal), et le paiement est confirmé en quelques minutes. Le reste du séjour se règle directement à l'hôte sur place.

## Comment devenir hôte ?
Inscrivez-vous et choisissez "Publier ma propriété", obtenez l'approbation de l'équipe, puis publiez votre logement avec photos, description, tarifs, disponibilités, emplacement et ce qu'il propose. La publication est gratuite : les frais de 7 USD sont payés par le voyageur.

## Est-il sûr d'utiliser Elysio Experiences ?
L'équipe examine les comptes d'hôte et les annonces avant leur mise en ligne. L'adresse exacte n'est communiquée qu'après approbation de la réservation, chaque réservation conserve ce que proposait le logement au moment de réserver, et les avis sont à l'aveugle pour que chacun puisse être sincère. Les mots de passe sont chiffrés avec bcrypt et les données circulent en HTTPS.

## Comment contacter le support ?
- Email : elysio.support@gmail.com
- WhatsApp : +1 6055003653
- Formulaire de commentaires : ${SITE}/feedback

## Que deviennent mes données personnelles ?
Nous collectons le nom, l'email, le téléphone et les informations de réservation. Les coordonnées ne sont communiquées à l'hôte qu'après approbation de la réservation, et les données de paiement au prestataire de paiement. Lisez la politique de confidentialité complète : ${SITE}/fr/privacy
`,
    SEARCH: `# Rechercher des logements — Elysio Experiences

Parcourez des locations de vacances vérifiées dans le monde entier. Aucune connexion requise pour rechercher. Les annonces indiquent le quartier et une zone approximative ; l'adresse exacte est communiquée après approbation de la réservation.

## Filtres disponibles

Lieu, gamme de prix, nombre de voyageurs et équipements.

## Données lisibles par machine

Pour une liste structurée et en temps réel des logements, utilisez l'API publique en lecture seule plutôt que d'extraire cette page :

- \`GET ${SITE}/api/properties\`
- Catalogue API : ${SITE}/.well-known/api-catalog

## Pages associées

- Accueil : ${SITE}/fr
- Comment ça marche : ${SITE}/fr/how-it-works
- FAQ : ${SITE}/fr/faq
`,
    EXPERIENCES: `# Expériences — Elysio Experiences

Événements et activités locaux dans le monde entier : fêtes, concerts, restaurants, événements culturels, excursions et cours, publiés par des organisateurs locaux vérifiés par l'équipe. Chaque organisateur fixe ses tarifs dans sa devise ; ils peuvent varier selon le public (local ou touriste).

## Données lisibles par machine

Pour une liste structurée et en temps réel des expériences, utilisez l'API publique en lecture seule plutôt que d'extraire cette page :

- \`GET ${SITE}/api/experiences\`
- Catalogue API : ${SITE}/.well-known/api-catalog

## Pages associées

- Accueil : ${SITE}/fr
- Comment ça marche : ${SITE}/fr/how-it-works
- FAQ : ${SITE}/fr/faq
`,
  },
};

// ---- Labels for the dynamic property/experience markdown templates ----

const LABELS = {
  en: {
    location: 'Location', type: 'Type', price: 'Price', night: 'night', capacity: 'Capacity',
    guests: 'guests', bedroom: 'bedroom(s)', bathroom: 'bathroom(s)', rating: 'Rating',
    noReviews: 'No reviews yet', reviewsWord: 'reviews', description: 'Description', amenities: 'Amenities',
    notSpecified: 'Not specified', booking: 'Booking', relatedPages: 'Related pages',
    searchMore: 'Search more properties', howItWorks: 'How it works', faq: 'FAQ',
    date: 'Date', availability: 'Availability', seeListingDates: 'See listing for dates',
    seeListingAvail: 'See listing for availability', pricing: 'Pricing',
    contactPricing: 'Contact organizer for pricing', moreExperiences: 'More experiences',
    spotsOf: 'of', spotsAvailable: 'spots available',
    propertyBooking: 'A 7 USD booking fee (QvaPay or PayPal) secures the reservation; it is refunded only if the problem is the platform\'s fault. Admin approval usually takes less than 24 hours, and the rest of the stay is paid at the property. Full details:',
    expBooking: 'No platform fee on experiences. Full details:',
  },
  es: {
    location: 'Ubicación', type: 'Tipo', price: 'Precio', night: 'noche', capacity: 'Capacidad',
    guests: 'huéspedes', bedroom: 'habitación(es)', bathroom: 'baño(s)', rating: 'Calificación',
    noReviews: 'Sin reseñas todavía', reviewsWord: 'reseñas', description: 'Descripción', amenities: 'Comodidades',
    notSpecified: 'No especificado', booking: 'Reserva', relatedPages: 'Páginas relacionadas',
    searchMore: 'Buscar más alojamientos', howItWorks: 'Cómo funciona', faq: 'Preguntas frecuentes',
    date: 'Fecha', availability: 'Disponibilidad', seeListingDates: 'Ver fechas en la publicación',
    seeListingAvail: 'Ver disponibilidad en la publicación', pricing: 'Precios',
    contactPricing: 'Consulta los precios con el organizador', moreExperiences: 'Más experiencias',
    spotsOf: 'de', spotsAvailable: 'cupos disponibles',
    propertyBooking: 'Una tarifa de 7 USD (QvaPay o PayPal) asegura la reserva; solo se devuelve si el problema es de la plataforma. El admin la aprueba normalmente en menos de 24 horas y el resto de la estadía se paga en el alojamiento. Detalles completos:',
    expBooking: 'Sin costo de plataforma en experiencias. Detalles completos:',
  },
  fr: {
    location: 'Lieu', type: 'Type', price: 'Prix', night: 'nuit', capacity: 'Capacité',
    guests: 'invités', bedroom: 'chambre(s)', bathroom: 'salle(s) de bain', rating: 'Note',
    noReviews: "Pas encore d'avis", reviewsWord: 'avis', description: 'Description', amenities: 'Équipements',
    notSpecified: 'Non spécifié', booking: 'Réservation', relatedPages: 'Pages associées',
    searchMore: 'Rechercher plus de propriétés', howItWorks: 'Comment ça marche', faq: 'FAQ',
    date: 'Date', availability: 'Disponibilité', seeListingDates: "Voir les dates sur l'annonce",
    seeListingAvail: "Voir la disponibilité sur l'annonce", pricing: 'Tarifs',
    contactPricing: "Contactez l'organisateur pour les tarifs", moreExperiences: "Plus d'expériences",
    spotsOf: 'sur', spotsAvailable: 'places disponibles',
    propertyBooking: "Des frais de 7 USD (QvaPay ou PayPal) sécurisent la réservation ; ils ne sont remboursés que si le problème vient de la plateforme. L'administrateur l'approuve généralement en moins de 24 heures, et le reste du séjour se règle sur place. Détails complets :",
    expBooking: 'Aucun frais de plateforme sur les expériences. Détails complets :',
  },
};

function formatPrice(amount, currency) {
  return `${amount} ${currency}`;
}

function localePrefix(locale) {
  return locale === 'en' ? '' : `/${locale}`;
}

async function buildPropertyMd(id, locale) {
  const L = LABELS[locale] || LABELS.en;
  const prefix = localePrefix(locale);
  let res;
  try {
    res = await fetch(`${API_BASE}/properties/${id}`);
  } catch {
    return null;
  }
  if (!res.ok) return null;
  const json = await res.json();
  const p = json && json.data && json.data.property;
  if (!p) return null;

  const loc = [p.location && p.location.neighborhood, p.location && p.location.city].filter(Boolean).join(', ');
  const amenities = (p.amenities || []).map((a) => `- ${a}`).join('\n') || `- ${L.notSpecified}`;
  const rating = p.rating ? `${p.rating} / 5 (${p.reviews_count || 0} ${L.reviewsWord})` : L.noReviews;

  return `# ${p.name} — Elysio Experiences

**${L.location}:** ${loc}
**${L.type}:** ${p.type}
**${L.price}:** ${formatPrice(p.price_per_night, p.currency)} / ${L.night}
**${L.capacity}:** ${p.max_guests} ${L.guests}, ${p.bedrooms} ${L.bedroom}, ${p.bathrooms} ${L.bathroom}
**${L.rating}:** ${rating}

## ${L.description}

${p.description}

## ${L.amenities}

${amenities}

## ${L.booking}

${L.propertyBooking} ${SITE}${prefix}/property/${id}

## ${L.relatedPages}

- ${L.searchMore}: ${SITE}${prefix}/search
- ${L.howItWorks}: ${SITE}${prefix}/how-it-works
- ${L.faq}: ${SITE}${prefix}/faq
`;
}

async function buildExperienceMd(id, locale) {
  const L = LABELS[locale] || LABELS.en;
  const prefix = localePrefix(locale);
  let res;
  try {
    res = await fetch(`${API_BASE}/experiences/${id}`);
  } catch {
    return null;
  }
  if (!res.ok) return null;
  const json = await res.json();
  const exp = json && json.data && json.data.experience;
  if (!exp) return null;

  const pricing = (exp.pricing || [])
    .map((pr) => `- ${pr.audience}: ${formatPrice(pr.amount, pr.currency)}`)
    .join('\n') || `- ${L.contactPricing}`;
  const date = exp.date ? new Date(exp.date).toISOString().slice(0, 10) : L.seeListingDates;
  const spots = typeof exp.max_participants === 'number'
    ? `${Math.max((exp.max_participants || 0) - (exp.current_participants || 0), 0)} ${L.spotsOf} ${exp.max_participants} ${L.spotsAvailable}`
    : L.seeListingAvail;

  return `# ${exp.title} — Elysio Experiences

**${L.location}:** ${(exp.location && exp.location.city) || L.notSpecified}
**${L.date}:** ${date}
**${L.availability}:** ${spots}

## ${L.description}

${exp.description}

## ${L.pricing}

${pricing}

## ${L.booking}

${L.expBooking} ${SITE}${prefix}/experiences/${id}

## ${L.relatedPages}

- ${L.moreExperiences}: ${SITE}${prefix}/experiences
- ${L.howItWorks}: ${SITE}${prefix}/how-it-works
- ${L.faq}: ${SITE}${prefix}/faq
`;
}

async function getMarkdown(pathname) {
  const locale = getLocaleFromPath(pathname);
  const stripped = stripLocaleFromPath(pathname);

  const propertyMatch = stripped.match(/^\/property\/([^/]+)$/);
  if (propertyMatch) {
    return buildPropertyMd(propertyMatch[1], locale);
  }
  const experienceMatch = stripped.match(/^\/experiences\/([^/]+)$/);
  if (experienceMatch) {
    return buildExperienceMd(experienceMatch[1], locale);
  }

  const docs = LOCALE_MD[locale] || LOCALE_MD.en;
  switch (stripped) {
    case '/':
      return docs.HOME;
    case '/how-it-works':
      return docs.HOW_IT_WORKS;
    case '/faq':
      return docs.FAQ;
    case '/search':
      return docs.SEARCH;
    case '/experiences':
      return docs.EXPERIENCES;
    default:
      return null;
  }
}

// ---- Dynamic sitemap.xml ----

// lastmod: fecha del ultimo cambio del texto de la pagina (locales pages.*);
// actualizala al editarlo. `listings` toma la fecha del anuncio activo mas
// reciente. /login y /register no van: son noindex (vercel.json).
// `hideWhenEmpty`: la pagina sale del sitemap mientras no haya anuncios activos
// (una lista vacia es contenido pobre); si la API fallo, se queda.
const STATIC_SITEMAP_ENTRIES = [
  { loc: '/', changefreq: 'weekly', priority: '1.0', listings: ['properties', 'experiences'] },
  { loc: '/search', changefreq: 'daily', priority: '0.9', listings: ['properties'], hideWhenEmpty: true },
  { loc: '/experiences', changefreq: 'daily', priority: '0.9', listings: ['experiences'], hideWhenEmpty: true },
  { loc: '/how-it-works', changefreq: 'monthly', priority: '0.7', lastmod: '2026-10-31' },
  { loc: '/faq', changefreq: 'monthly', priority: '0.6', lastmod: '2026-10-31' },
  { loc: '/terms', changefreq: 'yearly', priority: '0.3', lastmod: '2026-10-31' },
  { loc: '/privacy', changefreq: 'yearly', priority: '0.3', lastmod: '2026-10-11' },
];

const isoDay = (date) => (date ? String(date).slice(0, 10) : undefined);
// Fecha (YYYY-MM-DD) mas reciente de una lista de anuncios; las ISO se comparan como texto.
const latestDay = (items) => items.map((i) => isoDay(i.updated_at)).filter(Boolean).sort().pop();

function escapeXml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

// Devuelve { items, ok }: ok=false si la API fallo (para no cachear un sitemap incompleto).
async function fetchAllItems(endpoint) {
  const items = [];
  let page = 1;
  for (;;) {
    let res;
    try {
      // El backend pagina con `limit` (max 50); con timeout por si Render esta dormido.
      res = await fetch(`${API_BASE}/${endpoint}?limit=50&page=${page}`, { signal: AbortSignal.timeout(8000) });
    } catch {
      return { items, ok: false };
    }
    if (!res.ok) return { items, ok: false };
    const json = await res.json();
    const list = (json && json.data && json.data[endpoint]) || [];
    items.push(...list);
    const total = (json && json.data && json.data.total_count) || items.length;
    if (items.length >= total || list.length === 0 || page >= 40) break;
    page += 1;
  }
  return { items, ok: true };
}

async function buildSitemapXml() {
  let properties = [];
  let experiences = [];
  let complete = false;
  try {
    const [p, e] = await Promise.all([
      fetchAllItems('properties'),
      fetchAllItems('experiences'),
    ]);
    properties = p.items;
    experiences = e.items;
    complete = p.ok && e.ok;
  } catch {
    // fall back to static entries only if the API is unreachable
  }

  const LOCALES = ['en', 'es', 'fr'];
  const urls = [];

  const localized = (entryLoc, locale) =>
    locale === 'en' ? entryLoc : `/${locale}${entryLoc === '/' ? '' : entryLoc}`;

  function pushLocaleVariants(entry) {
    const alternates = LOCALES.map((locale) => ({ hreflang: locale, loc: localized(entry.loc, locale) }));
    alternates.push({ hreflang: 'x-default', loc: entry.loc });
    for (const locale of LOCALES) {
      urls.push({ ...entry, loc: localized(entry.loc, locale), alternates });
    }
  }

  const listed = {
    properties: properties.filter((p) => !p.status || p.status === 'active'),
    experiences: experiences.filter((e) => !e.status || e.status === 'active' || e.status === 'approved'),
  };

  for (const { listings, hideWhenEmpty, ...entry } of STATIC_SITEMAP_ENTRIES) {
    const items = listings ? listings.flatMap((k) => listed[k]) : [];
    if (hideWhenEmpty && complete && items.length === 0) continue;
    if (listings) entry.lastmod = latestDay(items);
    pushLocaleVariants(entry);
  }

  for (const p of listed.properties) {
    pushLocaleVariants({
      loc: `/property/${p._id}`,
      changefreq: 'weekly',
      priority: '0.8',
      lastmod: isoDay(p.updated_at),
    });
  }

  for (const e of listed.experiences) {
    pushLocaleVariants({
      loc: `/experiences/${e._id}`,
      changefreq: 'weekly',
      priority: '0.8',
      lastmod: isoDay(e.updated_at),
    });
  }

  const xmlUrls = urls
    .map((u) => {
      const lastmod = u.lastmod ? `\n    <lastmod>${u.lastmod}</lastmod>` : '';
      const alts = (u.alternates || [])
        .map((a) => `\n    <xhtml:link rel="alternate" hreflang="${a.hreflang}" href="${SITE}${escapeXml(a.loc)}"/>`)
        .join('');
      return `  <url>\n    <loc>${SITE}${escapeXml(u.loc)}</loc>${alts}${lastmod}\n    <changefreq>${u.changefreq}</changefreq>\n    <priority>${u.priority}</priority>\n  </url>`;
    })
    .join('\n');

  return {
    complete,
    xml: `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">\n${xmlUrls}\n</urlset>\n`,
  };
}

// ---- Social preview (Open Graph) HTML for link-preview crawlers ----
// Facebook/WhatsApp/X/LinkedIn/etc. do not execute JavaScript, so without this they
// would always show the generic home-page card for every property/experience link.

const SOCIAL_UA_PATTERN = /facebookexternalhit|Facebot|Twitterbot|WhatsApp|LinkedInBot|Slackbot|TelegramBot|Discordbot|Pinterest|SkypeUriPreview/i;

const OG_LOCALES = { en: 'en_US', es: 'es_ES', fr: 'fr_FR' };

function pickImageUrl(images) {
  const list = Array.isArray(images) ? images.filter((img) => img && img.url) : [];
  if (list.length === 0) return `${SITE}/assets/og-image.png`;
  const primary = list.find((img) => img.is_primary);
  const url = primary ? primary.url : [...list].sort((a, b) => (a.order || 0) - (b.order || 0))[0].url;
  return socialImageUrl(url);
}

// WhatsApp y Facebook quieren 1200x630 y un archivo ligero (WhatsApp omite la
// miniatura si pesa demasiado). JPEG fijo: f_auto podria dar AVIF, que no todos leen.
function socialImageUrl(url) {
  if (!/^https:\/\/res\.cloudinary\.com\/[^/]+\/image\/upload\//.test(url)) return url;
  return url.replace('/image/upload/', '/image/upload/c_fill,g_auto,w_1200,h_630/f_jpg,q_auto/');
}

function shorten(text, max) {
  const clean = String(text || '').replace(/\s+/g, ' ').trim();
  return clean.length > max ? `${clean.slice(0, max - 1).trimEnd()}…` : clean;
}

async function buildSocialHtml(pathname) {
  const locale = getLocaleFromPath(pathname);
  const stripped = stripLocaleFromPath(pathname);
  const propertyMatch = stripped.match(/^\/property\/([^/]+)$/);
  const experienceMatch = stripped.match(/^\/experiences\/([^/]+)$/);
  if (!propertyMatch && !experienceMatch) return null;

  const endpoint = propertyMatch ? `properties/${propertyMatch[1]}` : `experiences/${experienceMatch[1]}`;
  let res;
  try {
    res = await fetch(`${API_BASE}/${endpoint}`);
  } catch {
    return null;
  }
  if (!res.ok) return null;
  const json = await res.json();
  const item = json && json.data && (propertyMatch ? json.data.property : json.data.experience);
  if (!item) return null;

  const name = propertyMatch ? item.name : item.title;
  if (!name) return null;
  const title = `${name} | Elysio Experiences`;
  const description = shorten(item.description, 200) || 'Book authentic stays and local experiences with trusted hosts around the world.';
  const image = pickImageUrl(item.images);
  const url = `${SITE}${localePrefix(locale)}${stripped}`;

  const t = escapeXml(title);
  const d = escapeXml(description);
  const img = escapeXml(image);
  const u = escapeXml(url);

  return `<!DOCTYPE html>
<html lang="${locale}">
<head>
  <meta charset="UTF-8">
  <title>${t}</title>
  <meta name="description" content="${d}">
  <link rel="canonical" href="${u}">
  <meta property="og:type" content="website">
  <meta property="og:site_name" content="Elysio Experiences">
  <meta property="og:locale" content="${OG_LOCALES[locale] || 'en_US'}">
  <meta property="og:title" content="${t}">
  <meta property="og:description" content="${d}">
  <meta property="og:url" content="${u}">
  <meta property="og:image" content="${img}">
  <meta name="twitter:card" content="summary_large_image">
  <meta name="twitter:title" content="${t}">
  <meta name="twitter:description" content="${d}">
  <meta name="twitter:image" content="${img}">
</head>
<body>
  <h1>${escapeXml(name)}</h1>
  <p>${d}</p>
  <p><a href="${u}">${u}</a></p>
</body>
</html>
`;
}

// ---- Real 404s ----

// Same matching as router.js: locale prefix stripped, then ^pattern$ with
// ([^/]+) for each :param.
const ROUTE_REGEXES = ROUTES.map((r) => new RegExp('^' + r.replace(/:[^/]+/g, '[^/]+') + '$'));
const LISTING_TIMEOUT_MS = 3000;

// true only when the API answers 404: on errors or timeouts the page is served
// as usual (a slow API must not turn real listings into 404s).
async function listingMissing(stripped) {
  const propertyMatch = stripped.match(/^\/property\/([^/]+)$/);
  const experienceMatch = stripped.match(/^\/experiences\/([^/]+)$/);
  if (!propertyMatch && !experienceMatch) return false;
  const endpoint = propertyMatch ? `properties/${propertyMatch[1]}` : `experiences/${experienceMatch[1]}`;
  try {
    const res = await fetch(`${API_BASE}/${endpoint}`, { signal: AbortSignal.timeout(LISTING_TIMEOUT_MS) });
    return res.status === 404;
  } catch {
    return false;
  }
}

async function isNotFound(pathname) {
  const stripped = stripLocaleFromPath(pathname);
  if (!ROUTE_REGEXES.some((re) => re.test(stripped))) return true;
  return listingMissing(stripped);
}

// vercel.json headers may not reach responses built here: they are set again.
function notFoundResponse() {
  const headers = new Headers(SECURITY_HEADERS);
  headers.set('content-type', 'text/html; charset=utf-8');
  headers.set('cache-control', 'public, max-age=0, must-revalidate');
  return new Response(APP_SHELL, { status: 404, headers });
}

// ---- /api: proxy header for the backend ----

const PROXY_HEADER = 'x-elysio-proxy';
const CLIENT_IP_HEADER = 'x-elysio-client-ip';

// Continues to the vercel.json rewrite (Render) with the request headers
// replaced by `headers`: same protocol as next({ request: { headers } }) from
// @vercel/functions, which cannot be imported here (no package.json).
function continueWithHeaders(headers) {
  const out = new Headers({ 'x-middleware-next': '1' });
  const names = [];
  headers.forEach((value, name) => {
    names.push(name);
    out.set(`x-middleware-request-${name}`, value);
  });
  out.set('x-middleware-override-headers', names.join(','));
  return new Response(null, { headers: out });
}

function withProxyHeader(request) {
  const headers = new Headers(request.headers);
  // A client could send its own values: they are always replaced.
  headers.delete(PROXY_HEADER);
  headers.delete(CLIENT_IP_HEADER);
  const secret = process.env.PROXY_SECRET;
  if (secret) headers.set(PROXY_HEADER, secret);
  // At the edge, Vercel sets x-real-ip / x-forwarded-for to the visitor's IP
  // (it overwrites what the client sent), so no hop counting is needed here.
  const ip = request.headers.get('x-real-ip') || (request.headers.get('x-forwarded-for') || '').split(',')[0].trim();
  if (ip) headers.set(CLIENT_IP_HEADER, ip);
  return continueWithHeaders(headers);
}

export default async function middleware(request) {
  const url = new URL(request.url);

  if (url.pathname.startsWith('/api/')) return withProxyHeader(request);
  if (url.pathname === '/health') return; // vercel.json rewrite to the backend

  if (url.pathname === '/sitemap.xml') {
    const { xml, complete } = await buildSitemapXml();
    return new Response(xml, {
      status: 200,
      headers: {
        'content-type': 'application/xml; charset=utf-8',
        // Si la API no respondio, el sitemap solo tiene paginas estaticas: no se cachea.
        'cache-control': complete ? 'public, s-maxage=3600, stale-while-revalidate=86400' : 'no-store',
      },
    });
  }

  if (await isNotFound(url.pathname)) return notFoundResponse();

  const accept = request.headers.get('accept') || '';
  const userAgent = request.headers.get('user-agent') || '';
  const wantsMarkdown = accept.includes('text/markdown');
  const isKnownAgent = BOT_UA_PATTERN.test(userAgent);
  if (!wantsMarkdown && SOCIAL_UA_PATTERN.test(userAgent)) {
    const html = await buildSocialHtml(url.pathname);
    if (html) {
      return new Response(html, {
        status: 200,
        headers: {
          'content-type': 'text/html; charset=utf-8',
          'cache-control': 'public, max-age=3600',
        },
      });
    }
    return;
  }

  if (!wantsMarkdown && !isKnownAgent) {
    return; // let normal SPA/static handling continue
  }

  const md = await getMarkdown(url.pathname);
  if (!md) {
    return;
  }

  return new Response(md, {
    status: 200,
    headers: {
      'content-type': 'text/markdown; charset=utf-8',
      'cache-control': 'public, max-age=3600',
    },
  });
}
