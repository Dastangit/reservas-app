const Experience = require('../models/Experience');
const Property = require('../models/Property');
const User = require('../models/User');

// Anuncios ocultos de un dueno. Hay dos motivos independientes (un 10 % vencido
// y 2 marcas) y pueden coincidir: los anuncios solo vuelven cuando no queda
// ninguno. No toca los que el admin suspendio por otra razon.
const DEBT_REASON = 'unpaid_commission';
const MARKS_REASON = 'owner_marks';
const OWN_REASONS = [DEBT_REASON, MARKS_REASON];
const OWNER_HIDDEN_FIELDS = 'debt_suspended_at marks_suspended_at';

function hiddenReason(owner) {
  if (owner?.debt_suspended_at) return DEBT_REASON;
  if (owner?.marks_suspended_at) return MARKS_REASON;
  return null;
}

async function syncOwnerListings(tenantId, ownerId, now = new Date()) {
  const reason = hiddenReason(await User.findOne({ _id: ownerId, tenant_id: tenantId }).select(OWNER_HIDDEN_FIELDS));
  for (const [Model, field] of [[Property, 'host_id'], [Experience, 'organizer_id']]) {
    const mine = { tenant_id: tenantId, [field]: ownerId };
    const hiddenByUs = { ...mine, suspended: true, suspension_reason: { $in: OWN_REASONS } };
    if (!reason) {
      await Model.updateMany(hiddenByUs, {
        $set: { suspended: false }, $unset: { suspension_reason: '', suspended_at: '' },
      });
      continue;
    }
    await Model.updateMany(hiddenByUs, { $set: { suspension_reason: reason } });
    await Model.updateMany({ ...mine, suspended: { $ne: true } }, {
      $set: { suspended: true, suspension_reason: reason, suspended_at: now },
    });
  }
  return reason;
}

// Un anuncio que el admin aprueba mientras su dueno esta oculto nace oculto.
function hideIfOwnerHidden(listing, owner, now = new Date()) {
  const reason = hiddenReason(owner);
  if (reason && !listing.suspended) {
    Object.assign(listing, { suspended: true, suspension_reason: reason, suspended_at: now });
  }
}

// Por que un dueno no puede aceptar solicitudes ({ code, error }), o null.
function ownerBlockedError(owner) {
  const reason = hiddenReason(owner);
  if (reason === DEBT_REASON) {
    return { code: 'debt_suspended', error: 'You cannot accept requests while you have an overdue 10% payment' };
  }
  if (reason === MARKS_REASON) {
    return { code: 'marks_suspended', error: 'You cannot accept requests until the admin reviews your account' };
  }
  return null;
}

module.exports = {
  DEBT_REASON, MARKS_REASON, OWNER_HIDDEN_FIELDS, hiddenReason, syncOwnerListings, hideIfOwnerHidden, ownerBlockedError,
};
