// Deja los indices de usuarios como los define el modelo: el correo pasa a ser
// opcional (unico solo si existe) y el telefono, unico. Con el indice viejo, la
// segunda cuenta sin correo no se podria registrar. Ejecutar una vez en Atlas.
//
//   npm run users:sync-indexes            -> solo muestra que cambiaria
//   npm run users:sync-indexes -- --fix   -> aplica los cambios
const mongoose = require('mongoose');
require('dotenv').config();

const User = require('../models/User');

const FIX = process.argv.includes('--fix');

const run = async () => {
  await mongoose.connect(process.env.MONGODB_URI, { autoIndex: false });

  // Solo ids: los telefonos son datos personales y no van a la terminal.
  const repeated = await User.aggregate([
    { $match: { phone: { $gt: '' } } },
    { $group: { _id: { tenant: '$tenant_id', phone: '$phone' }, ids: { $push: '$_id' } } },
    { $match: { 'ids.1': { $exists: true } } },
  ]);
  repeated.forEach((r) => console.log(`Mismo telefono en las cuentas: ${r.ids.join(', ')}`));

  const diff = await User.diffIndexes();
  console.log(`Indices que sobran: ${diff.toDrop.length ? diff.toDrop.join(', ') : 'ninguno'}`);
  console.log(`Indices que faltan: ${diff.toCreate.length ? diff.toCreate.map((i) => JSON.stringify(i)).join(', ') : 'ninguno'}`);

  if (FIX && repeated.length) {
    console.error('Nada cambiado: corrige antes los telefonos repetidos (admin -> Usuarios -> Contacto).');
    process.exitCode = 1;
  } else if (FIX && (diff.toDrop.length || diff.toCreate.length)) {
    const dropped = await User.syncIndexes();
    console.log(`Hecho. Borrados: ${dropped.length ? dropped.join(', ') : 'ninguno'}.`);
  } else if (!FIX) {
    console.log('Nada cambiado. Para aplicarlo: npm run users:sync-indexes -- --fix');
  }

  await mongoose.disconnect();
};

run().catch((error) => {
  console.error(error);
  process.exit(1);
});
