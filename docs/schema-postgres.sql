-- Rodando UTP GreenShare v7.0: esquema PostgreSQL/Neon unificado.
-- Idempotente: ejecutar de nuevo NO borra información.
-- Las columnas nuevas se agregan con ALTER TABLE ... IF NOT EXISTS para conservar datos.
CREATE TABLE IF NOT EXISTS users (
  id BIGSERIAL PRIMARY KEY,
  name VARCHAR(100) NOT NULL,
  student_id VARCHAR(30) UNIQUE NOT NULL,
  email VARCHAR(150) UNIQUE NOT NULL,
  career VARCHAR(100) NOT NULL,
  password_hash TEXT NOT NULL,
  verified BOOLEAN NOT NULL DEFAULT FALSE,
  role VARCHAR(20) NOT NULL DEFAULT 'user' CHECK (role IN ('user','admin')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS sessions (
  id BIGSERIAL PRIMARY KEY,
  user_id BIGINT REFERENCES users(id) ON DELETE CASCADE,
  token_hash TEXT UNIQUE NOT NULL,
  csrf_token TEXT NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS rides (
  id BIGSERIAL PRIMARY KEY,
  driver_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  origin VARCHAR(100) NOT NULL,
  pickup_point VARCHAR(150) NOT NULL,
  destination VARCHAR(150) NOT NULL DEFAULT 'Universidad Tecnológica de Puebla',
  departure_at TIMESTAMPTZ NOT NULL,
  seats_total INTEGER NOT NULL CHECK (seats_total BETWEEN 1 AND 6),
  contribution_cents INTEGER NOT NULL CHECK (contribution_cents >= 0),
  vehicle VARCHAR(100) NOT NULL,
  color VARCHAR(50) NOT NULL,
  plate_last4 VARCHAR(4) NOT NULL,
  notes TEXT NOT NULL DEFAULT '',
  route_type VARCHAR(20) NOT NULL DEFAULT 'direct' CHECK (route_type IN ('direct','connection')),
  connection_hub VARCHAR(100) NOT NULL DEFAULT '',
  parking_eligible BOOLEAN NOT NULL DEFAULT FALSE,
  parking_code TEXT NOT NULL DEFAULT '',
  parking_generated_at TIMESTAMPTZ,
  status VARCHAR(20) NOT NULL DEFAULT 'active' CHECK (status IN ('active','cancelled','completed')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Migraciones seguras de rutas: sentido del viaje, placas completas y geolocalización.
ALTER TABLE rides ADD COLUMN IF NOT EXISTS direction VARCHAR(20) NOT NULL DEFAULT 'to_utp';
ALTER TABLE rides ADD COLUMN IF NOT EXISTS plate_full VARCHAR(16) NOT NULL DEFAULT '';
ALTER TABLE rides ADD COLUMN IF NOT EXISTS origin_lat DOUBLE PRECISION;
ALTER TABLE rides ADD COLUMN IF NOT EXISTS origin_lng DOUBLE PRECISION;
ALTER TABLE rides ADD COLUMN IF NOT EXISTS destination_lat DOUBLE PRECISION;
ALTER TABLE rides ADD COLUMN IF NOT EXISTS destination_lng DOUBLE PRECISION;
ALTER TABLE rides ADD COLUMN IF NOT EXISTS pickup_lat DOUBLE PRECISION;
ALTER TABLE rides ADD COLUMN IF NOT EXISTS pickup_lng DOUBLE PRECISION;

-- Pases emitidos. Se conserva rides.parking_code por compatibilidad con pases históricos.
CREATE TABLE IF NOT EXISTS parking_passes (
  id BIGSERIAL PRIMARY KEY,
  ride_id BIGINT NOT NULL UNIQUE REFERENCES rides(id) ON DELETE CASCADE,
  code TEXT NOT NULL UNIQUE,
  status VARCHAR(20) NOT NULL DEFAULT 'active' CHECK (status IN ('active','cancelled')),
  generated_by BIGINT REFERENCES users(id) ON DELETE SET NULL,
  generated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  cancelled_at TIMESTAMPTZ
);

-- Migra pases ya emitidos sin crear folios nuevos.
INSERT INTO parking_passes (ride_id, code, status, generated_at)
SELECT id, parking_code, 'active', COALESCE(parking_generated_at, NOW())
FROM rides
WHERE parking_code <> ''
ON CONFLICT (ride_id) DO NOTHING;

CREATE TABLE IF NOT EXISTS reservations (
  id BIGSERIAL PRIMARY KEY,
  ride_id BIGINT NOT NULL REFERENCES rides(id) ON DELETE CASCADE,
  passenger_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  seats INTEGER NOT NULL CHECK (seats BETWEEN 1 AND 3),
  status VARCHAR(20) NOT NULL DEFAULT 'confirmed' CHECK (status IN ('confirmed','cancelled')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (ride_id, passenger_id)
);

CREATE TABLE IF NOT EXISTS eco_events (
  id BIGSERIAL PRIMARY KEY,
  user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  points INTEGER NOT NULL,
  reason VARCHAR(150) NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_rides_departure ON rides(departure_at);
CREATE INDEX IF NOT EXISTS idx_reservations_ride ON reservations(ride_id);
CREATE INDEX IF NOT EXISTS idx_eco_events_user ON eco_events(user_id);
CREATE INDEX IF NOT EXISTS idx_sessions_token ON sessions(token_hash);
CREATE UNIQUE INDEX IF NOT EXISTS idx_rides_parking_code ON rides(parking_code) WHERE parking_code <> '';
CREATE INDEX IF NOT EXISTS idx_rides_direction ON rides(direction, departure_at);
CREATE INDEX IF NOT EXISTS idx_rides_pickup_coords ON rides(pickup_lat, pickup_lng) WHERE pickup_lat IS NOT NULL AND pickup_lng IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_parking_passes_code ON parking_passes(code);


-- Suscripciones por dispositivo. Una cuenta puede tener varias.
CREATE TABLE IF NOT EXISTS push_subscriptions (
  id BIGSERIAL PRIMARY KEY,
  user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  endpoint TEXT NOT NULL UNIQUE,
  subscription JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_push_subscriptions_user ON push_subscriptions(user_id);

-- Bandeja de notificaciones consultable dentro de Rodando UTP.
CREATE TABLE IF NOT EXISTS app_notifications (
  id BIGSERIAL PRIMARY KEY,
  user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title VARCHAR(90) NOT NULL,
  body VARCHAR(230) NOT NULL,
  target_url VARCHAR(180) NOT NULL DEFAULT '/#avisos',
  is_read BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_app_notifications_user_date
  ON app_notifications(user_id, created_at DESC);

-- Integración 7.0: seguimiento en vivo. Solo se conserva la última posición;
-- no se crea un historial de geolocalización del estudiante.
CREATE TABLE IF NOT EXISTS live_trips (
  id BIGSERIAL PRIMARY KEY,
  ride_id BIGINT NOT NULL UNIQUE REFERENCES rides(id) ON DELETE CASCADE,
  status VARCHAR(20) NOT NULL DEFAULT 'en_camino'
    CHECK (status IN ('en_camino','recogiendo','en_ruta','finalizado')),
  lat DOUBLE PRECISION CHECK (lat IS NULL OR lat BETWEEN -90 AND 90),
  lng DOUBLE PRECISION CHECK (lng IS NULL OR lng BETWEEN -180 AND 180),
  accuracy_m DOUBLE PRECISION CHECK (accuracy_m IS NULL OR accuracy_m BETWEEN 0 AND 1000),
  speed_ms DOUBLE PRECISION CHECK (speed_ms IS NULL OR speed_ms BETWEEN 0 AND 60),
  heading DOUBLE PRECISION CHECK (heading IS NULL OR heading BETWEEN 0 AND 360),
  consent_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  ended_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_live_trips_active ON live_trips(status, updated_at)
  WHERE status <> 'finalizado';

-- Dispositivos GPS autorizados por el conductor. Solo se guarda el SHA-256 del token.
CREATE TABLE IF NOT EXISTS live_devices (
  id BIGSERIAL PRIMARY KEY,
  ride_id BIGINT NOT NULL REFERENCES rides(id) ON DELETE CASCADE,
  token_hash TEXT UNIQUE NOT NULL,
  label VARCHAR(60) NOT NULL DEFAULT 'Dispositivo IoT',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_seen_at TIMESTAMPTZ,
  revoked_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_live_devices_ride ON live_devices(ride_id, revoked_at);

-- Solicitudes realizadas cuando el conductor ya está en camino. Aceptarlas
-- crea/reactiva una reservación real dentro de la misma transacción.
CREATE TABLE IF NOT EXISTS live_seat_requests (
  id BIGSERIAL PRIMARY KEY,
  ride_id BIGINT NOT NULL REFERENCES rides(id) ON DELETE CASCADE,
  passenger_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  seats INTEGER NOT NULL CHECK (seats BETWEEN 1 AND 3),
  pickup_label VARCHAR(120) NOT NULL,
  pickup_lat DOUBLE PRECISION CHECK (pickup_lat IS NULL OR pickup_lat BETWEEN -90 AND 90),
  pickup_lng DOUBLE PRECISION CHECK (pickup_lng IS NULL OR pickup_lng BETWEEN -180 AND 180),
  status VARCHAR(20) NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending','accepted','rejected','cancelled')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  responded_at TIMESTAMPTZ
);
-- Aviso "ya te espero": una sola notificación por viaje y pasajero confirmado.
CREATE TABLE IF NOT EXISTS live_arrival_notices (
  id BIGSERIAL PRIMARY KEY,
  ride_id BIGINT NOT NULL REFERENCES rides(id) ON DELETE CASCADE,
  user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  code VARCHAR(12) NOT NULL DEFAULT 'arrived' CHECK (code = 'arrived'),
  sent_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (ride_id, user_id, code)
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_live_request_pending
  ON live_seat_requests(ride_id, passenger_id) WHERE status='pending';
CREATE INDEX IF NOT EXISTS idx_live_request_driver
  ON live_seat_requests(ride_id, status, created_at);

-- Evita repetir el mismo aviso de proximidad en un recorrido.
CREATE TABLE IF NOT EXISTS live_proximity_notices (
  id BIGSERIAL PRIMARY KEY,
  ride_id BIGINT NOT NULL REFERENCES rides(id) ON DELETE CASCADE,
  user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  proximity_code VARCHAR(12) NOT NULL CHECK (proximity_code IN ('yellow','orange','red')),
  sent_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (ride_id, user_id, proximity_code)
);

-- Rodando Plus: pasarela de pago simplificada. Solo se guardan los últimos 4 dígitos,
-- nunca un número completo ni datos de una tarjeta real.
CREATE TABLE IF NOT EXISTS memberships (
  id BIGSERIAL PRIMARY KEY,
  folio VARCHAR(20) UNIQUE NOT NULL,
  user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  plan VARCHAR(40) NOT NULL,
  amount_cents INTEGER NOT NULL CHECK (amount_cents >= 0),
  card_last4 CHAR(4) NOT NULL,
  receipt_token TEXT UNIQUE NOT NULL,
  status VARCHAR(20) NOT NULL DEFAULT 'active' CHECK (status IN ('active','cancelled','expired')),
  email_status VARCHAR(20) NOT NULL DEFAULT 'pending' CHECK (email_status IN ('pending','sent','error')),
  starts_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at TIMESTAMPTZ NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_memberships_one_active ON memberships(user_id) WHERE status='active';
CREATE INDEX IF NOT EXISTS idx_memberships_user ON memberships(user_id, id DESC);

-- Vehículo registrado del conductor: una vez dado de alta, sus viajes lo usan sin volver a capturarlo.
CREATE TABLE IF NOT EXISTS vehicles (
  user_id BIGINT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  model VARCHAR(60) NOT NULL,
  color VARCHAR(30) NOT NULL,
  plate_full VARCHAR(12) NOT NULL CHECK (char_length(plate_full) >= 4),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
-- Quienes ya publicaron viajes conservan el vehículo de su viaje más reciente.
INSERT INTO vehicles (user_id, model, color, plate_full)
SELECT DISTINCT ON (driver_id) driver_id, LEFT(vehicle, 60), LEFT(color, 30), UPPER(LEFT(CASE WHEN plate_full <> '' THEN plate_full ELSE plate_last4 END, 12))
FROM rides WHERE char_length(CASE WHEN plate_full <> '' THEN plate_full ELSE plate_last4 END) >= 4
ORDER BY driver_id, created_at DESC
ON CONFLICT (user_id) DO NOTHING;

-- Ritmo: grupos de raite recurrentes (hábito semanal confirmado por el estudiante).
CREATE TABLE IF NOT EXISTS ritmo_grupos (
  id BIGSERIAL PRIMARY KEY,
  user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  origin VARCHAR(100) NOT NULL,
  direction VARCHAR(20) NOT NULL CHECK (direction IN ('to_utp','from_utp')),
  time VARCHAR(5) NOT NULL,
  days SMALLINT[] NOT NULL,
  status VARCHAR(10) NOT NULL DEFAULT 'active' CHECK (status IN ('active','ended')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  ended_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_ritmo_grupos_user ON ritmo_grupos(user_id, status);
CREATE TABLE IF NOT EXISTS ritmo_reservas (
  grupo_id BIGINT NOT NULL REFERENCES ritmo_grupos(id) ON DELETE CASCADE,
  ride_id BIGINT NOT NULL REFERENCES rides(id) ON DELETE CASCADE,
  PRIMARY KEY (grupo_id, ride_id)
);
CREATE TABLE IF NOT EXISTS ritmo_ausencias (
  grupo_id BIGINT NOT NULL REFERENCES ritmo_grupos(id) ON DELETE CASCADE,
  fecha DATE NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (grupo_id, fecha)
);

-- Las lecturas por Wi-Fi dentro de edificios llegan con cientos de metros de error: se amplía el límite de 100 a 1000 m.
ALTER TABLE live_trips DROP CONSTRAINT IF EXISTS live_trips_accuracy_m_check;
ALTER TABLE live_trips ADD CONSTRAINT live_trips_accuracy_m_check CHECK (accuracy_m IS NULL OR accuracy_m BETWEEN 0 AND 1000);
