const cron = require('node-cron');
const {
  createStayCommissions, createExperienceCommissions, sendReminders, applySuspensions,
} = require('../utils/commissions');

// El 10 % por servicio terminado (utils/commissions.js): crea las deudas de
// las reservas completadas, manda los recordatorios de los dias 3 y 6, y
// suspende o reabre a los duenos segun tengan deudas vencidas.
const runCommissionJob = async (now = new Date()) => {
  try {
    const stays = await createStayCommissions(now);
    const experiences = await createExperienceCommissions(now);
    const reminders = await sendReminders(now);
    const { suspended, reopened } = await applySuspensions(now);
    if (stays + experiences + reminders + suspended + reopened > 0) {
      console.info(`[Cron] 10 %: ${stays + experiences} deudas nuevas, ${reminders} recordatorios, ${suspended} suspendidos, ${reopened} reabiertos`);
    }
  } catch (error) {
    console.error('[Cron] Error en el job del 10 %:', error.message);
  }
};

const startCommissionCron = () => {
  // Cada hora, a los 20 min (bookingLifecycle completa las reservas antes).
  cron.schedule('20 * * * *', () => runCommissionJob());
  console.info('[Cron] Commission job started (hourly)');
};

module.exports = { startCommissionCron, runCommissionJob };
