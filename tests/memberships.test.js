'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createMemberships, receiptHtml, publicMembership, publicPlans, PLANS } = require('../lib/memberships');

test('los planes son económicos y tienen vigencia explícita', () => {
  assert.equal(PLANS['plus-mensual'].cents, 3900);
  assert.equal(PLANS['plus-mensual'].days, 30);
  assert.equal(PLANS['plus-cuatrimestral'].cents, 9900);
  assert.equal(PLANS['plus-cuatrimestral'].days, 120);
  assert.deepEqual(publicPlans().map(p => p.id), ['plus-mensual', 'plus-cuatrimestral']);
});

test('la vista pública nunca expone datos sensibles de la tarjeta', () => {
  const view = publicMembership({
    folio: 'RP-ABC123', plan: 'plus-mensual', amount_cents: 3900, card_last4: '4242',
    starts_at: '2026-11-26T00:00:00Z', expires_at: '2026-12-26T00:00:00Z',
    status: 'active', email_status: 'pending', receipt_token: 't'.repeat(24)
  });
  assert.equal(view.planName, 'Rodando Plus · Mensual');
  assert.equal(view.amountCents, 3900);
  assert.equal(view.cardLast4, '4242');
  assert.equal(view.receiptUrl, `/api/membership/receipt/${'t'.repeat(24)}`);
  assert.ok(!JSON.stringify(view).includes('receipt_token'));
  assert.equal(publicMembership(null), null);
});

test('el recibo indica que el pago es simulado y escapa contenido', () => {
  const html = receiptHtml({
    folio: 'RP-A&B', name: '<Ana>', email: 'ana@utpuebla.edu.mx', plan: 'plus-mensual',
    card_last4: '4242', amount_cents: 3900,
    starts_at: '2026-11-26T00:00:00Z', expires_at: '2026-12-26T00:00:00Z', status: 'active'
  });
  assert.match(html, /Pago simulado/);
  assert.match(html, /no se realizó ningún cargo/);
  assert.match(html, /\$39\.00 MXN/);
  assert.match(html, /RP-A&amp;B/);
  assert.match(html, /&lt;Ana&gt;/);
});

function harness({ active = null, body = { plan: 'plus-mensual', cardLast4: '4242' } } = {}) {
  const written = [];
  const row = {
    id: 1, folio: 'RP-TEST01', plan: body.plan || 'plus-mensual', amount_cents: PLANS[body.plan]?.cents || 3900,
    card_last4: body.cardLast4 || '4242', receipt_token: 'r'.repeat(24), status: 'active',
    email_status: 'pending', starts_at: '2026-11-26T00:00:00Z', expires_at: '2026-12-26T00:00:00Z'
  };
  const query = async (sql, params = []) => {
    if (sql.includes('FROM memberships WHERE user_id=$1 AND status')) return { rows: active ? [active] : [] };
    if (sql.includes('ORDER BY id DESC LIMIT 1')) return { rows: active ? [active] : [] };
    if (sql.includes('COUNT(*)::int')) return { rows: [{ n: 0 }] };
    if (sql.includes('WHERE m.receipt_token=$1')) return { rows: [{ ...row, name: 'Ana', email: 'ana@utpuebla.edu.mx' }] };
    if (sql.trimStart().startsWith('INSERT INTO memberships')) { written.push(params); return { rows: [row] }; }
    if (sql.startsWith('UPDATE memberships SET status=\'cancelled\'')) return { rowCount: 1 };
    return { rows: [], rowCount: 0 };
  };
  const pool = { query, connect: async () => ({ query, release() {} }) };
  const res = { statusCode: null, payload: null, headers: {}, setHeader(k, v) { this.headers[k] = v; }, end(body) { this.body = body; } };
  const json = (r, status, payload) => { r.statusCode = status; r.payload = payload; };
  const errorWithStatus = (message, status = 400) => Object.assign(new Error(message), { status });
  const memberships = createMemberships({
    pool, requireAuth: async () => ({ row: { user_id: 1, name: 'Ana', email: 'ana@utpuebla.edu.mx', csrf_token: 'abc' } }),
    requireCsrf: () => true, json, readBody: async () => body, rateLimit: () => true,
    randomToken: n => 'A'.repeat(n), appBaseUrl: () => 'https://example.onrender.com', errorWithStatus,
    sendMail: null
  });
  return { memberships, res, written, row };
}

test('la pasarela crea la membresía con el precio del plan y responde 201', async () => {
  const { memberships, res, written } = harness();
  const handled = await memberships.handle({ method: 'POST' }, res, new URL('https://x.test/api/membership'), '127.0.0.1');
  assert.equal(handled, true);
  assert.equal(res.statusCode, 201);
  assert.equal(res.payload.membership.planName, 'Rodando Plus · Mensual');
  assert.equal(written[0][3], 3900);
  assert.equal(written[0][4], '4242');
});

test('no se pueden acumular dos membresías activas', async () => {
  const { memberships } = harness({ active: { id: 9 } });
  await assert.rejects(
    memberships.handle({ method: 'POST' }, { statusCode: null, setHeader() {}, end() {} }, new URL('https://x.test/api/membership'), '127.0.0.1'),
    error => error.status === 409
  );
});

test('los planes se consultan sin autenticación y el recibo no se cachea', async () => {
  const { memberships, res } = harness();
  await memberships.handle({ method: 'GET' }, res, new URL('https://x.test/api/membership/plans'), '127.0.0.1');
  assert.equal(res.statusCode, 200);
  assert.equal(res.payload.simulated, true);
  const receiptRes = { statusCode: null, headers: {}, setHeader(k, v) { this.headers[k] = v; }, end(body) { this.body = body; } };
  await memberships.handle({ method: 'GET' }, receiptRes, new URL(`https://x.test/api/membership/receipt/${'r'.repeat(24)}`), '127.0.0.1');
  assert.equal(receiptRes.statusCode, 200);
  assert.equal(receiptRes.headers['Cache-Control'], 'no-store');
  assert.match(receiptRes.body, /Pago simulado/);
});
