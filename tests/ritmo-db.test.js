'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const path = require('node:path');
const { spawn } = require('node:child_process');

const habilitado = process.env.RITMO_DB_TEST === '1' && Boolean(process.env.DATABASE_URL);
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const hashLocal = password => { const salt = crypto.randomBytes(16).toString('hex'); return `${salt}:${crypto.scryptSync(password, salt, 64).toString('hex')}`; };
const LOCAL = "America/Mexico_City";

test('Ritmo: patrón, grupo con reservas, ausencia y salida contra PostgreSQL', { skip: !habilitado, timeout: 60000 }, async () => {
  const pool = require('../db');
  const puerto = 34000 + Math.floor(Math.random() * 1000);
  const base = `http://127.0.0.1:${puerto}`;
  const sufijo = Date.now().toString(36);
  const password = 'RitmoPrueba2026';
  const servidor = spawn(process.execPath, ['server.js'], {
    cwd: path.join(__dirname, '..'),
    env: { ...process.env, PORT: String(puerto), NODE_ENV: 'test', ADMIN_PASSWORD: 'AdministracionPrueba2026' },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  let salida = ''; servidor.stdout.on('data', c => { salida += c; }); servidor.stderr.on('data', c => { salida += c; });
  const ids = [];

  const pedir = async (ruta, { method = 'GET', cookie, csrf, body } = {}) => {
    const h = {}; if (cookie) h.Cookie = cookie; if (csrf) h['X-CSRF-Token'] = csrf; if (body !== undefined) h['Content-Type'] = 'application/json';
    const r = await fetch(`${base}${ruta}`, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) });
    const set = r.headers.get('set-cookie');
    return { status: r.status, datos: await r.json().catch(() => ({})), cookie: set ? set.split(';')[0] : cookie };
  };
  const ingresar = async email => {
    const s = await pedir('/api/session');
    const r = await pedir('/api/login', { method: 'POST', cookie: s.cookie, csrf: s.datos.csrfToken, body: { email, password } });
    assert.equal(r.status, 200, JSON.stringify(r.datos));
    return { cookie: r.cookie, csrf: r.datos.csrfToken };
  };
  const usuario = async (nombre, clave) => {
    const r = await pool.query(`INSERT INTO users (name,student_id,email,career,password_hash,verified,role,created_at)
      VALUES ($1,$2,$3,'Ingeniería',$4,TRUE,'user',NOW()) RETURNING id`, [nombre, `${clave}-${sufijo}`, `${clave}-${sufijo}@alumno.utpuebla.edu.mx`, hashLocal(password)]);
    ids.push(Number(r.rows[0].id)); return Number(r.rows[0].id);
  };
  // Viaje a las 07:00 locales de hoy + offset días (negativo = pasado)
  const viaje = async (conductor, offset, hhmm = '07:00', estado = 'active', asientos = 3) => (await pool.query(`INSERT INTO rides
      (driver_id,origin,pickup_point,destination,departure_at,seats_total,contribution_cents,vehicle,color,plate_last4,notes,status,direction)
      VALUES ($1,'Ritmo Prueba','Parada','UTP',
        ((date_trunc('day', NOW() AT TIME ZONE '${LOCAL}') + make_interval(days => $2::int) + $3::time) AT TIME ZONE '${LOCAL}'),
        $4,0,'Auto','Verde','1234','',$5,'to_utp') RETURNING id`, [conductor, offset, hhmm, asientos, estado])).rows[0].id;

  try {
    for (let i = 0; i < 40; i++) { try { if ((await fetch(`${base}/api/health`)).ok) break; } catch {} await sleep(250); }
    assert.equal((await fetch(`${base}/api/health`)).status, 200, salida);

    const conductorId = await usuario('Conductor Ritmo', 'rtc');
    const pasajeraId = await usuario('Pasajera Ritmo', 'rtp');
    // Historial: cuatro viajes pasados a las 07:10, reservados por la pasajera
    for (const offset of [-3, -4, -10, -11]) {
      const id = await viaje(conductorId, offset, '07:10', 'completed');
      await pool.query("INSERT INTO reservations (ride_id,passenger_id,seats,status) VALUES ($1,$2,1,'confirmed')", [id, pasajeraId]);
    }
    // Oferta futura: un raite a las 07:00 cada día de los próximos 10
    for (let offset = 1; offset <= 10; offset++) await viaje(conductorId, offset, '07:00');
    const esperados = Number((await pool.query(`SELECT COUNT(*)::int AS n FROM rides WHERE driver_id=$1 AND status='active'
      AND EXTRACT(ISODOW FROM departure_at AT TIME ZONE '${LOCAL}') <= 6`, [conductorId])).rows[0].n);

    const pasajera = await ingresar(`rtp-${sufijo}@alumno.utpuebla.edu.mx`);
    const conductor = await ingresar(`rtc-${sufijo}@alumno.utpuebla.edu.mx`);

    assert.equal((await pedir('/api/ritmo/patron')).status, 401);                     // exige sesión
    const demanda = await pedir('/api/ritmo/demanda');                                // es pública
    assert.equal(demanda.status, 200);
    assert.ok(demanda.datos.demanda.some(d => d.origin === 'Ritmo Prueba'));

    const patron = await pedir('/api/ritmo/patron', { cookie: pasajera.cookie });
    assert.equal(patron.status, 200);
    const mejor = patron.datos.patrones[0];
    assert.equal(mejor.time, '07:00'); assert.equal(mejor.direction, 'to_utp'); assert.equal(mejor.total, 4);

    // Datos inválidos
    const malo = await pedir('/api/ritmo/grupos', { method: 'POST', cookie: pasajera.cookie, csrf: pasajera.csrf,
      body: { origin: 'Ritmo Prueba', direction: 'to_utp', time: '7am', days: [1] } });
    assert.equal(malo.status, 400);
    // Un horario sin raites no deja grupos a medias
    const vacio = await pedir('/api/ritmo/grupos', { method: 'POST', cookie: pasajera.cookie, csrf: pasajera.csrf,
      body: { origin: 'Ritmo Prueba', direction: 'to_utp', time: '19:00', days: [1, 2, 3, 4, 5, 6] } });
    assert.equal(vacio.status, 409); assert.equal(vacio.datos.code, 'SIN_COBERTURA');
    assert.equal((await pool.query('SELECT COUNT(*)::int AS n FROM ritmo_grupos WHERE user_id=$1', [pasajeraId])).rows[0].n, 0);
    // El conductor no puede formar grupo en sus propios raites
    const propio = await pedir('/api/ritmo/grupos', { method: 'POST', cookie: conductor.cookie, csrf: conductor.csrf,
      body: { origin: 'Ritmo Prueba', direction: 'to_utp', time: '07:00', days: [1, 2, 3, 4, 5, 6] } });
    assert.equal(propio.status, 409);

    const creado = await pedir('/api/ritmo/grupos', { method: 'POST', cookie: pasajera.cookie, csrf: pasajera.csrf,
      body: { origin: 'Ritmo Prueba', direction: 'to_utp', time: '07:00', days: [1, 2, 3, 4, 5, 6] } });
    assert.equal(creado.status, 201, JSON.stringify(creado.datos));
    assert.equal(creado.datos.cobertura.reservados.length, esperados);
    const grupoId = creado.datos.grupo.id;
    const reservas = () => pool.query(`SELECT COUNT(*)::int AS n FROM reservations rs JOIN rides r ON r.id=rs.ride_id
      WHERE rs.passenger_id=$1 AND rs.status='confirmed' AND r.status='active'`, [pasajeraId]).then(r => r.rows[0].n);
    assert.equal(await reservas(), esperados);
    // Repetir el mismo grupo se rechaza
    assert.equal((await pedir('/api/ritmo/grupos', { method: 'POST', cookie: pasajera.cookie, csrf: pasajera.csrf,
      body: { origin: 'ritmo prueba', direction: 'to_utp', time: '07:10', days: [1, 2] } })).datos.code, 'GRUPO_DUPLICADO');
    // Sincronizar no duplica reservas
    const sync = await pedir(`/api/ritmo/grupos/${grupoId}/sincronizar`, { method: 'POST', cookie: pasajera.cookie, csrf: pasajera.csrf, body: {} });
    assert.equal(sync.status, 200); assert.equal(sync.datos.cobertura.reservados.length, 0);
    assert.equal(await reservas(), esperados);

    const lista = await pedir('/api/ritmo/grupos', { cookie: pasajera.cookie });
    assert.equal(lista.datos.grupos[0].proximos.length, esperados);
    const primera = lista.datos.grupos[0].proximos[0];
    assert.equal(primera.hora, '07:00'); assert.equal(primera.estado, 'confirmado');

    // Ausencia: libera el lugar, avisa al conductor y solo el dueño puede registrarla
    const ajena = await pedir(`/api/ritmo/grupos/${grupoId}/ausencias`, { method: 'POST', cookie: conductor.cookie, csrf: conductor.csrf, body: { date: primera.fecha } });
    assert.equal(ajena.status, 403);
    const ausencia = await pedir(`/api/ritmo/grupos/${grupoId}/ausencias`, { method: 'POST', cookie: pasajera.cookie, csrf: pasajera.csrf, body: { date: primera.fecha } });
    assert.equal(ausencia.status, 201, JSON.stringify(ausencia.datos));
    assert.equal(await reservas(), esperados - 1);
    assert.equal((await pedir(`/api/ritmo/grupos/${grupoId}/ausencias`, { method: 'POST', cookie: pasajera.cookie, csrf: pasajera.csrf, body: { date: primera.fecha } })).status, 409);
    const aviso = await pool.query("SELECT body FROM app_notifications WHERE user_id=$1 AND title='Un integrante no viajará'", [conductorId]);
    assert.equal(aviso.rowCount, 1); assert.ok(aviso.rows[0].body.includes(primera.fecha));
    // Sincronizar respeta la ausencia
    await pedir(`/api/ritmo/grupos/${grupoId}/sincronizar`, { method: 'POST', cookie: pasajera.cookie, csrf: pasajera.csrf, body: {} });
    assert.equal(await reservas(), esperados - 1);

    // Salir del grupo cancela lo que queda
    const salir = await pedir(`/api/ritmo/grupos/${grupoId}`, { method: 'DELETE', cookie: pasajera.cookie, csrf: pasajera.csrf });
    assert.equal(salir.status, 200); assert.equal(salir.datos.cancelados, esperados - 1);
    assert.equal(await reservas(), 0);
    assert.equal((await pedir('/api/ritmo/grupos', { cookie: pasajera.cookie })).datos.grupos.length, 0);
  } finally {
    if (ids.length) await pool.query('DELETE FROM users WHERE id = ANY($1::bigint[])', [ids]).catch(() => {});
    await pool.end().catch(() => {});
    if (servidor.exitCode === null) servidor.kill('SIGTERM');
  }
});
