'use strict';
// Prepara datos de demostración para Ritmo (solo base local de pruebas):
// historial de Valeria hacia la UTP a las 07:10 y raites de Luis a las 07:00 durante dos semanas.
// uso: node scripts/demo-ritmo.js
const pool = require('../db');
const LOCAL = 'America/Mexico_City';
const PASAJERA = 'valeria.cruz@alumno.utpuebla.edu.mx', CONDUCTOR = 'luis.ortega@alumno.utpuebla.edu.mx';

(async () => {
  try {
    const u = async email => (await pool.query('SELECT id FROM users WHERE email=$1', [email])).rows[0]?.id;
    const pasajera = await u(PASAJERA), conductor = await u(CONDUCTOR);
    if (!pasajera || !conductor) throw new Error('Faltan las cuentas demo; corre antes npm run seed.');
    await pool.query("DELETE FROM rides WHERE notes='demo-ritmo'");
    await pool.query('DELETE FROM ritmo_grupos WHERE user_id=$1', [pasajera]);
    const viaje = async (offset, hora, estado) => (await pool.query(`INSERT INTO rides
      (driver_id,origin,pickup_point,destination,departure_at,seats_total,contribution_cents,vehicle,color,plate_last4,notes,status,direction,
       origin_lat,origin_lng,pickup_lat,pickup_lng,destination_lat,destination_lng)
      VALUES ($1,'San Pedro Cholula','Paradero San Pedro Cholula','Universidad Tecnológica de Puebla',
        ((date_trunc('day', NOW() AT TIME ZONE '${LOCAL}') + make_interval(days => $2::int) + $3::time) AT TIME ZONE '${LOCAL}'),
        3,3000,'Nissan Versa','Gris','1234','demo-ritmo',$4,'to_utp',19.069,-98.303,19.0631,-98.2306,19.0583869,-98.1545312)
      RETURNING id`, [conductor, offset, hora, estado])).rows[0].id;
    for (const offset of [-2, -4, -5, -9, -11, -12]) {
      const id = await viaje(offset, '07:10', 'completed');
      await pool.query("INSERT INTO reservations (ride_id,passenger_id,seats,status) VALUES ($1,$2,1,'confirmed')", [id, pasajera]);
    }
    for (let offset = 1; offset <= 14; offset++) await viaje(offset, '07:00', 'active');
    console.log('Listo. Entra como Valeria (DemoEco2026) y abre la sección Ritmo.');
  } finally { await pool.end(); }
})().catch(e => { console.error(e.message); process.exitCode = 1; });
