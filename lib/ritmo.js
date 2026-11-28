'use strict';

// Ritmo: grupos de raite recurrentes.
// Lee las reservas que el estudiante ya hizo, reconoce el hábito (zona, sentido, franja de media hora y días)
// y, si el estudiante lo confirma, reserva de una vez los raites de las próximas dos semanas que cubren ese hábito.

const TZ = 'America/Mexico_City';
const HORIZONTE_DIAS = 14;
const VENTANA_MIN = 45;       // un raite cubre el hábito si sale a ±45 min de la hora acostumbrada
const MAX_GRUPOS_ACTIVOS = 4;
const NOMBRES_DIA = ['', 'Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado', 'Domingo'];

function error(mensaje, status = 400, code) {
  const e = new Error(mensaje); e.status = status; if (code) e.code = code; return e;
}

// ── Funciones puras (se prueban sin base de datos) ──────────────────────────────────────────

/** Franja de media hora ("07:00", "07:30") a partir de minutos desde la medianoche. */
function franja(minutos) {
  const m = Math.floor(minutos / 30) * 30;
  return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
}

function aMinutos(hhmm) {
  const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(String(hhmm || ''));
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
}

/** Días válidos: enteros únicos de 1 (lunes) a 6 (sábado), ordenados. */
function normalizarDias(dias) {
  if (!Array.isArray(dias) || !dias.length || dias.length > 6) return null;
  const limpios = [...new Set(dias.map(Number))];
  if (limpios.length !== dias.length || limpios.some(d => !Number.isInteger(d) || d < 1 || d > 6)) return null;
  return limpios.sort((a, b) => a - b);
}

/**
 * Agrupa reservas pasadas (origen, sentido, día ISO, minutos) en patrones.
 * Un patrón necesita al menos dos reservas en al menos dos días distintos de la semana o dos semanas distintas.
 */
function detectarPatrones(filas) {
  const mapa = new Map();
  for (const f of filas) {
    const slot = franja(Number(f.minutos));
    const clave = `${String(f.origin).toLowerCase()}|${f.direction}|${slot}`;
    const p = mapa.get(clave) || { origin: f.origin, direction: f.direction, time: slot, dias: new Map(), total: 0 };
    p.dias.set(Number(f.dow), (p.dias.get(Number(f.dow)) || 0) + Number(f.n || 1));
    p.total += Number(f.n || 1);
    mapa.set(clave, p);
  }
  return [...mapa.values()]
    .filter(p => p.total >= 2 && [...p.dias.keys()].some(d => d >= 1 && d <= 6))
    .map(p => ({
      origin: p.origin, direction: p.direction, time: p.time, total: p.total,
      days: [...p.dias.keys()].filter(d => d >= 1 && d <= 6).sort((a, b) => a - b),
      confidence: Math.min(1, Number((p.total / 6).toFixed(2)))
    }))
    .sort((a, b) => b.total - a.total || b.days.length - a.days.length);
}

/** De los raites candidatos de una misma fecha elige el que sale más cerca de la hora acostumbrada. */
function elegirRaite(candidatos, minutosObjetivo) {
  const dentro = candidatos
    .filter(c => Math.abs(Number(c.minutes) - minutosObjetivo) <= VENTANA_MIN)
    .sort((a, b) => Math.abs(a.minutes - minutosObjetivo) - Math.abs(b.minutes - minutosObjetivo) || a.id - b.id);
  return dentro[0] || null;
}

// ── Servicio ────────────────────────────────────────────────────────────────────────────────

function createRitmo({ pool, readBody, json, requireAuth, requireCsrf, rateLimit, pushService }) {
  let cacheDemanda = { at: 0, data: null };

  const SQL_LOCAL = `(r.departure_at AT TIME ZONE '${TZ}')`;
  const SQL_CAMPOS = `r.id, r.driver_id, r.origin, r.direction, r.seats_total, r.departure_at,
    ${SQL_LOCAL}::date::text AS fecha,
    EXTRACT(ISODOW FROM ${SQL_LOCAL})::int AS dow,
    (EXTRACT(HOUR FROM ${SQL_LOCAL})*60 + EXTRACT(MINUTE FROM ${SQL_LOCAL}))::int AS minutes`;

  async function avisar(userId, titulo, cuerpo, destino = '/#ritmo') {
    try { await pushService.notifyUser(userId, titulo, cuerpo, destino); } catch { /* los avisos nunca revierten el grupo */ }
  }

  async function patrones(userId) {
    const { rows } = await pool.query(`SELECT r.origin, r.direction,
        EXTRACT(ISODOW FROM ${SQL_LOCAL})::int AS dow,
        (EXTRACT(HOUR FROM ${SQL_LOCAL})*60 + EXTRACT(MINUTE FROM ${SQL_LOCAL}))::int AS minutos,
        COUNT(*)::int AS n
      FROM reservations rs JOIN rides r ON r.id = rs.ride_id
      WHERE rs.passenger_id = $1 AND rs.status = 'confirmed' AND r.status <> 'cancelled'
        AND r.departure_at >= NOW() - INTERVAL '60 days' AND r.departure_at <= NOW()
      GROUP BY r.origin, r.direction, dow, minutos`, [userId]);
    const lista = detectarPatrones(rows);
    // Cuántos raites futuros cubren cada patrón, para mostrar de inmediato qué tan bien quedaría el grupo
    for (const p of lista) {
      const cobertura = await candidatosFuturos(pool, userId, p, p.days);
      const objetivo = aMinutos(p.time);
      const porFecha = new Map();
      for (const c of cobertura) {
        const mejor = elegirRaite(cobertura.filter(x => x.fecha === c.fecha), objetivo);
        if (mejor) porFecha.set(c.fecha, mejor);
      }
      p.coverage = { dates: porFecha.size };
    }
    return lista;
  }

  async function candidatosFuturos(db, userId, { origin, direction }, dias, bloquear = false) {
    const { rows } = await db.query(`SELECT ${SQL_CAMPOS},
        COALESCE((SELECT SUM(rs.seats) FROM reservations rs WHERE rs.ride_id = r.id AND rs.status = 'confirmed'), 0)::int AS ocupados,
        EXISTS (SELECT 1 FROM reservations rs WHERE rs.ride_id = r.id AND rs.passenger_id = $3 AND rs.status = 'confirmed') AS ya_reservado
      FROM rides r
      WHERE r.status = 'active' AND r.departure_at > NOW() AND r.departure_at < NOW() + INTERVAL '${HORIZONTE_DIAS} days'
        AND r.direction = $1 AND r.origin ILIKE $2 AND r.driver_id <> $3
        AND EXTRACT(ISODOW FROM ${SQL_LOCAL})::int = ANY($4::int[])
      ORDER BY r.departure_at ${bloquear ? 'FOR UPDATE OF r' : ''}`, [direction, origin, userId, dias]);
    return rows;
  }

  /** Reserva (dentro de la transacción del llamador) el mejor raite de cada fecha que aún no está cubierta. */
  async function cubrir(client, grupo, ausentes = new Set()) {
    const candidatos = await candidatosFuturos(client, grupo.user_id, grupo, grupo.days, true);
    const objetivo = aMinutos(grupo.time);
    const fechas = [...new Set(candidatos.map(c => c.fecha))];
    const resultado = { reservados: [], yaCubiertos: [], llenos: [], ausentes: [] };
    for (const fecha of fechas) {
      if (ausentes.has(fecha)) { resultado.ausentes.push(fecha); continue; }
      const delDia = candidatos.filter(c => c.fecha === fecha);
      const yaTiene = delDia.find(c => c.ya_reservado);
      if (yaTiene) {
        await client.query('INSERT INTO ritmo_reservas (grupo_id, ride_id) VALUES ($1,$2) ON CONFLICT DO NOTHING', [grupo.id, yaTiene.id]);
        resultado.yaCubiertos.push(fecha); continue;
      }
      const conLugar = delDia.filter(c => c.seats_total - c.ocupados >= 1);
      const mejor = elegirRaite(conLugar, objetivo);
      if (!mejor) { if (elegirRaite(delDia, objetivo)) resultado.llenos.push(fecha); continue; }
      await client.query(`INSERT INTO reservations (ride_id, passenger_id, seats, status, created_at)
        VALUES ($1,$2,1,'confirmed',NOW())
        ON CONFLICT (ride_id, passenger_id) DO UPDATE SET status='confirmed', seats=1, created_at=NOW()`, [mejor.id, grupo.user_id]);
      await client.query('INSERT INTO ritmo_reservas (grupo_id, ride_id) VALUES ($1,$2) ON CONFLICT DO NOTHING', [grupo.id, mejor.id]);
      await client.query("INSERT INTO eco_events (user_id, points, reason, created_at) VALUES ($1,15,'Lugar reservado en Ritmo',NOW())", [grupo.user_id]);
      resultado.reservados.push({ rideId: mejor.id, driverId: mejor.driver_id, fecha, hora: franja(mejor.minutes) });
    }
    return resultado;
  }

  async function ausenciasDe(db, grupoId) {
    const { rows } = await db.query('SELECT fecha::text AS fecha FROM ritmo_ausencias WHERE grupo_id = $1', [grupoId]);
    return new Set(rows.map(r => r.fecha));
  }

  async function avisarConductores(reservados, nombre) {
    const porConductor = new Map();
    for (const r of reservados) porConductor.set(r.driverId, (porConductor.get(r.driverId) || 0) + 1);
    await Promise.allSettled([...porConductor].map(([id, n]) => avisar(id, 'Nuevo integrante en tu grupo',
      `${nombre} reservó ${n} ${n === 1 ? 'viaje' : 'viajes'} contigo con Ritmo.`, '/#dashboard')));
  }

  async function crearGrupo(userId, nombre, cuerpo) {
    const origin = String(cuerpo.origin || '').trim().replace(/\s+/g, ' ').slice(0, 100);
    const direction = ['to_utp', 'from_utp'].includes(cuerpo.direction) ? cuerpo.direction : null;
    const minutos = aMinutos(cuerpo.time); const days = normalizarDias(cuerpo.days);
    if (origin.length < 2 || !direction || minutos === null || !days) {
      throw error('Indica zona, sentido, hora (HH:MM) y de uno a seis días entre lunes y sábado.', 400, 'DATOS_INVALIDOS');
    }
    const client = await pool.connect();
    let grupo, resultado;
    try {
      await client.query('BEGIN');
      // Serializa los grupos de una misma persona para respetar el límite y evitar duplicados
      await client.query('SELECT id FROM users WHERE id = $1 FOR UPDATE', [userId]);
      const activos = (await client.query("SELECT id, origin, direction, time FROM ritmo_grupos WHERE user_id=$1 AND status='active'", [userId])).rows;
      if (activos.length >= MAX_GRUPOS_ACTIVOS) throw error(`Puedes tener hasta ${MAX_GRUPOS_ACTIVOS} grupos activos.`, 409, 'LIMITE_GRUPOS');
      if (activos.some(g => g.origin.toLowerCase() === origin.toLowerCase() && g.direction === direction && franja(aMinutos(g.time)) === franja(minutos))) {
        throw error('Ya tienes un grupo activo con esa zona, sentido y horario.', 409, 'GRUPO_DUPLICADO');
      }
      const insertado = await client.query(`INSERT INTO ritmo_grupos (user_id, origin, direction, time, days)
        VALUES ($1,$2,$3,$4,$5) RETURNING id, user_id, origin, direction, time, days`, [userId, origin, direction, String(cuerpo.time), days]);
      grupo = insertado.rows[0];
      resultado = await cubrir(client, grupo);
      if (!resultado.reservados.length && !resultado.yaCubiertos.length) {
        throw error(resultado.llenos.length
          ? 'Los raites de ese horario ya no tienen lugares libres.'
          : 'Todavía no hay raites publicados que cubran ese horario en las próximas dos semanas.', 409, 'SIN_COBERTURA');
      }
      await client.query('COMMIT');
    } catch (e) {
      await client.query('ROLLBACK').catch(() => {});
      throw e;
    } finally { client.release(); }
    await avisarConductores(resultado.reservados, nombre);
    return { grupo: { id: grupo.id, origin, direction, time: grupo.time, days }, cobertura: resultado };
  }

  async function misGrupos(userId) {
    const { rows: grupos } = await pool.query(`SELECT id, origin, direction, time, days, created_at
      FROM ritmo_grupos WHERE user_id = $1 AND status = 'active' ORDER BY id DESC`, [userId]);
    for (const g of grupos) {
      const { rows } = await pool.query(`SELECT ${SQL_CAMPOS}, u.name AS conductor, rs.status AS reserva
        FROM ritmo_reservas rr JOIN rides r ON r.id = rr.ride_id JOIN users u ON u.id = r.driver_id
        LEFT JOIN reservations rs ON rs.ride_id = r.id AND rs.passenger_id = $2
        WHERE rr.grupo_id = $1 AND r.departure_at > NOW() ORDER BY r.departure_at`, [g.id, userId]);
      const ausentes = await ausenciasDe(pool, g.id);
      g.proximos = rows.map(r => ({ rideId: r.id, fecha: r.fecha, hora: franja(r.minutes), dia: NOMBRES_DIA[r.dow],
        conductor: r.conductor, estado: ausentes.has(r.fecha) || r.reserva !== 'confirmed' ? 'ausente' : 'confirmado' }));
      g.ausentes = [...ausentes].sort();
    }
    return grupos;
  }

  async function grupoDe(db, id, userId) {
    const g = (await db.query("SELECT * FROM ritmo_grupos WHERE id = $1 AND status = 'active'", [id])).rows[0];
    if (!g) throw error('El grupo no existe o ya terminó.', 404);
    if (Number(g.user_id) !== Number(userId)) throw error('Solo quien creó el grupo puede cambiarlo.', 403);
    return g;
  }

  async function registrarAusencia(userId, nombre, id, fecha) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(fecha || '')) || Number.isNaN(Date.parse(fecha))) throw error('La fecha debe tener formato AAAA-MM-DD.');
    const client = await pool.connect(); let conductor, hora;
    try {
      await client.query('BEGIN');
      await grupoDe(client, id, userId);
      const viaje = (await client.query(`SELECT ${SQL_CAMPOS} FROM ritmo_reservas rr JOIN rides r ON r.id = rr.ride_id
        WHERE rr.grupo_id = $1 AND ${SQL_LOCAL}::date = $2::date AND r.departure_at > NOW() FOR UPDATE OF r`, [id, fecha])).rows[0];
      if (!viaje) throw error('Esa fecha no corresponde a un viaje próximo de tu grupo.', 404);
      const nueva = await client.query('INSERT INTO ritmo_ausencias (grupo_id, fecha) VALUES ($1,$2) ON CONFLICT DO NOTHING', [id, fecha]);
      if (!nueva.rowCount) throw error('Ya registraste esa ausencia.', 409);
      await client.query("UPDATE reservations SET status='cancelled' WHERE ride_id=$1 AND passenger_id=$2 AND status='confirmed'", [viaje.id, userId]);
      conductor = viaje.driver_id; hora = franja(viaje.minutes);
      await client.query('COMMIT');
    } catch (e) { await client.query('ROLLBACK').catch(() => {}); throw e; }
    finally { client.release(); }
    await avisar(conductor, 'Un integrante no viajará', `${nombre} no viajará el ${fecha} a las ${hora}. Tienes un lugar libre.`, '/#dashboard');
    return { ok: true, fecha };
  }

  async function sincronizar(userId, nombre, id) {
    const client = await pool.connect(); let resultado;
    try {
      await client.query('BEGIN');
      const g = await grupoDe(client, id, userId);
      resultado = await cubrir(client, g, await ausenciasDe(client, id));
      await client.query('COMMIT');
    } catch (e) { await client.query('ROLLBACK').catch(() => {}); throw e; }
    finally { client.release(); }
    await avisarConductores(resultado.reservados, nombre);
    return { cobertura: resultado };
  }

  async function salirDelGrupo(userId, nombre, id) {
    const client = await pool.connect(); let conductores = [];
    try {
      await client.query('BEGIN');
      await grupoDe(client, id, userId);
      const cancelados = await client.query(`UPDATE reservations rs SET status='cancelled'
        FROM ritmo_reservas rr JOIN rides r ON r.id = rr.ride_id
        WHERE rr.grupo_id = $1 AND rs.ride_id = rr.ride_id AND rs.passenger_id = $2 AND rs.status='confirmed' AND r.departure_at > NOW()
        RETURNING r.driver_id`, [id, userId]);
      conductores = [...new Set(cancelados.rows.map(r => r.driver_id))];
      await client.query("UPDATE ritmo_grupos SET status='ended', ended_at=NOW() WHERE id=$1", [id]);
      await client.query('COMMIT');
      return { ok: true, cancelados: cancelados.rowCount, avisar: conductores };
    } catch (e) { await client.query('ROLLBACK').catch(() => {}); throw e; }
    finally { client.release(); }
  }

  async function demanda() {
    if (cacheDemanda.data && Date.now() - cacheDemanda.at < 60_000) return cacheDemanda.data;
    const { rows } = await pool.query(`SELECT r.origin, r.direction,
        EXTRACT(ISODOW FROM ${SQL_LOCAL})::int AS dow,
        (EXTRACT(HOUR FROM ${SQL_LOCAL})*60 + EXTRACT(MINUTE FROM ${SQL_LOCAL}))::int AS minutos,
        SUM(r.seats_total)::int AS ofrecidos,
        COALESCE(SUM((SELECT SUM(rs.seats) FROM reservations rs WHERE rs.ride_id = r.id AND rs.status='confirmed')),0)::int AS ocupados
      FROM rides r WHERE r.status='active' AND r.departure_at > NOW() AND r.departure_at < NOW() + INTERVAL '7 days'
      GROUP BY r.origin, r.direction, dow, minutos`);
    const mapa = new Map();
    for (const f of rows) {
      const slot = franja(f.minutos), clave = `${f.origin.toLowerCase()}|${f.direction}|${slot}`;
      const x = mapa.get(clave) || { origin: f.origin, direction: f.direction, time: slot, ofrecidos: 0, ocupados: 0 };
      x.ofrecidos += f.ofrecidos; x.ocupados += f.ocupados; mapa.set(clave, x);
    }
    const lista = [...mapa.values()].map(x => ({ ...x, libres: x.ofrecidos - x.ocupados,
      ocupacion: x.ofrecidos ? Number((x.ocupados / x.ofrecidos).toFixed(2)) : 0 }))
      .sort((a, b) => b.ocupacion - a.ocupacion || a.time.localeCompare(b.time)).slice(0, 40);
    cacheDemanda = { at: Date.now(), data: lista };
    return lista;
  }

  async function handle(req, res, url, ip) {
    const ruta = url.pathname;
    if (!ruta.startsWith('/api/ritmo/')) return false;
    try {
      if (ruta === '/api/ritmo/demanda' && req.method === 'GET') { json(res, 200, { demanda: await demanda() }); return true; }
      const s = await requireAuth(req, res); if (!s) return true;
      const userId = s.row.user_id, nombre = s.row.name || 'Un estudiante';
      if (ruta === '/api/ritmo/patron' && req.method === 'GET') { json(res, 200, { patrones: await patrones(userId) }); return true; }
      if (ruta === '/api/ritmo/grupos' && req.method === 'GET') { json(res, 200, { grupos: await misGrupos(userId) }); return true; }
      if (req.method !== 'GET' && !requireCsrf(req, res, s)) return true;
      if (!rateLimit(ip, 'ritmo', 40, 60 * 60000)) { json(res, 429, { error: 'Límite temporal de cambios en Ritmo.' }); return true; }
      if (ruta === '/api/ritmo/grupos' && req.method === 'POST') {
        const salida = await crearGrupo(userId, nombre, await readBody(req)); cacheDemanda.at = 0;
        json(res, 201, salida); return true;
      }
      const m = ruta.match(/^\/api\/ritmo\/grupos\/(\d+)(?:\/(ausencias|sincronizar))?$/);
      if (m) {
        const id = Number(m[1]);
        if (m[2] === 'ausencias' && req.method === 'POST') { json(res, 201, await registrarAusencia(userId, nombre, id, (await readBody(req)).date)); cacheDemanda.at = 0; return true; }
        if (m[2] === 'sincronizar' && req.method === 'POST') { json(res, 200, await sincronizar(userId, nombre, id)); cacheDemanda.at = 0; return true; }
        if (!m[2] && req.method === 'DELETE') {
          const salida = await salirDelGrupo(userId, nombre, id); cacheDemanda.at = 0;
          await Promise.allSettled(salida.avisar.map(c => avisar(c, 'Un integrante salió del grupo', `${nombre} dejó su grupo de Ritmo. Tienes lugares libres.`, '/#dashboard')));
          json(res, 200, { ok: true, cancelados: salida.cancelados }); return true;
        }
      }
      json(res, 404, { error: 'Ruta de Ritmo no encontrada.' }); return true;
    } catch (e) {
      if (e.status) { json(res, e.status, { error: e.message, code: e.code }); return true; }
      throw e;
    }
  }

  return { handle, patrones, demanda };
}

module.exports = { createRitmo, franja, aMinutos, normalizarDias, detectarPatrones, elegirRaite, VENTANA_MIN, HORIZONTE_DIAS };
