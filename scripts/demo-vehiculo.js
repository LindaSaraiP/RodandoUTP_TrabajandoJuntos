'use strict';
// Perfiles de demostración (solo base local de pruebas):
//  - Luis Ortega: conductor, con vehículo ya registrado.
//  - Valeria Cruz: pasajera, sin vehículo; al pulsar «Publicar viaje» se le pide registrar uno primero.
// uso: node scripts/demo-vehiculo.js   (antes: npm run seed)
const pool = require('../db');
(async () => {
  try {
    const id = async email => (await pool.query('SELECT id FROM users WHERE email=$1', [email])).rows[0]?.id;
    const luis = await id('luis.ortega@alumno.utpuebla.edu.mx'), valeria = await id('valeria.cruz@alumno.utpuebla.edu.mx');
    if (!luis || !valeria) throw new Error('Faltan las cuentas demo; corre antes npm run seed.');
    await pool.query(`INSERT INTO vehicles (user_id, model, color, plate_full) VALUES ($1,'Nissan Versa','Gris','TXA1234')
      ON CONFLICT (user_id) DO UPDATE SET model=EXCLUDED.model, color=EXCLUDED.color, plate_full=EXCLUDED.plate_full, updated_at=NOW()`, [luis]);
    await pool.query('DELETE FROM vehicles WHERE user_id=$1', [valeria]);
    console.log('Listo: Luis tiene vehículo registrado y Valeria no (se le pedirá al publicar).');
  } finally { await pool.end(); }
})().catch(e => { console.error(e.message); process.exitCode = 1; });
