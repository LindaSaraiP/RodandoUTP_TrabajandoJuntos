'use strict';

(() => {
  const $ = selector => document.querySelector(selector);
  const seccion = $('#ritmo');
  if (!seccion) return;
  const DIAS = [['L', 1, 'Lunes'], ['M', 2, 'Martes'], ['X', 3, 'Miércoles'], ['J', 4, 'Jueves'], ['V', 5, 'Viernes'], ['S', 6, 'Sábado']];
  const el = {
    estado: $('#ritmoState'), patrones: $('#ritmoPatrones'), form: $('#ritmoForm'), origen: $('#ritmoOrigen'), sentido: $('#ritmoSentido'),
    hora: $('#ritmoHora'), dias: $('#ritmoDias'), crear: $('#ritmoCrear'), mensaje: $('#ritmoMensaje'), grupos: $('#ritmoGrupos'), demanda: $('#ritmoDemanda')
  };
  const state = { user: null, csrf: '', dias: new Set() };
  const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const sentido = d => d === 'from_utp' ? 'Desde la UTP' : 'Hacia la UTP';
  const nombresDias = lista => lista.map(n => DIAS.find(d => d[1] === n)?.[2].slice(0, 3)).join(', ');

  async function api(ruta, { method = 'GET', body } = {}) {
    const headers = {}; if (body) headers['Content-Type'] = 'application/json';
    if (method !== 'GET' && state.csrf) headers['X-CSRF-Token'] = state.csrf;
    const r = await fetch(ruta, { method, headers, body: body ? JSON.stringify(body) : undefined, credentials: 'same-origin' });
    const datos = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(datos.error || `Error ${r.status}`);
    return datos;
  }

  function pintarDias() {
    el.dias.innerHTML = DIAS.map(([letra, n, nombre]) =>
      `<button type="button" data-dia="${n}" aria-pressed="${state.dias.has(n)}" aria-label="${nombre}">${letra}</button>`).join('');
  }
  el.dias.addEventListener('click', e => {
    const b = e.target.closest('button[data-dia]'); if (!b) return;
    const n = Number(b.dataset.dia); state.dias.has(n) ? state.dias.delete(n) : state.dias.add(n); pintarDias();
  });

  function usarPatron(p) {
    el.origen.value = p.origin; el.sentido.value = p.direction; el.hora.value = p.time;
    state.dias = new Set(p.days); pintarDias(); el.form.hidden = false;
    el.form.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }

  async function cargarPatrones() {
    const { patrones } = await api('/api/ritmo/patron');
    if (!patrones.length) {
      el.patrones.innerHTML = '<p class="helper small">Aún no detectamos un patrón. Reserva dos viajes a una hora parecida y aparecerá aquí, o arma tu grupo a mano.</p>';
      el.form.hidden = false; if (!state.dias.size) { state.dias = new Set([1, 2, 3, 4, 5]); pintarDias(); } return;
    }
    el.patrones.innerHTML = patrones.slice(0, 3).map((p, i) => `<div class="ritmo-patron">
      <strong>${esc(p.origin)} · ${sentido(p.direction)} · ${esc(p.time)}</strong>
      <small>${nombresDias(p.days)} · ${p.total} reservas en los últimos 60 días · hoy hay raites en ${p.coverage?.dates ?? 0} de las próximas fechas</small>
      <button class="pill-btn outline mini" type="button" data-patron="${i}">Armar grupo con este hábito</button></div>`).join('');
    el.patrones.querySelectorAll('[data-patron]').forEach(b => b.addEventListener('click', () => { el.mensaje.textContent = ''; usarPatron(patrones[Number(b.dataset.patron)]); }));
    usarPatron(patrones[0]); el.form.hidden = true;
  }

  async function cargarGrupos() {
    const { grupos } = await api('/api/ritmo/grupos');
    if (!grupos.length) { el.grupos.innerHTML = '<p class="helper small">Todavía no tienes grupos activos.</p>'; return; }
    el.grupos.innerHTML = grupos.map(g => `<div class="ritmo-grupo" data-grupo="${g.id}">
      <h3>${esc(g.origin)} · ${sentido(g.direction)} · ${esc(g.time)}</h3>
      <small class="helper">${nombresDias(g.days)}</small>
      <ul class="ritmo-viajes">${g.proximos.map(v => `<li class="${v.estado === 'ausente' ? 'ausente' : ''}">
        <span>${esc(v.dia)} ${esc(v.fecha)} · ${esc(v.hora)} · ${esc(v.conductor)}</span>
        ${v.estado === 'confirmado' ? `<button class="pill-btn outline mini" type="button" data-ausencia="${esc(v.fecha)}">No viajaré</button>` : '<em>Aviso enviado</em>'}</li>`).join('') || '<li>Sin viajes próximos.</li>'}</ul>
      <div class="ritmo-acciones">
        <button class="pill-btn outline mini" type="button" data-sync>Buscar nuevos raites</button>
        <button class="pill-btn outline mini" type="button" data-salir>Salir del grupo</button></div></div>`).join('');
  }

  async function cargarDemanda() {
    const { demanda } = await api('/api/ritmo/demanda');
    el.demanda.innerHTML = demanda.length ? demanda.slice(0, 8).map(d => `<div class="ritmo-demanda-fila">
      <span><strong>${esc(d.origin)} · ${esc(d.time)}</strong><em>${d.libres} libres de ${d.ofrecidos}</em></span>
      <div class="ritmo-barra" role="img" aria-label="Ocupación ${Math.round(d.ocupacion * 100)} por ciento"><i class="${d.ocupacion >= .8 ? 'alta' : ''}" style="width:${Math.round(d.ocupacion * 100)}%"></i></div>
      <small>${sentido(d.direction)}</small></div>`).join('') : '<p class="helper small">No hay viajes publicados esta semana.</p>';
  }

  async function refrescar() {
    if (!state.user) { el.estado.textContent = 'Inicia sesión para ver tu ritmo'; el.form.hidden = true; await cargarDemanda().catch(() => {}); return; }
    el.estado.textContent = 'Ritmo activo';
    await Promise.allSettled([cargarPatrones(), cargarGrupos(), cargarDemanda()]);
  }

  el.form.addEventListener('submit', async e => {
    e.preventDefault(); el.crear.disabled = true; el.mensaje.textContent = 'Buscando raites y reservando…';
    try {
      const r = await api('/api/ritmo/grupos', { method: 'POST', body: { origin: el.origen.value, direction: el.sentido.value, time: el.hora.value, days: [...state.dias] } });
      const c = r.cobertura;
      el.mensaje.textContent = `Grupo creado: ${c.reservados.length} ${c.reservados.length === 1 ? 'viaje reservado' : 'viajes reservados'}`
        + (c.llenos.length ? `; sin lugar en ${c.llenos.length} ${c.llenos.length === 1 ? 'fecha' : 'fechas'}` : '') + '.';
      await refrescar();
    } catch (err) { el.mensaje.textContent = err.message; }
    finally { el.crear.disabled = false; }
  });

  el.grupos.addEventListener('click', async e => {
    const caja = e.target.closest('[data-grupo]'); if (!caja) return; const id = caja.dataset.grupo;
    const ausencia = e.target.closest('[data-ausencia]');
    try {
      if (ausencia) await api(`/api/ritmo/grupos/${id}/ausencias`, { method: 'POST', body: { date: ausencia.dataset.ausencia } });
      else if (e.target.closest('[data-sync]')) await api(`/api/ritmo/grupos/${id}/sincronizar`, { method: 'POST', body: {} });
      else if (e.target.closest('[data-salir]')) await api(`/api/ritmo/grupos/${id}`, { method: 'DELETE' });
      else return;
      await refrescar();
    } catch (err) { el.mensaje.textContent = err.message; }
  });

  window.addEventListener('rodando:session', ev => { state.user = ev.detail?.user || null; state.csrf = ev.detail?.csrfToken || ''; refrescar(); });
  api('/api/session').then(d => { state.user = d.user; state.csrf = d.csrfToken; return refrescar(); }).catch(() => {});
  pintarDias();
})();
