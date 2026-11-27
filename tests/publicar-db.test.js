'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const path = require('node:path');
const { spawn } = require('node:child_process');

const habilitado = process.env.PUBLICAR_DB_TEST === '1' && Boolean(process.env.DATABASE_URL);
const sleep = ms => new Promise(r => setTimeout(r, ms));
const hashLocal = p => { const salt = crypto.randomBytes(16).toString('hex'); return `${salt}:${crypto.scryptSync(p, salt, 64).toString('hex')}`; };

test('publicar exige vehículo registrado y rechaza origen igual al destino', { skip: !habilitado, timeout: 45000 }, async () => {
  const pool = require('../db');
  const puerto = 35000 + Math.floor(Math.random() * 1000), base = `http://127.0.0.1:${puerto}`;
  const sufijo = Date.now().toString(36), password = 'PublicarPrueba2026', email = `pub-${sufijo}@alumno.utpuebla.edu.mx`;
  const servidor = spawn(process.execPath, ['server.js'], { cwd: path.join(__dirname, '..'),
    env: { ...process.env, PORT: String(puerto), NODE_ENV: 'test', ADMIN_PASSWORD: 'AdministracionPrueba2026' }, stdio: ['ignore', 'pipe', 'pipe'] });
  let salida = ''; servidor.stdout.on('data', c => { salida += c; }); servidor.stderr.on('data', c => { salida += c; });
  let userId;
  const pedir = async (ruta, { method = 'GET', cookie, csrf, body } = {}) => {
    const h = {}; if (cookie) h.Cookie = cookie; if (csrf) h['X-CSRF-Token'] = csrf; if (body !== undefined) h['Content-Type'] = 'application/json';
    const r = await fetch(`${base}${ruta}`, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) });
    const set = r.headers.get('set-cookie');
    return { status: r.status, datos: await r.json().catch(() => ({})), cookie: set ? set.split(';')[0] : cookie };
  };
  try {
    for (let i = 0; i < 40; i++) { try { if ((await fetch(`${base}/api/health`)).ok) break; } catch {} await sleep(250); }
    userId = Number((await pool.query(`INSERT INTO users (name,student_id,email,career,password_hash,verified,role,created_at)
      VALUES ('Conductora Nueva',$1,$2,'Ingeniería',$3,TRUE,'user',NOW()) RETURNING id`, [`PUB-${sufijo}`, email, hashLocal(password)])).rows[0].id);
    const s = await pedir('/api/session');
    const l = await pedir('/api/login', { method: 'POST', cookie: s.cookie, csrf: s.datos.csrfToken, body: { email, password } });
    const c = { cookie: l.cookie, csrf: l.datos.csrfToken };
    const ruta = extra => ({ origin: 'San Pedro Cholula', pickupPoint: 'Paradero', direction: 'to_utp', departureAt: new Date(Date.now() + 3600000).toISOString(),
      seatsTotal: 3, contribution: 30, originLat: 19.0631, originLng: -98.2306, destinationLat: 19.0583869, destinationLng: -98.1545312, ...extra });

    assert.equal((await pedir('/api/vehicle')).status, 401);
    assert.equal((await pedir('/api/vehicle', c)).datos.vehicle, null);
    const sin = await pedir('/api/rides', { method: 'POST', ...c, body: ruta() });
    assert.equal(sin.status, 409); assert.equal(sin.datos.code, 'VEHICLE_REQUIRED');
    assert.equal((await pedir('/api/vehicle', { method: 'PUT', ...c, body: { vehicle: 'Ab', color: 'Gris', plateFull: '1' } })).status, 400);
    const alta = await pedir('/api/vehicle', { method: 'PUT', ...c, body: { vehicle: 'Nissan Versa', color: 'Gris', plateFull: 'txa-1234' } });
    assert.equal(alta.status, 200); assert.equal(alta.datos.vehicle.plateFull, 'TXA1234');
    // Mismo lugar: coordenadas a menos de 300 m
    const igual = await pedir('/api/rides', { method: 'POST', ...c, body: ruta({ destinationLat: 19.0632, destinationLng: -98.2307, destination: 'Otro nombre' }) });
    assert.equal(igual.status, 400); assert.equal(igual.datos.code, 'MISMO_LUGAR');
    // Con vehículo registrado se publica sin capturar el carro; el viaje usa el registrado aunque el cliente mande otro
    const ok = await pedir('/api/rides', { method: 'POST', ...c, body: ruta({ vehicle: 'Otro', color: 'Rojo', plateFull: 'ZZZ9999' }) });
    assert.equal(ok.status, 201, JSON.stringify(ok.datos));
    const fila = (await pool.query('SELECT vehicle,color,plate_full FROM rides WHERE driver_id=$1', [userId])).rows[0];
    assert.deepEqual([fila.vehicle, fila.color, fila.plate_full], ['Nissan Versa', 'Gris', 'TXA1234']);
  } finally {
    if (userId) await pool.query('DELETE FROM users WHERE id=$1', [userId]).catch(() => {});
    await pool.end().catch(() => {});
    if (servidor.exitCode === null) servidor.kill('SIGTERM');
  }
});
