// ============ Configuración (la clave "publishable" es pública por diseño; la seguridad la dan el login y las reglas RLS) ============
const SUPABASE_URL = 'https://rxanzqktjnfgfjbutuhj.supabase.co';
const SUPABASE_KEY = 'sb_publishable_gWQN1KMc8FdNRElSLz_7_Q_wFeVetuu';

const sb = window.supabase.createClient(SUPABASE_URL, SUPABASE_KEY);
const MESES = ['ENE', 'FEB', 'MAR', 'ABR', 'MAY', 'JUN', 'JUL', 'AGO', 'SEP', 'OCT', 'NOV', 'DIC'];
const GRUPOS = [
  { id: 'INGRESO', titulo: 'Ingresos' },
  { id: 'FIJO', titulo: 'Fijos' },
  { id: 'TARJETA', titulo: 'Tarjetas' },
  { id: 'VARIABLE', titulo: 'Variables' },
];

const state = {
  user: null, rol: null,
  anios: [], anio: null,
  conceptos: [], cmap: new Map(), tarjetas: [], montos: new Map(), meses: new Map(),
  colapsados: new Set(),
  filtro: new Set(),   // vista por responsable; vacío = todos (no se guarda: siempre abre en "Todos")
  vista: 'anual',      // 'anual' | 'saldos'
  an: { ok: false, cargado: false, categorias: [], reglas: [], titulares: [], resumenes: [], consumos: [], sel: null, persona: '', abierta: null },
  nuevos: new Set(),   // conceptos agregados en esta sesión: se ven aunque todavía no tengan montos
  fuentes: [], fotos: [], fotoSaldos: new Map(), pagosSueltos: [], tarjetaMeses: new Map(), saldosOk: false,
  saldosMes: null, saldosAnio: null, fotoSel: null,
};
const esAdmin = () => state.rol === 'admin';
const $ = s => document.querySelector(s);

// ============ Utilidades ============
function el(tag, attrs, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (k === 'class') e.className = v;
    else if (k === 'value') e.value = v;
    else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else if (v === true) e.setAttribute(k, '');
    else if (v !== false && v != null) e.setAttribute(k, v);
  }
  for (const k of kids.flat()) {
    if (k == null || k === false) continue;
    e.append(k.nodeType ? k : document.createTextNode(String(k)));
  }
  return e;
}
const nf = new Intl.NumberFormat('es-AR', { maximumFractionDigits: 0 });
const nf2 = new Intl.NumberFormat('es-AR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const fmt = n => (n == null || Number.isNaN(n)) ? '' : (Math.round(n) === 0 ? '–' : nf.format(n));
const signCls = n => (n > 0 ? 'pos' : n < 0 ? 'neg' : '');

let toastT;
function toast(msg) {
  const t = $('#toast');
  t.textContent = msg; t.classList.add('show');
  clearTimeout(toastT); toastT = setTimeout(() => t.classList.remove('show'), 3500);
}
function fail(e) { console.error(e); toast('Error: ' + (e.message || e)); }

async function fetchAll(make) {
  let out = [], from = 0; const step = 1000;
  for (;;) {
    const { data, error } = await make().range(from, from + step - 1);
    if (error) throw error;
    out = out.concat(data);
    if (data.length < step) break;
    from += step;
  }
  return out;
}

// ============ Diálogos ============
function modal(title, body, buttons) {
  const d = $('#dlg');
  d.replaceChildren(
    el('h2', {}, title), body,
    el('div', { class: 'acts' }, buttons.map(b =>
      el('button', { class: 'btn ' + (b.kind || ''), type: 'button', onclick: async () => {
        if (b.keepOpen) { await b.run(); return; }
        const r = b.run ? await b.run() : undefined;
        if (r !== false) d.close();
      } }, b.text))),
  );
  if (!d.open) d.showModal();
  const first = d.querySelector('input,select');
  if (first) first.focus();
}
const closeModal = () => $('#dlg').close();
function field(label, input) { return el('div', { class: 'field' }, el('label', {}, label), input); }

// Fuentes públicas del dólar oficial (venta). Se prueban en orden; si ninguna responde, se carga a mano.
const FUENTES_DOLAR = [
  { nombre: 'DolarApi', url: 'https://dolarapi.com/v1/dolares/oficial', leer: j => j.venta },
  { nombre: 'Bluelytics', url: 'https://api.bluelytics.com.ar/v2/latest', leer: j => j.oficial && j.oficial.value_sell },
];
async function cotizacionOficial() {
  for (const f of FUENTES_DOLAR) {
    try {
      const r = await fetch(f.url, { cache: 'no-store' });
      if (!r.ok) continue;
      const v = Number(f.leer(await r.json()));
      if (isFinite(v) && v > 0) return { valor: v, fuente: f.nombre };
    } catch (_) { /* prueba la siguiente */ }
  }
  throw new Error('ninguna fuente respondió');
}

function askNumber(title, value, onSave, hint, conCotizacion) {
  const inp = el('input', { type: 'number', step: 'any', inputmode: 'decimal', value: value ?? '' });
  const info = el('div', { class: 'hint' }, hint || '');
  const traer = conCotizacion ? botonCotizacion(inp, info) : null;
  modal(title, el('div', {}, field('Valor', inp), traer, info), [
    { text: 'Cancelar' },
    { text: 'Guardar', kind: 'pri', run: async () => {
      if (inp.value === '') { toast('Ingresá un valor'); return false; }
      await onSave(parseFloat(inp.value));
    } },
  ]);
}

// ============ Datos ============
async function iniciar() {
  const { data: { session } } = await sb.auth.getSession();
  if (!session) return renderLogin();
  state.user = session.user;
  const { data, error } = await sb.from('roles').select('rol').eq('user_id', state.user.id).maybeSingle();
  if (error || !data) {
    $('#app').replaceChildren(el('div', { class: 'center' },
      error ? 'No se pudo leer tu rol: ' + error.message : 'Tu usuario no tiene acceso asignado.', el('br'),
      el('button', { class: 'btn', onclick: salir }, 'Salir')));
    return;
  }
  state.rol = data.rol;
  await cargarAnios();
  await cargarAnio(state.anio);
}

async function cargarAnios() {
  const rows = await fetchAll(() => sb.from('meses').select('anio').order('anio'));
  state.anios = [...new Set(rows.map(r => r.anio))];
  const guardado = parseInt(localStorage.getItem('anio') || '', 10);
  if (!state.anio) state.anio = state.anios.includes(guardado) ? guardado : state.anios[state.anios.length - 1];
}

async function cargarAnio(anio) {
  try {
    state.anio = anio;
    try { localStorage.setItem('anio', String(anio)); } catch (_) { /* sin storage */ }
    const [cs, ms, mes, ts] = await Promise.all([
      fetchAll(() => sb.from('conceptos').select('*').eq('archivado', false).order('orden')),
      fetchAll(() => sb.from('montos').select('*').eq('anio', anio)),
      fetchAll(() => sb.from('meses').select('*').eq('anio', anio)),
      fetchAll(() => sb.from('tarjetas').select('*').order('orden')),
    ]);
    state.tarjetas = ts;
    state.conceptos = cs;
    state.cmap = new Map(cs.map(c => [c.id, c]));
    state.montos = new Map(ms.map(m => [m.concepto_id + '|' + m.mes, m]));
    state.meses = new Map(mes.map(m => [m.mes, m]));
    await cargarSaldos(anio);
    render();
  } catch (e) { fail(e); }
}
async function cargarSaldos(anio) {
  try {
    const [fu, fo, fs, ps, tm] = await Promise.all([
      fetchAll(() => sb.from('fuentes').select('*').order('orden')),
      fetchAll(() => sb.from('fotos').select('*')),
      fetchAll(() => sb.from('foto_saldos').select('*')),
      fetchAll(() => sb.from('pagos_sueltos').select('*').eq('anio', anio)),
      fetchAll(() => sb.from('tarjeta_meses').select('*').eq('anio', anio)),
    ]);
    state.tarjetaMeses = new Map(tm.map(x => [x.tarjeta_id + '|' + x.mes, x]));
    state.fuentes = fu; state.fotos = fo; state.pagosSueltos = ps;
    state.fotoSaldos = new Map(fs.map(x => [x.foto_id + '|' + x.fuente_id, x]));
    state.saldosOk = true;
  } catch (e) { console.warn('Saldos no disponible', e); state.saldosOk = false; }
}
const recargar = () => cargarAnio(state.anio);

// ============ Cálculos ============
// Monto tal como está guardado (en la moneda del concepto)
function raw(cid, mes) {
  const m = state.montos.get(cid + '|' + mes);
  if (!m) return null;
  return m.monto_real != null ? +m.monto_real : +m.monto_proyectado;
}
const cot = mes => +(state.meses.get(mes)?.cotizacion_venta || 0);
const esUsd = c => !!c && c.moneda === 'USD';
// Monto en pesos: los conceptos en USD se convierten con la cotización de venta de ESE mes
function val(cid, mes) {
  const v = raw(cid, mes);
  if (v == null) return null;
  return esUsd(state.cmap.get(cid)) ? v * cot(mes) : v;
}
const RESP = ['Familiar', 'Nico', 'Vane', 'Delfi'];
const visible = c => state.filtro.size === 0 || state.filtro.has(c.responsable || 'Familiar');
const todosGrupo = g => state.conceptos.filter(c => c.grupo === g);   // sin filtrar
// Un concepto solo se muestra en los años en que tiene algún monto distinto de cero (o si recién lo agregaste)
const conValor = c => state.nuevos.has(c.id + '|' + state.anio) || rango(1, 12).some(m => { const v = raw(c.id, m); return v != null && v !== 0; });
const deGrupo = g => todosGrupo(g).filter(visible).filter(conValor);       // lo que muestra la vista
const sumGrupo = (g, mes) => deGrupo(g).reduce((s, c) => s + (val(c.id, mes) || 0), 0);
const baseGanancias = () => state.conceptos.find(c => c.grupo === 'INGRESO' && c.base_ganancias);
// Imp. ganancias del mes: si hay importe real (recibo) manda ese; si no, % estimado × concepto base
function gananciasBruto(mes) {   // importe a pagar (positivo), sin importar el filtro de la vista
  const base = baseGanancias();
  if (!base) return 0;
  const m = state.meses.get(mes);
  if (m && m.ganancias_real != null) return +m.ganancias_real;
  return (val(base.id, mes) || 0) * (+(m?.pct_ganancias || 0));
}
function impGanancias(mes) {
  const base = baseGanancias();
  if (!base || !visible(base)) return 0;
  return -gananciasBruto(mes);
}
const ingresos = mes => sumGrupo('INGRESO', mes) + impGanancias(mes);
const gastos = mes => sumGrupo('FIJO', mes) + sumGrupo('TARJETA', mes) + sumGrupo('VARIABLE', mes);
const saldo = mes => ingresos(mes) - gastos(mes);
function saldoUsd(mes) {
  const c = +(state.meses.get(mes)?.cotizacion_venta || 0);
  return c > 0 ? saldo(mes) / c : null;
}
const rango = (a, b) => Array.from({ length: b - a + 1 }, (_, i) => a + i);

// ============ Vistas ============
function renderLogin() {
  const email = el('input', { type: 'email', autocomplete: 'username', required: true });
  const pass = el('input', { type: 'password', autocomplete: 'current-password', required: true });
  const form = el('form', { class: 'login', onsubmit: async ev => {
    ev.preventDefault();
    const { error } = await sb.auth.signInWithPassword({ email: email.value.trim(), password: pass.value });
    if (error) return toast('No se pudo ingresar: ' + error.message);
    iniciar();
  } },
    el('h1', {}, 'Finanzas'),
    field('Email', email), field('Contraseña', pass),
    el('div', { class: 'acts' }, el('button', { class: 'btn pri', type: 'submit' }, 'Ingresar')));
  $('#app').replaceChildren(form);
}
async function salir() { await sb.auth.signOut(); state.user = null; state.rol = null; state.anio = null; renderLogin(); }

function chip(texto, activo, onclick) {
  return el('button', { class: 'chip' + (activo ? ' on' : ''), type: 'button', onclick }, texto);
}
function alternarFiltro(r) {
  state.filtro.has(r) ? state.filtro.delete(r) : state.filtro.add(r);
  if (state.filtro.size === RESP.length) state.filtro.clear();
  render();
}

// Candado dibujado (no emoji): se ve igual en cualquier celular. Cerrado = gris oscuro; abierto = verde con el arco levantado.
function candado(cerrado) {
  const NS = 'http://www.w3.org/2000/svg';
  const n = (tag, at) => { const e = document.createElementNS(NS, tag); for (const [k, v] of Object.entries(at)) e.setAttribute(k, v); return e; };
  const svg = n('svg', { viewBox: '0 0 24 24', width: 20, height: 20 });
  svg.append(
    n('path', { d: cerrado ? 'M8 11V8a4 4 0 0 1 8 0v3' : 'M8 11V8a4 4 0 0 1 7.7-1.5', fill: 'none', stroke: 'currentColor', 'stroke-width': 2.4, 'stroke-linecap': 'round' }),
    n('rect', { x: 5, y: 11, width: 14, height: 10, rx: 2.2, fill: 'currentColor' }));
  return svg;
}

function cambiarVista(v) { if (state.vista === v) return; state.vista = v; state.irArriba = true; render(); if (v === 'analisis') recargarAnalisis(); }

function render() {
  const app = $('#app');
  // Conserva la posición de la grilla al volver a dibujar (salvo al cambiar de año)
  const previo = $('.wrap');
  const pos = previo && !state.irArriba ? [previo.scrollTop, previo.scrollLeft] : [0, 0];
  state.irArriba = false;
  const selAnio = el('select', { onchange: ev => { state.irArriba = true; cargarAnio(parseInt(ev.target.value, 10)); } },
    state.anios.map(a => el('option', { value: a, selected: a === state.anio }, a)));
  const fila1 = el('div', { class: 'barrow' },
    el('h1', {}, 'Finanzas'),
    chip('Anual', state.vista === 'anual', () => cambiarVista('anual')),
    chip('Saldos', state.vista === 'saldos', () => cambiarVista('saldos')),
    chip('Análisis', state.vista === 'analisis', () => cambiarVista('analisis')),
    selAnio,
    esAdmin() ? el('button', { class: 'btn', onclick: nuevoAnio }, '+ Año') : null,
    el('span', { class: 'badge' }, esAdmin() ? 'Admin' : 'Solo lectura'),
    el('button', { class: 'btn', onclick: salir }, 'Salir'));
  const filtros = el('div', { class: 'filtros' },
    el('span', { class: 'badge' }, 'Ver:'),
    chip('Todos', state.filtro.size === 0, () => { state.filtro.clear(); render(); }),
    RESP.map(r => chip(r, state.filtro.has(r), () => alternarFiltro(r))));
  const anual = state.vista === 'anual';
  app.replaceChildren(el('div', { class: 'bar' }, fila1, anual ? filtros : null), el('div', { class: 'wrap' }, anual ? tabla() : state.vista === 'saldos' ? vistaSaldos() : vistaAnalisis()));
  const nuevo = $('.wrap');
  nuevo.scrollTop = pos[0]; nuevo.scrollLeft = pos[1];
}

function tabla() {
  const admin = esAdmin();
  const M = rango(1, 12);
  const thead = el('thead', {}, el('tr', {},
    el('th', { class: 'name' }, 'Concepto'), M.map(m => el('th', {}, MESES[m - 1])), el('th', {}, 'Total')));
  const body = el('tbody');

  const fila = (label, fn, o = {}) => {
    const vals = M.map(fn);
    const total = o.total === false ? null : vals.reduce((s, v) => s + (v || 0), 0);
    const tr = el('tr', { class: o.cls || '' },
      el('td', { class: 'name' }, label),
      M.map((m, i) => {
        const v = vals[i];
        const txt = o.render ? o.render(v, m) : fmt(v);
        const td = el('td', { class: 'cell ' + (o.cellCls ? o.cellCls(v, m) : '') + (o.onCell ? ' edit' : '') }, txt);
        if (o.onCell) td.addEventListener('click', () => o.onCell(m));
        return td;
      }),
      el('td', { class: 'tot ' + (o.signed ? signCls(total) : '') }, total == null ? '' : fmt(total)));
    return tr;
  };

  // --- Gráfico del saldo: una línea por mes, cada punto dentro de su columna ---
  const graficoSaldo = () => {
    const vals = M.map(saldo);
    const lo = Math.min(0, ...vals), hi = Math.max(0, ...vals);
    if (hi === lo) return null;
    const plegado = state.colapsados.has('GRAFICO');
    const H = 50, pad = 9, W = 100;
    const y = v => pad + (hi - v) / (hi - lo) * (H - 2 * pad);
    const iMax = vals.indexOf(Math.max(...vals)), iMin = vals.indexOf(Math.min(...vals));
    const NS = 'http://www.w3.org/2000/svg';
    const nodo = (tag, at) => { const n = document.createElementNS(NS, tag); for (const [k, v] of Object.entries(at)) n.setAttribute(k, v); return n; };
    const nameTd = el('td', { class: 'name' },
      el('span', { class: 'caret', onclick: () => { plegado ? state.colapsados.delete('GRAFICO') : state.colapsados.add('GRAFICO'); render(); } }, plegado ? '▸' : '▾'),
      'Evolución del saldo',
      el('span', { class: 'vista rotulo' }, `Mejor ${MESES[iMax]} · Peor ${MESES[iMin]}`));
    if (plegado) return el('tr', { class: 'sum graf' }, nameTd, el('td', { colspan: 13 }));
    const celdas = M.map((m, i) => {
      const svg = nodo('svg', { viewBox: `0 0 ${W} ${H}`, preserveAspectRatio: 'none' });
      svg.append(nodo('line', { x1: 0, x2: W, y1: y(0), y2: y(0), class: 'g0', 'vector-effect': 'non-scaling-stroke' }));
      const pts = [];
      if (i > 0) pts.push(`0,${(y(vals[i - 1]) + y(vals[i])) / 2}`);
      pts.push(`${W / 2},${y(vals[i])}`);
      if (i < 11) pts.push(`${W},${(y(vals[i + 1]) + y(vals[i])) / 2}`);
      svg.append(nodo('polyline', { points: pts.join(' '), class: 'gl', 'vector-effect': 'non-scaling-stroke' }));
      return el('td', { class: 'gcell', title: `${MESES[i]}: ${fmt(vals[i]) || '0'}` }, svg,
        el('span', { class: 'gdot' + (i === iMax ? ' max' : i === iMin ? ' min' : ''), style: `top:${y(vals[i])}px` }));
    });
    return el('tr', { class: 'sum graf' }, nameTd, celdas, el('td', { class: 'tot' }));
  };

  // --- Resumen ---
  body.append(
    fila(['SALDO', state.filtro.size ? el('span', { class: 'vista' }, ' · vista: ' + [...state.filtro].join(' + ')) : null], saldo, { cls: 'sum s1', cellCls: v => signCls(v), signed: true }),
    graficoSaldo(),
    fila(['SALDO ', el('span', { class: 'usd' }, 'USD')], saldoUsd, { cls: 'sum s3', cellCls: v => signCls(v), signed: true }),
    fila('INGRESOS', ingresos, { cls: 'sum s2' }),
    fila('GASTOS', gastos, { cls: 'sum s2' }),
  );
  // --- Cotización / cierre ---
  body.append(
    fila('Cotiz. Oficial Venta', m => state.meses.get(m)?.cotizacion_venta ?? null, {
      cls: 'meta', total: false,
      render: v => (v == null ? '' : nf.format(+v)),
      onCell: admin ? m => {
        const mes = state.meses.get(m);
        if (mes?.cerrado) return toast('Mes cerrado: tocá el candado para reabrirlo y cambiar la cotización');
        askNumber(`Cotización ${MESES[m - 1]} ${state.anio}`, mes?.cotizacion_venta, v => guardarMes(m, { cotizacion_venta: v }),
          'Dólar oficial, cotización de venta.', true);
      } : null,
    }),
  );
  body.append(el('tr', { class: 'meta' },
    el('td', { class: 'name' }, 'Cierre del Mes'),
    M.map(m => {
      const c = state.meses.get(m)?.cerrado;
      const td = el('td', { class: 'cell' }, el('span', { class: (admin ? 'lock ' : '') + (c ? 'cerrado' : 'abierto'), title: c ? 'Mes cerrado' : 'Mes abierto', 'aria-label': c ? 'Mes cerrado' : 'Mes abierto' }, candado(!!c)));
      if (admin) td.addEventListener('click', () => guardarMes(m, { cerrado: !c }));
      return td;
    }), el('td', { class: 'tot' })));

  // --- Grupos ---
  for (const g of GRUPOS) {
    const cs = deGrupo(g.id);
    const colapsado = state.colapsados.has(g.id);
    const head = el('tr', { class: 'grp' },
      el('td', { class: 'name' },
        el('span', { class: 'caret', onclick: () => { colapsado ? state.colapsados.delete(g.id) : state.colapsados.add(g.id); render(); } }, colapsado ? '▸' : '▾'),
        g.titulo,
        admin ? el('button', { class: 'btn small', style: 'margin-left:8px', onclick: () => agregarConcepto(g.id) }, '+ concepto') : null,
        admin && g.id === 'TARJETA' ? el('button', { class: 'btn small', style: 'margin-left:6px', onclick: agregarTarjeta }, '+ tarjeta') : null),
      M.map(m => el('td', {}, fmt(g.id === 'INGRESO' ? ingresos(m) : sumGrupo(g.id, m)))),
      el('td', { class: 'tot' }, fmt(M.reduce((s, m) => s + (g.id === 'INGRESO' ? ingresos(m) : sumGrupo(g.id, m)), 0))));
    body.append(head);
    if (colapsado) continue;

    if (g.id === 'TARJETA') {
      const bloques = state.tarjetas.filter(t => t.activa).map(t => ({ tarjeta: t, nombre: t.nombre, items: cs.filter(c => c.tarjeta_id === t.id) }));
      const huerfanos = cs.filter(c => !c.tarjeta_id || !state.tarjetas.some(t => t.id === c.tarjeta_id));
      if (huerfanos.length) bloques.push({ nombre: '(sin tarjeta)', items: huerfanos });
      for (const { tarjeta, nombre: t, items } of bloques) {
        if (!items.length && !state.nuevos.has('t:' + tarjeta?.id)) continue;   // tarjeta sin consumos este año: se oculta (salvo la recién creada)
        body.append(el('tr', { class: 'sub' },
          el('td', { class: 'name', title: tarjeta && admin ? 'Tocá el nombre para editar la tarjeta' : null },
            el('span', { class: tarjeta && admin ? 'lnk' : '', onclick: tarjeta && admin ? () => editarTarjeta(tarjeta) : null }, t)),
          M.map(m => el('td', {}, fmt(items.reduce((s, c) => s + (val(c.id, m) || 0), 0)))),
          el('td', { class: 'tot' }, fmt(M.reduce((s, m) => s + items.reduce((a, c) => a + (val(c.id, m) || 0), 0), 0)))));
        items.forEach(c => body.append(filaConcepto(c)));
      }
    } else {
      cs.forEach(c => body.append(filaConcepto(c)));
    }
    if (g.id === 'INGRESO') {
      body.append(
        fila('% Ganancias', m => state.meses.get(m)?.pct_ganancias ?? null, {
          cls: 'meta', total: false,
          render: v => (v == null ? '' : Math.round(v * 100) + '%'),
          onCell: admin ? m => askNumber(`% Ganancias ${MESES[m - 1]} ${state.anio}`,
            Math.round((state.meses.get(m)?.pct_ganancias || 0) * 100), v => guardarMes(m, { pct_ganancias: v / 100 }),
            'Escribí el porcentaje, por ejemplo 24 para 24%. Se aplica sobre el SUELDO.') : null,
        }),
        fila(['Imp. Ganancias', baseGanancias() ? null : el('span', { class: 'vista' }, ' · falta marcar la base')], impGanancias, {
          cls: 'meta',
          cellCls: (v, m) => (state.meses.get(m)?.ganancias_real != null ? 'real' : 'proy'),
          onCell: admin ? m => editarGananciasReal(m) : null,
        }),
      );
    }
  }
  return el('table', {}, thead, body);
}

function editarGananciasReal(m) {
  const mes = state.meses.get(m);
  const inp = el('input', { type: 'number', step: 'any', inputmode: 'decimal', value: mes?.ganancias_real ?? '' });
  const est = Math.round(-impGanancias(m));
  const botones = [{ text: 'Cancelar' }];
  if (mes?.ganancias_real != null) botones.push({ text: 'Volver al estimado', kind: 'danger', run: async () => { await guardarMes(m, { ganancias_real: null }); } });
  botones.push({ text: 'Guardar', kind: 'pri', run: async () => {
    if (inp.value === '') { toast('Ingresá el importe'); return false; }
    await guardarMes(m, { ganancias_real: Math.abs(parseFloat(inp.value)) });
  } });
  modal(`Ganancias ${MESES[m - 1]} ${state.anio}`, el('div', {},
    field('Importe descontado en el recibo', inp),
    el('div', { class: 'hint' }, 'Cargalo en positivo. Reemplaza al cálculo por porcentaje de ese mes' + (mes?.ganancias_real == null ? ` (estimado actual: $ ${nf.format(est)}).` : '.'))), botones);
}

function filaConcepto(c) {
  const admin = esAdmin();
  const M = rango(1, 12);
  const usd = esUsd(c);
  let total = 0;
  const celdas = M.map(m => {
    const mm = state.montos.get(c.id + '|' + m);
    const v = val(c.id, m);
    total += v || 0;
    const cls = 'cell ' + (mm ? (mm.monto_real != null ? 'real' : 'proy') : '') + (admin ? ' edit' : '');
    const sinCot = usd && mm && raw(c.id, m) && !cot(m);
    const td = el('td', { class: cls, title: usd && mm ? 'US$ ' + nf2.format(raw(c.id, m)) + (sinCot ? ' · falta la cotización del mes' : '') : null },
      sinCot ? '⚠' : fmt(v));
    if (admin) td.addEventListener('click', () => editarCelda(c, m));
    return td;
  });
  return el('tr', {},
    el('td', { class: 'name indent', title: c.nombre + ' · ' + (c.responsable || 'Familiar') },
      el('span', { class: admin ? 'lnk' : '', onclick: admin ? () => editarConcepto(c) : null }, c.nombre),
      usd ? el('span', { class: 'usd' }, ' US$') : null),
    celdas, el('td', { class: 'tot' }, fmt(total)));
}

// ============ Acciones (solo admin; la base de datos lo vuelve a verificar) ============
async function guardarMes(mes, cambios) {
  try {
    const { error } = await sb.from('meses').update(cambios).eq('anio', state.anio).eq('mes', mes);
    if (error) throw error;
    await recargar();
  } catch (e) { fail(e); }
}

function editarCelda(c, mes) {
  const m = state.montos.get(c.id + '|' + mes);
  const usd = esUsd(c);
  const inP = el('input', { type: 'number', step: 'any', inputmode: 'decimal', value: m ? m.monto_proyectado : '' });
  const inR = el('input', { type: 'number', step: 'any', inputmode: 'decimal', value: m && m.monto_real != null ? m.monto_real : '' });
  const sel = el('select', {}, ['proyectado', 'confirmado', 'pagado'].map(x =>
    el('option', { value: x, selected: (m ? m.estado : 'proyectado') === x }, x[0].toUpperCase() + x.slice(1))));
  const chk = el('input', { type: 'checkbox' });
  const aviso = mes < 12 ? el('label', { class: 'check' }, chk, 'Aplicar el proyectado a los meses siguientes de ' + state.anio) : null;
  const prev = el('div', { class: 'hint' });
  const actualizar = () => {
    if (!usd) return;
    const v = inR.value !== '' ? parseFloat(inR.value) : (inP.value !== '' ? parseFloat(inP.value) : 0);
    const k = cot(mes);
    prev.textContent = k ? `≈ $ ${nf.format(v * k)} con la cotización de ${MESES[mes - 1]} (${nf.format(k)})` : 'Falta cargar la cotización de este mes para convertir a pesos.';
  };
  inP.addEventListener('input', actualizar); inR.addEventListener('input', actualizar); actualizar();
  const sufijo = usd ? ' (US$)' : '';
  modal(`${c.nombre} · ${MESES[mes - 1]} ${state.anio}`,
    el('div', {}, field('Proyectado' + sufijo, inP), field('Real' + sufijo + ' (opcional)', inR), prev, field('Estado', sel), aviso,
      el('div', { class: 'hint' }, 'Si cargás un real, la grilla muestra el real.')),
    [
      { text: 'Cancelar' },
      m ? { text: 'Vaciar', kind: 'danger', run: async () => {
        const { error } = await sb.from('montos').delete().eq('id', m.id);
        if (error) { fail(error); return false; }
        await recargar();
      } } : null,
      { text: 'Guardar', kind: 'pri', run: async () => {
        const P = inP.value === '' ? 0 : parseFloat(inP.value);
        const R = inR.value === '' ? null : parseFloat(inR.value);
        const filas = [{ concepto_id: c.id, anio: state.anio, mes, monto_proyectado: P, monto_real: R, estado: sel.value }];
        if (chk.checked) {
          for (const mm of rango(mes + 1, 12)) {
            const ex = state.montos.get(c.id + '|' + mm);
            filas.push({ concepto_id: c.id, anio: state.anio, mes: mm, monto_proyectado: P,
              monto_real: ex ? ex.monto_real : null, estado: ex ? ex.estado : 'proyectado' });
          }
        }
        const { error } = await sb.from('montos').upsert(filas, { onConflict: 'concepto_id,anio,mes' });
        if (error) { fail(error); return false; }
        await recargar();
      } },
    ].filter(Boolean));
}

function comboTarjetas(actual) {
  return el('select', {}, state.tarjetas.filter(t => t.activa || t.id === actual).map(t =>
    el('option', { value: t.id, selected: t.id === actual }, t.nombre)));
}
const comboResp = actual => el('select', {}, RESP.map(x => el('option', { value: x, selected: x === actual }, x)));
const comboMoneda = actual => el('select', {}, ['ARS', 'USD'].map(x => el('option', { value: x, selected: x === actual }, x === 'ARS' ? 'Pesos (ARS)' : 'Dólares (USD)')));

function agregarConcepto(grupo) {
  const nombre = el('input', { type: 'text', placeholder: 'Ej: Gimnasio' });
  const tarjeta = comboTarjetas(null);
  const moneda = comboMoneda('ARS');
  const resp = comboResp(state.filtro.size === 1 ? [...state.filtro][0] : 'Familiar');
  const monto = el('input', { type: 'number', step: 'any', inputmode: 'decimal', placeholder: '0' });
  const desde = el('select', {}, rango(1, 12).map(m => el('option', { value: m }, MESES[m - 1])));
  const hasta = el('select', {}, rango(1, 12).map(m => el('option', { value: m, selected: m === 12 }, MESES[m - 1])));
  const titulo = GRUPOS.find(g => g.id === grupo).titulo;
  if (grupo === 'TARJETA' && !state.tarjetas.some(t => t.activa)) return toast('Primero creá una tarjeta con "+ tarjeta"');
  modal('Nuevo concepto · ' + titulo, el('div', {},
    field('Nombre', nombre),
    grupo === 'TARJETA' ? field('Tarjeta', tarjeta) : null,
    field('Moneda', moneda),
    field('Responsable', resp),
    field('Monto mensual (en la moneda elegida)', monto),
    el('div', { class: 'row2' }, field('Desde', desde), field('Hasta', hasta)),
    el('div', { class: 'hint' }, 'Se carga como proyectado en los meses elegidos de ' + state.anio + '. Los montos en USD se muestran en pesos con la cotización de cada mes.')),
    [
      { text: 'Cancelar' },
      { text: 'Agregar', kind: 'pri', run: async () => {
        const n = nombre.value.trim();
        if (!n) { toast('Escribí un nombre'); return false; }
        const d = parseInt(desde.value, 10), h = parseInt(hasta.value, 10);
        if (h < d) { toast('"Hasta" no puede ser anterior a "Desde"'); return false; }
        const orden = Math.max(0, ...todosGrupo(grupo).map(c => c.orden)) + 1;
        const { data, error } = await sb.from('conceptos')
          .insert({ grupo, nombre: n, tarjeta_id: grupo === 'TARJETA' ? tarjeta.value : null, moneda: moneda.value, responsable: resp.value, orden }).select().single();
        if (error) { fail(error); return false; }
        const P = monto.value === '' ? 0 : parseFloat(monto.value);
        const filas = rango(d, h).map(mes => ({ concepto_id: data.id, anio: state.anio, mes, monto_proyectado: P, estado: 'proyectado' }));
        const r = await sb.from('montos').insert(filas);
        if (r.error) { fail(r.error); return false; }
        state.nuevos.add(data.id + '|' + state.anio);
        await recargar();
      } },
    ]);
}

function agregarTarjeta() {
  const nombre = el('input', { type: 'text', placeholder: 'Ej: AMEX Nico' });
  modal('Nueva tarjeta', field('Nombre', nombre), [
    { text: 'Cancelar' },
    { text: 'Agregar', kind: 'pri', run: async () => {
      const n = nombre.value.trim();
      if (!n) { toast('Escribí un nombre'); return false; }
      if (state.tarjetas.some(t => t.nombre.toLowerCase() === n.toLowerCase())) { toast('Esa tarjeta ya existe'); return false; }
      const orden = Math.max(0, ...state.tarjetas.map(t => t.orden)) + 1;
      const { data, error } = await sb.from('tarjetas').insert({ nombre: n, orden }).select().single();
      if (error) { fail(error); return false; }
      state.nuevos.add('t:' + data.id);
      await recargar();
    } },
  ]);
}

function editarTarjeta(t) {
  const nombre = el('input', { type: 'text', value: t.nombre });
  const activas = state.tarjetas.filter(x => x.activa);
  const idx = activas.findIndex(x => x.id === t.id);
  const mover = async dir => {
    const otra = activas[idx + dir];
    if (!otra) return toast('Ya está en el extremo');
    const a = await sb.from('tarjetas').update({ orden: otra.orden }).eq('id', t.id);
    const b = await sb.from('tarjetas').update({ orden: t.orden }).eq('id', otra.id);
    if (a.error || b.error) return fail(a.error || b.error);
    closeModal(); await recargar();
  };
  modal('Editar tarjeta', el('div', {},
    field('Nombre', nombre),
    el('div', { class: 'hint' }, 'El nuevo nombre se actualiza en la Anual y en Saldos. Los conceptos y el historial no se tocan.'),
    el('div', { class: 'row2' },
      el('button', { class: 'btn', type: 'button', onclick: () => mover(-1) }, '▲ Subir'),
      el('button', { class: 'btn', type: 'button', onclick: () => mover(1) }, '▼ Bajar'))),
    [
      { text: 'Cerrar' },
      { text: 'Guardar', kind: 'pri', run: async () => {
        const n = nombre.value.trim();
        if (!n) { toast('El nombre no puede quedar vacío'); return false; }
        if (state.tarjetas.some(x => x.id !== t.id && x.nombre.toLowerCase() === n.toLowerCase())) { toast('Ya existe una tarjeta con ese nombre'); return false; }
        if (n !== t.nombre) {
          const { error } = await sb.from('tarjetas').update({ nombre: n }).eq('id', t.id);
          if (error) { fail(error); return false; }
        }
        await recargar();
      } },
    ]);
}

function editarConcepto(c) {
  const nombre = el('input', { type: 'text', value: c.nombre });
  const tarjeta = comboTarjetas(c.tarjeta_id);
  const moneda = comboMoneda(c.moneda);
  const resp = comboResp(c.responsable || 'Familiar');
  const chkBase = el('input', { type: 'checkbox', checked: !!c.base_ganancias });
  const movible = c.grupo !== 'INGRESO';
  const campoTarj = field('Tarjeta', tarjeta);
  campoTarj.style.display = c.grupo === 'TARJETA' ? '' : 'none';
  const grupoSel = el('select', { onchange: () => { campoTarj.style.display = grupoSel.value === 'TARJETA' ? '' : 'none'; } },
    GRUPOS.filter(g => g.id !== 'INGRESO').map(g => el('option', { value: g.id, selected: g.id === c.grupo }, g.titulo)));
  const hermanos = state.conceptos.filter(x => x.grupo === c.grupo && (x.tarjeta_id || '') === (c.tarjeta_id || ''));
  const idx = hermanos.findIndex(x => x.id === c.id);
  const mover = async dir => {
    const otro = hermanos[idx + dir];
    if (!otro) return toast('Ya está en el extremo');
    const a = await sb.from('conceptos').update({ orden: otro.orden }).eq('id', c.id);
    const b = await sb.from('conceptos').update({ orden: c.orden }).eq('id', otro.id);
    if (a.error || b.error) return fail(a.error || b.error);
    closeModal(); await recargar();
  };
  modal('Editar concepto', el('div', {},
    field('Nombre', nombre),
    movible ? field('Grupo', grupoSel) : null,
    movible ? campoTarj : null,
    field('Moneda', moneda),
    field('Responsable', resp),
    c.grupo === 'INGRESO' ? el('label', { class: 'check' }, chkBase, 'Es la base para calcular ganancias (el % se aplica sobre este concepto)') : null,
    el('div', { class: 'hint' }, 'Si cambiás la moneda, los montos ya cargados no se convierten: se interpretan en la nueva moneda.'),
    el('div', { class: 'row2' },
      el('button', { class: 'btn', type: 'button', onclick: () => mover(-1) }, '▲ Subir'),
      el('button', { class: 'btn', type: 'button', onclick: () => mover(1) }, '▼ Bajar'))),
    [
      { text: 'Cerrar' },
      { text: 'Eliminar…', kind: 'danger', keepOpen: true, run: async () => eliminarConcepto(c) },
      { text: 'Guardar', kind: 'pri', run: async () => {
        const n = nombre.value.trim();
        if (!n) { toast('El nombre no puede quedar vacío'); return false; }
        const upd = { nombre: n, moneda: moneda.value, responsable: resp.value };
        if (movible && grupoSel.value !== c.grupo) {   // cambio de grupo (ej.: de Fijos a una tarjeta)
          upd.grupo = grupoSel.value;
          upd.tarjeta_id = grupoSel.value === 'TARJETA' ? tarjeta.value : null;
          upd.orden = Math.max(0, ...todosGrupo(grupoSel.value).map(x => x.orden)) + 1;
        } else if (c.grupo === 'TARJETA') upd.tarjeta_id = tarjeta.value;
        if (c.grupo === 'INGRESO' && chkBase.checked !== !!c.base_ganancias) {
          if (chkBase.checked) {   // solo puede haber una base: se desmarca la anterior primero
            const r = await sb.from('conceptos').update({ base_ganancias: false }).eq('grupo', 'INGRESO').eq('base_ganancias', true);
            if (r.error) { fail(r.error); return false; }
          }
          upd.base_ganancias = chkBase.checked;
        }
        const { error } = await sb.from('conceptos').update(upd).eq('id', c.id);
        if (error) { fail(error); return false; }
        await recargar();
      } },
    ]);
}

function eliminarConcepto(c) {
  const mesSel = el('select', {}, rango(1, 12).map(m => el('option', { value: m }, MESES[m - 1])));
  const r1 = el('input', { type: 'radio', name: 'modo', value: 'desde', checked: true });
  const r2 = el('input', { type: 'radio', name: 'modo', value: 'todo' });
  const conf = el('input', { type: 'text', placeholder: 'Escribí BORRAR para confirmar' });
  modal('Eliminar ' + c.nombre, el('div', {},
    el('label', { class: 'check' }, r1, 'Quitar desde un mes en adelante (conserva el historial)'),
    field('Desde el mes (de ' + state.anio + ')', mesSel),
    el('label', { class: 'check' }, r2, 'Borrar por completo (también lo ya registrado)'),
    conf),
    [
      { text: 'Cancelar' },
      { text: 'Eliminar', kind: 'danger', run: async () => {
        if (r2.checked) {
          if (conf.value.trim().toUpperCase() !== 'BORRAR') { toast('Escribí BORRAR para confirmar'); return false; }
          const { error } = await sb.from('conceptos').delete().eq('id', c.id);
          if (error) { fail(error); return false; }
        } else {
          const m = parseInt(mesSel.value, 10);
          const q1 = await sb.from('montos').delete().eq('concepto_id', c.id).eq('anio', state.anio).gte('mes', m);
          const q2 = await sb.from('montos').delete().eq('concepto_id', c.id).gt('anio', state.anio);
          if (q1.error || q2.error) { fail(q1.error || q2.error); return false; }
          const { count } = await sb.from('montos').select('id', { count: 'exact', head: true }).eq('concepto_id', c.id);
          if (!count) await sb.from('conceptos').update({ archivado: true }).eq('id', c.id);
        }
        closeModal(); await recargar();
      } },
    ]);
}

function nuevoAnio() {
  const ult = Math.max(...state.anios);
  const nuevo = ult + 1;
  const copiar = el('input', { type: 'checkbox', checked: true });
  modal('Nuevo año ' + nuevo,
    el('div', {}, el('label', { class: 'check' }, copiar, `Copiar los montos de ${state.anio} como proyectado`),
      el('div', { class: 'hint' }, 'La cotización de cada mes arranca con la del último mes de ' + ult + ' y queda abierta para ajustar.')),
    [{ text: 'Cancelar' }, { text: 'Crear', kind: 'pri', run: async () => {
      const { data: dic } = await sb.from('meses').select('cotizacion_venta').eq('anio', ult).eq('mes', 12).maybeSingle();
      const meses = rango(1, 12).map(mes => ({ anio: nuevo, mes, cotizacion_venta: dic?.cotizacion_venta ?? null, pct_ganancias: 0, cerrado: false }));
      const a = await sb.from('meses').insert(meses);
      if (a.error) { fail(a.error); return false; }
      if (copiar.checked) {
        const filas = [];
        for (const c of state.conceptos) for (const mes of rango(1, 12)) {
          const v = raw(c.id, mes);
          if (v != null) filas.push({ concepto_id: c.id, anio: nuevo, mes, monto_proyectado: v, estado: 'proyectado' });
        }
        if (filas.length) {
          const b = await sb.from('montos').insert(filas);
          if (b.error) { fail(b.error); return false; }
        }
      }
      state.anios.push(nuevo);
      state.irArriba = true;
      await cargarAnio(nuevo);
    } }]);
}

// ============ Saldos: liquidez, compromisos del mes y cobertura ============
const p2 = n => String(n).padStart(2, '0');
const diasMes = (a, m) => new Date(a, m, 0).getDate();
const fechaCorta = f => f.slice(8, 10) + '/' + f.slice(5, 7);
const fechaLarga = f => fechaCorta(f) + '/' + f.slice(0, 4);
const hoyISO = () => { const d = new Date(); return `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`; };
const $ars = n => (n < 0 ? '-$ ' : '$ ') + nf.format(Math.abs(n));
const $usd = n => (n < 0 ? '-US$ ' : 'US$ ') + nf2.format(Math.abs(n));
const monto$ = (moneda, n) => (moneda === 'USD' ? $usd(n) : $ars(n));
const TIPOS_FUENTE = [['BANCO', 'Banco'], ['BILLETERA', 'Billetera virtual'], ['BROKER', 'Broker'], ['EFECTIVO', 'Efectivo']];

const fotosOrd = () => [...state.fotos].sort((a, b) => (a.fecha < b.fecha ? -1 : a.fecha > b.fecha ? 1 : 0));
const saldoFoto = (f, fid) => state.fotoSaldos.get(f.id + '|' + fid) || { ars: 0, usd: 0 };
function totalesFoto(f) {
  let ars = 0, usd = 0;
  for (const s of state.fotoSaldos.values()) if (s.foto_id === f.id) { ars += +s.ars; usd += +s.usd; }
  return { ars, usd };
}
// Foto de referencia: la elegida a mano o, si no, la más reciente hasta el fin del mes mirado
function fotoRef(anio, mes) {
  if (state.fotoSel) { const f = state.fotos.find(x => x.id === state.fotoSel); if (f) return f; }
  const fin = `${anio}-${p2(mes)}-${p2(diasMes(anio, mes))}`;
  const c = fotosOrd().filter(f => f.fecha <= fin);
  return c.length ? c[c.length - 1] : null;
}
function mesSaldosInicial() {
  const d = new Date(), y = d.getFullYear();
  return state.anio === y ? d.getMonth() + 1 : (state.anio > y ? 1 : 12);
}

// Todo lo que entra y sale en el mes: conceptos de la Anual (con su día de pago), ganancias y pagos sueltos
function compromisosMes(anio, mes) {
  const ult = diasMes(anio, mes);
  const fecha = d => `${anio}-${p2(mes)}-${p2(Math.min(d || ult, ult))}`;
  const items = [];
  for (const c of state.conceptos) {
    if (c.grupo === 'TARJETA' && state.tarjetas.some(t => t.id === c.tarjeta_id)) continue;   // las tarjetas van agrupadas, una línea por resumen
    const mm = state.montos.get(c.id + '|' + mes);
    const v = mm ? raw(c.id, mes) : null;
    if (!v) continue;
    const dia = mm.dia_pago ?? c.dia_pago ?? null;
    const t = state.tarjetas.find(x => x.id === c.tarjeta_id);
    items.push({ tipo: 'concepto', key: 'c' + c.id, c, mm, nombre: c.nombre, detalle: t ? t.nombre : '', grupo: c.grupo,
      dia, fecha: fecha(dia), moneda: c.moneda || 'ARS', monto: v, ingreso: c.grupo === 'INGRESO',
      efectivo: !!c.efectivo, pagado: mm.estado === 'pagado' });
  }
  for (const t of state.tarjetas) {
    const anual = state.conceptos.filter(c => c.grupo === 'TARJETA' && c.tarjeta_id === t.id).reduce((s, c) => s + (val(c.id, mes) || 0), 0);
    const tm = state.tarjetaMeses.get(t.id + '|' + mes);
    const imp = tm && tm.importe != null ? +tm.importe : anual;
    const impU = tm && tm.importe_usd != null ? +tm.importe_usd : 0;
    if (!imp && !impU) continue;
    const dia = tm?.dia_pago ?? t.dia_pago ?? null;
    const b = { tipo: 'tarjeta', t, tm, anual, detalle: 'tarjeta', grupo: 'TARJETA', dia, fecha: fecha(dia), ingreso: false, efectivo: false,
      pagado: !!(tm && tm.pagado), ajustado: !!(tm && tm.importe != null) };
    if (imp) items.push({ ...b, key: 't' + t.id, nombre: t.nombre, moneda: 'ARS', monto: imp });
    if (impU) items.push({ ...b, key: 'tu' + t.id, nombre: t.nombre + ' (US$)', moneda: 'USD', monto: impU });
  }
  const base = baseGanancias();
  const gan = gananciasBruto(mes);
  if (base && gan > 0) {
    const ib = items.find(i => i.c === base);
    const dia = ib ? ib.dia : null;
    items.push({ tipo: 'ganancias', key: 'g', nombre: 'Imp. Ganancias', detalle: '', grupo: 'FIJO', dia, fecha: fecha(dia),
      moneda: 'ARS', monto: gan, ingreso: false, efectivo: false, pagado: ib ? ib.pagado : false });
  }
  for (const p of state.pagosSueltos.filter(x => x.anio === anio && x.mes === mes)) {
    items.push({ tipo: 'suelto', key: 's' + p.id, p, nombre: p.nombre, detalle: 'suelto', grupo: p.ingreso ? 'INGRESO' : 'VARIABLE',
      dia: p.dia, fecha: fecha(p.dia), moneda: p.moneda || 'ARS', monto: +p.monto, ingreso: !!p.ingreso,
      efectivo: !!p.efectivo, pagado: !!p.pagado });
  }
  for (const it of items) it.sinDia = it.dia == null;
  return items;
}

// Recorre los movimientos en orden de fecha (primero los cobros del día) y lleva el saldo en pesos y en dólares por separado
function cobertura(items, foto) {
  const liq = foto ? totalesFoto(foto) : { ars: 0, usd: 0 };
  let a = liq.ars, u = liq.usd;
  const r = { liq, foto, minA: a, minU: u, cortaA: null, cortaU: null, primerPagoA: null, primerPagoU: null,
    pend: { ARS: { ing: 0, egr: 0 }, USD: { ing: 0, egr: 0 } }, efectivo: { ARS: 0, USD: 0 } };
  r.items = [...items].sort((x, y) => (x.fecha < y.fecha ? -1 : x.fecha > y.fecha ? 1 : (x.ingreso === y.ingreso ? x.nombre.localeCompare(y.nombre) : (x.ingreso ? -1 : 1))));
  for (const it of r.items) {
    it.cuenta = !it.pagado && (!foto || it.fecha >= foto.fecha);
    it.vencido = !it.pagado && !!foto && it.fecha < foto.fecha;
    if (it.cuenta) {
      const usd = it.moneda === 'USD';
      const d = it.ingreso ? it.monto : -it.monto;
      r.pend[it.moneda][it.ingreso ? 'ing' : 'egr'] += it.monto;
      if (usd) u += d; else a += d;
      if (!it.ingreso) {
        if (usd && !r.primerPagoU) r.primerPagoU = it.fecha;
        if (!usd && !r.primerPagoA) r.primerPagoA = it.fecha;
        if (it.efectivo) r.efectivo[it.moneda] += it.monto;
      }
      r.minA = Math.min(r.minA, a); r.minU = Math.min(r.minU, u);
      if (a < 0 && !r.cortaA) r.cortaA = it.fecha;
      if (u < 0 && !r.cortaU) r.cortaU = it.fecha;
    }
    it.saldoA = a; it.saldoU = u;
  }
  r.finA = a; r.finU = u;
  return r;
}

function botonCotizacion(inp, info) {
  return el('button', { class: 'btn small', type: 'button', onclick: async ev => {
    const b = ev.currentTarget; b.disabled = true; b.textContent = 'Buscando…';
    try {
      const { valor, fuente } = await cotizacionOficial();
      inp.value = valor;
      info.textContent = `Dólar oficial (venta) de hoy según ${fuente}. Revisalo y tocá Guardar.`;
    } catch (_) { toast('No se pudo traer la cotización: cargala a mano'); }
    b.disabled = false; b.textContent = 'Traer la de hoy';
  } }, 'Traer la de hoy');
}

function vistaSaldos() {
  const admin = esAdmin();
  if (!state.saldosOk) {
    return el('div', { class: 'saldos' }, el('div', { class: 'card' },
      'Todavía falta crear las tablas de Saldos: ejecutá migracion_saldos.sql en el SQL Editor de Supabase y recargá la página.'));
  }
  if (state.saldosAnio !== state.anio) { state.saldosMes = mesSaldosInicial(); state.saldosAnio = state.anio; }
  const anio = state.anio, mes = state.saldosMes;
  const foto = fotoRef(anio, mes);
  const items = compromisosMes(anio, mes);
  const cov = cobertura(items, foto);
  const k = foto && foto.cotizacion ? +foto.cotizacion : 0;

  // --- Controles ---
  const selMes = el('select', { onchange: ev => { state.saldosMes = parseInt(ev.target.value, 10); state.fotoSel = null; render(); } },
    rango(1, 12).map(m => el('option', { value: m, selected: m === mes }, MESES[m - 1] + ' ' + anio)));
  const selFoto = el('select', { onchange: ev => { state.fotoSel = ev.target.value || null; render(); } },
    el('option', { value: '' }, 'Foto: la más reciente del mes'),
    [...fotosOrd()].reverse().map(f => el('option', { value: f.id, selected: state.fotoSel === f.id }, fechaLarga(f.fecha))));
  const ctrl = el('div', { class: 'ctrl' }, selMes, selFoto,
    admin ? el('button', { class: 'btn pri', onclick: () => editarFoto(null) }, '+ Foto') : null,
    admin && foto ? el('button', { class: 'btn', onclick: () => editarFoto(foto) }, 'Editar foto') : null,
    admin ? el('button', { class: 'btn', onclick: gestionarFuentes }, 'Fuentes') : null,
    admin ? el('button', { class: 'btn', onclick: () => editarSuelto(null) }, '+ Pago suelto') : null);

  // --- Liquidez ---
  let liquidez;
  if (!foto) {
    liquidez = el('div', { class: 'card' }, el('h3', {}, 'Liquidez'),
      el('div', { class: 'hint' }, admin ? 'Todavía no hay una foto para este mes. Tocá "+ Foto" y cargá los saldos de cada cuenta.' : 'Todavía no hay una foto de liquidez.'));
  } else {
    const fs = state.fuentes.filter(x => x.activa || saldoFoto(foto, x.id).ars || saldoFoto(foto, x.id).usd);
    liquidez = el('div', { class: 'card' },
      el('h3', {}, 'Liquidez al ' + fechaLarga(foto.fecha), el('span', { class: 'mut' }, k ? ` · dólar ${nf.format(k)}` : '')),
      el('div', { class: 'tscroll' }, el('table', { class: 'mini' },
        el('thead', {}, el('tr', {}, el('th', { class: 'l' }, 'Fuente'), el('th', {}, 'Pesos'), el('th', {}, 'Dólares'))),
        el('tbody', {}, fs.map(x => { const s = saldoFoto(foto, x.id);
          return el('tr', {}, el('td', { class: 'l' }, x.nombre, el('span', { class: 'mut' }, ' · ' + x.titular)), el('td', {}, s.ars ? nf.format(+s.ars) : '–'), el('td', {}, s.usd ? nf2.format(+s.usd) : '–')); }),
          el('tr', { class: 'tot' }, el('td', { class: 'l' }, 'Total'), el('td', {}, nf.format(cov.liq.ars)), el('td', {}, nf2.format(cov.liq.usd))),
          k ? el('tr', { class: 'mut' }, el('td', { class: 'l' }, 'Todo en pesos (al dólar de la foto)'), el('td', { colspan: 2 }, $ars(cov.liq.ars + cov.liq.usd * k))) : null))));
  }

  // --- Cobertura ---
  const bloque = (titulo, mon, liq, P, fin, min, corta, primero) => {
    const falta = Math.max(0, -min);
    return el('div', { class: 'card cov' }, el('h3', {}, titulo),
      el('div', { class: 'kv' }, el('span', {}, 'Liquidez'), el('b', {}, monto$(mon, liq))),
      el('div', { class: 'kv' }, el('span', {}, 'Cobros pendientes'), el('b', {}, '+ ' + monto$(mon, P.ing))),
      el('div', { class: 'kv' }, el('span', {}, 'Pagos pendientes'), el('b', {}, '- ' + monto$(mon, P.egr))),
      el('div', { class: 'kv fin' }, el('span', {}, 'Saldo al cierre'), el('b', { class: signCls(fin) }, monto$(mon, fin))),
      el('div', { class: 'estado ' + (corta ? 'mal' : 'bien') }, corta
        ? `No alcanza desde el ${fechaCorta(corta)}: te faltan ${monto$(mon, falta)} como mínimo.`
        : 'Alcanza para todo lo pendiente del mes.'),
      el('div', { class: 'hint' }, primero
        ? `Primer pago: ${fechaCorta(primero)}. Hasta ese día la liquidez en ${mon === 'USD' ? 'dólares' : 'pesos'} puede seguir rindiendo.`
        : 'No hay pagos pendientes.'));
  };
  const resumen = !foto ? null : el('div', { class: 'covs' },
    bloque('Pesos', 'ARS', cov.liq.ars, cov.pend.ARS, cov.finA, cov.minA, cov.cortaA, cov.primerPagoA),
    bloque('Dólares', 'USD', cov.liq.usd, cov.pend.USD, cov.finU, cov.minU, cov.cortaU, cov.primerPagoU));
  const extra = !foto ? null : el('div', { class: 'hint extra' },
    (cov.efectivo.ARS || cov.efectivo.USD) ? `💵 A pagar en efectivo: ${[cov.efectivo.ARS ? $ars(cov.efectivo.ARS) : null, cov.efectivo.USD ? $usd(cov.efectivo.USD) : null].filter(Boolean).join(' + ')}. ` : '',
    k ? `En total, al dólar de la foto: liquidez ${$ars(cov.liq.ars + cov.liq.usd * k)} y saldo al cierre ${$ars(cov.finA + cov.finU * k)}. ` : '',
    'No se cuentan los pagos marcados como pagados ni los anteriores a la fecha de la foto, porque ya están descontados de sus saldos.');

  // --- Calendario del mes ---
  const filas = cov.items.map(it => {
    const cls = ['', it.ingreso ? 'ing' : '', it.pagado ? 'pagado' : '', it.vencido ? 'vencido' : '', it.cuenta && (it.saldoA < 0 || it.saldoU < 0) ? 'corto' : ''].join(' ');
    const chk = el('input', { type: 'checkbox', checked: it.pagado, disabled: !admin || it.tipo === 'ganancias', title: it.ingreso ? 'Cobrado' : 'Pagado',
      onchange: ev => marcarPagado(it, ev.target.checked) });
    const nombre = el('span', { class: admin ? 'lnk' : '', onclick: admin ? () => editarPagoItem(it) : null }, it.nombre);
    const celda = mon => el('td', {}, it.moneda === mon ? (it.ingreso ? '+ ' : '') + (mon === 'USD' ? nf2.format(it.monto) : nf.format(it.monto)) : '');
    return el('tr', { class: cls },
      el('td', { class: 'c' }, chk),
      el('td', {}, it.sinDia ? 's/d' : p2(it.dia)),
      el('td', { class: 'l' }, nombre,
        it.efectivo ? ' 💵' : '', it.detalle ? el('span', { class: 'mut' }, ' · ' + it.detalle) : null,
        it.tipo === 'tarjeta' && it.moneda === 'ARS' ? el('span', { class: 'mut', title: 'Importe del resumen distinto de la suma de la Anual' }, it.ajustado ? ` · resumen ✎ (Anual ${nf.format(it.anual)})` : ' · según Anual') : null,
        it.vencido ? el('span', { class: 'warn' }, ' · anterior a la foto, sin marcar') : null,
        it.sinDia ? el('span', { class: 'warn' }, ' · sin día de pago') : null),
      celda('ARS'), celda('USD'),
      el('td', { class: it.cuenta ? signCls(it.saldoA) : 'mut' }, nf.format(it.saldoA)),
      el('td', { class: it.cuenta ? signCls(it.saldoU) : 'mut' }, nf2.format(it.saldoU)));
  });
  const calendario = el('div', { class: 'card' }, el('h3', {}, 'Vencimientos de ' + MESES[mes - 1] + ' ' + anio),
    cov.items.length ? el('div', { class: 'tscroll' }, el('table', { class: 'mini cal' },
      el('thead', {}, el('tr', {}, el('th', {}, '✓'), el('th', {}, 'Día'), el('th', { class: 'l' }, 'Concepto'), el('th', {}, 'Pesos'), el('th', {}, 'US$'), el('th', {}, 'Saldo $'), el('th', {}, 'Saldo US$'))),
      el('tbody', {},
        foto ? el('tr', { class: 'ini' }, el('td'), el('td', {}, fechaCorta(foto.fecha)), el('td', { class: 'l' }, 'Liquidez de la foto'), el('td'), el('td'),
          el('td', {}, nf.format(cov.liq.ars)), el('td', {}, nf2.format(cov.liq.usd))) : null,
        filas)))
      : el('div', { class: 'hint' }, 'No hay montos cargados para este mes en la Anual.'),
    el('div', { class: 'hint' }, 'Los cobros del día se cuentan antes que los pagos. "s/d" = sin día de pago: se toma el último día del mes. ' + (admin ? 'Tocá el nombre para cambiar el día, marcarlo en efectivo o editarlo.' : '')));

  // --- Historial ---
  const ord = fotosOrd();
  const hist = el('div', { class: 'card' }, el('h3', {}, 'Historial de fotos'),
    ord.length ? el('div', { class: 'tscroll' }, el('table', { class: 'mini' },
      el('thead', {}, el('tr', {}, el('th', { class: 'l' }, 'Fecha'), el('th', {}, 'Dólar'), el('th', {}, 'Pesos'), el('th', {}, 'US$'), el('th', {}, 'Todo en $'), el('th', {}, 'Variación'))),
      el('tbody', {}, [...ord].reverse().map(f => {
        const t = totalesFoto(f), kk = +f.cotizacion || 0;
        const i = ord.indexOf(f), prev = i > 0 ? ord[i - 1] : null;
        const eq = kk ? t.ars + t.usd * kk : null;
        let vari = '';
        if (prev && eq != null && +prev.cotizacion) { const tp = totalesFoto(prev); const d = eq - (tp.ars + tp.usd * +prev.cotizacion); vari = (d > 0 ? '+' : '') + nf.format(d); }
        return el('tr', { class: 'hrow' + (foto && f.id === foto.id ? ' sel' : ''), onclick: () => { state.fotoSel = f.id; render(); } },
          el('td', { class: 'l' }, fechaLarga(f.fecha)), el('td', {}, kk ? nf.format(kk) : ''), el('td', {}, nf.format(t.ars)), el('td', {}, nf2.format(t.usd)),
          el('td', {}, eq != null ? nf.format(eq) : ''), el('td', { class: vari.startsWith('+') ? 'pos' : vari ? 'neg' : '' }, vari));
      }))))
      : el('div', { class: 'hint' }, 'Todavía no hay fotos guardadas.'),
    el('div', { class: 'hint' }, 'Tocá una fila para ver esa foto arriba. "Todo en $" convierte los dólares con el dólar de cada foto.'));

  return el('div', { class: 'saldos' }, ctrl, liquidez, resumen, extra, calendario, hist);
}

// ---- acciones de Saldos (solo admin; la base de datos lo vuelve a verificar) ----
async function marcarPagado(it, v) {
  try {
    let r;
    if (it.tipo === 'concepto') {
      const estado = v ? 'pagado' : (it.mm.monto_real != null ? 'confirmado' : 'proyectado');
      r = await sb.from('montos').update({ estado }).eq('id', it.mm.id);
    } else if (it.tipo === 'suelto') {
      r = await sb.from('pagos_sueltos').update({ pagado: v }).eq('id', it.p.id);
    } else if (it.tipo === 'tarjeta') {
      r = await sb.from('tarjeta_meses').upsert({ tarjeta_id: it.t.id, anio: state.anio, mes: state.saldosMes, pagado: v }, { onConflict: 'tarjeta_id,anio,mes' });
    } else return;
    if (r.error) throw r.error;
    await recargar();
  } catch (e) { fail(e); await recargar(); }
}

function editarPagoItem(it) {
  if (it.tipo === 'suelto') return editarSuelto(it.p);
  if (it.tipo === 'ganancias') return editarGananciasReal(state.saldosMes);
  if (it.tipo === 'tarjeta') return editarTarjetaMes(it);
  const c = it.c, mm = it.mm, mes = state.saldosMes;
  const dia = el('input', { type: 'number', min: 1, max: 31, inputmode: 'numeric', value: it.dia ?? '', placeholder: 'sin día' });
  const habitual = el('input', { type: 'checkbox', checked: mm.dia_pago == null });
  const efectivo = el('input', { type: 'checkbox', checked: !!c.efectivo });
  const pagado = el('input', { type: 'checkbox', checked: it.pagado });
  modal(`${c.nombre} · ${MESES[mes - 1]} ${state.anio}`, el('div', {},
    field('Día del mes en que ' + (it.ingreso ? 'se cobra' : 'se paga'), dia),
    el('label', { class: 'check' }, habitual, 'Es el día habitual de este concepto (se usa en todos los meses)'),
    it.ingreso ? null : el('label', { class: 'check' }, efectivo, 'Se paga en efectivo 💵'),
    el('label', { class: 'check' }, pagado, it.ingreso ? 'Ya está cobrado' : 'Ya está pagado'),
    el('div', { class: 'hint' }, 'Si tildás "habitual", los demás meses sin ajuste usan este día. Si no, el cambio vale solo para ' + MESES[mes - 1] + '.')),
    [
      { text: 'Cancelar' },
      { text: 'Cambiar monto…', keepOpen: true, run: async () => { closeModal(); editarCelda(c, mes); } },
      { text: 'Guardar', kind: 'pri', run: async () => {
        const d = dia.value === '' ? null : parseInt(dia.value, 10);
        if (d != null && (d < 1 || d > 31)) { toast('El día tiene que estar entre 1 y 31'); return false; }
        const upd = { efectivo: it.ingreso ? !!c.efectivo : efectivo.checked };
        if (habitual.checked) upd.dia_pago = d;
        const r1 = await sb.from('conceptos').update(upd).eq('id', c.id);
        const estado = pagado.checked ? 'pagado' : (mm.estado === 'pagado' ? (mm.monto_real != null ? 'confirmado' : 'proyectado') : mm.estado);
        const r2 = await sb.from('montos').update({ dia_pago: habitual.checked ? null : d, estado }).eq('id', mm.id);
        if (r1.error || r2.error) { fail(r1.error || r2.error); return false; }
        await recargar();
      } },
    ]);
}

function editarTarjetaMes(it) {
  const t = it.t, tm = it.tm, mes = state.saldosMes;
  const dia = el('input', { type: 'number', min: 1, max: 31, inputmode: 'numeric', value: it.dia ?? '', placeholder: 'sin día' });
  const habitual = el('input', { type: 'checkbox', checked: !tm || tm.dia_pago == null });
  const imp = el('input', { type: 'number', step: 'any', inputmode: 'decimal', value: tm && tm.importe != null ? tm.importe : '', placeholder: String(Math.round(it.anual)) });
  const impU = el('input', { type: 'number', step: 'any', inputmode: 'decimal', value: tm && tm.importe_usd != null ? tm.importe_usd : '', placeholder: '0' });
  const pagado = el('input', { type: 'checkbox', checked: it.pagado });
  const guardar = async cambios => {
    const r = await sb.from('tarjeta_meses').upsert({ tarjeta_id: t.id, anio: state.anio, mes, ...cambios }, { onConflict: 'tarjeta_id,anio,mes' });
    if (r.error) { fail(r.error); return false; }
    return true;
  };
  modal(`${t.nombre} · ${MESES[mes - 1]} ${state.anio}`, el('div', {},
    field('Día de vencimiento del resumen', dia),
    el('label', { class: 'check' }, habitual, 'Es el día habitual de esta tarjeta (se usa en todos los meses)'),
    field('Total del resumen en pesos', imp),
    el('div', { class: 'hint' }, `En la Anual suman $ ${nf.format(it.anual)}. Si lo dejás vacío se usa ese valor; el resumen real suele ser distinto (por ejemplo, incluye consumos del mes anterior que no están desglosados en la Anual).`),
    field('Total del resumen en dólares (opcional)', impU),
    el('label', { class: 'check' }, pagado, 'Ya está pagado')),
    [
      { text: 'Cancelar' },
      tm && tm.importe != null ? { text: 'Usar el de la Anual', kind: 'danger', run: async () => { if (!await guardar({ importe: null })) return false; await recargar(); } } : null,
      { text: 'Guardar', kind: 'pri', run: async () => {
        const d = dia.value === '' ? null : parseInt(dia.value, 10);
        if (d != null && (d < 1 || d > 31)) { toast('El día tiene que estar entre 1 y 31'); return false; }
        if (habitual.checked) {
          const r = await sb.from('tarjetas').update({ dia_pago: d }).eq('id', t.id);
          if (r.error) { fail(r.error); return false; }
        }
        const ok = await guardar({ dia_pago: habitual.checked ? null : d, importe: imp.value === '' ? null : Math.abs(parseFloat(imp.value)),
          importe_usd: impU.value === '' ? null : Math.abs(parseFloat(impU.value)), pagado: pagado.checked });
        if (!ok) return false;
        await recargar();
      } },
    ].filter(Boolean));
}

function editarSuelto(p) {
  const nombre = el('input', { type: 'text', value: p ? p.nombre : '', placeholder: 'Ej: Médico, Regalo' });
  const dia = el('input', { type: 'number', min: 1, max: 31, inputmode: 'numeric', value: p?.dia ?? '', placeholder: 'sin día' });
  const moneda = comboMoneda(p ? p.moneda : 'ARS');
  const monto = el('input', { type: 'number', step: 'any', inputmode: 'decimal', value: p ? p.monto : '' });
  const efectivo = el('input', { type: 'checkbox', checked: !!p?.efectivo });
  const ingreso = el('input', { type: 'checkbox', checked: !!p?.ingreso });
  const pagado = el('input', { type: 'checkbox', checked: !!p?.pagado });
  const mes = state.saldosMes;
  modal((p ? 'Editar pago suelto' : 'Nuevo pago suelto') + ` · ${MESES[mes - 1]} ${state.anio}`, el('div', {},
    field('Nombre', nombre),
    el('div', { class: 'row2' }, field('Día', dia), field('Moneda', moneda)),
    field('Monto', monto),
    el('label', { class: 'check' }, efectivo, 'Se paga en efectivo 💵'),
    el('label', { class: 'check' }, ingreso, 'Es un cobro (entra plata)'),
    el('label', { class: 'check' }, pagado, 'Ya está pagado / cobrado'),
    el('div', { class: 'hint' }, 'Es solo para este mes y no modifica la planilla Anual.')),
    [
      { text: 'Cancelar' },
      p ? { text: 'Eliminar', kind: 'danger', run: async () => {
        const { error } = await sb.from('pagos_sueltos').delete().eq('id', p.id);
        if (error) { fail(error); return false; }
        await recargar();
      } } : null,
      { text: 'Guardar', kind: 'pri', run: async () => {
        const n = nombre.value.trim();
        if (!n) { toast('Escribí un nombre'); return false; }
        if (monto.value === '') { toast('Ingresá un monto'); return false; }
        const d = dia.value === '' ? null : parseInt(dia.value, 10);
        if (d != null && (d < 1 || d > 31)) { toast('El día tiene que estar entre 1 y 31'); return false; }
        const fila = { anio: state.anio, mes, nombre: n, dia: d, moneda: moneda.value, monto: Math.abs(parseFloat(monto.value)),
          efectivo: efectivo.checked, ingreso: ingreso.checked, pagado: pagado.checked };
        const r = p ? await sb.from('pagos_sueltos').update(fila).eq('id', p.id) : await sb.from('pagos_sueltos').insert(fila);
        if (r.error) { fail(r.error); return false; }
        await recargar();
      } },
    ].filter(Boolean));
}

function editarFoto(f) {
  const base = f || fotosOrd().pop() || null;
  const fecha = el('input', { type: 'date', value: f ? f.fecha : hoyISO() });
  const cotI = el('input', { type: 'number', step: 'any', inputmode: 'decimal', value: (f ? f.cotizacion : base?.cotizacion) ?? '' });
  const info = el('div', { class: 'hint' }, 'Dólar oficial (venta) de ese día: se guarda con la foto para convertir los dólares.');
  const fs = state.fuentes.filter(x => x.activa || (f && (saldoFoto(f, x.id).ars || saldoFoto(f, x.id).usd)));
  const num = v => el('input', { type: 'number', step: 'any', inputmode: 'decimal', value: v || '' });
  const filas = fs.map(x => { const s = base ? saldoFoto(base, x.id) : { ars: 0, usd: 0 }; return { x, ars: num(+s.ars), usd: num(+s.usd) }; });
  const botones = [{ text: 'Cancelar' }];
  if (f) botones.push({ text: 'Eliminar foto', kind: 'danger', run: async () => { eliminarFoto(f); return false; } });
  botones.push({ text: 'Guardar', kind: 'pri', run: async () => {
    if (!fecha.value) { toast('Elegí la fecha'); return false; }
    if (state.fotos.some(x => x.fecha === fecha.value && (!f || x.id !== f.id))) { toast('Ya hay una foto de esa fecha: editala'); return false; }
    const cotz = cotI.value === '' ? null : parseFloat(cotI.value);
    let id = f?.id;
    if (f) {
      const r = await sb.from('fotos').update({ fecha: fecha.value, cotizacion: cotz }).eq('id', f.id);
      if (r.error) { fail(r.error); return false; }
    } else {
      const r = await sb.from('fotos').insert({ fecha: fecha.value, cotizacion: cotz }).select().single();
      if (r.error) { fail(r.error); return false; }
      id = r.data.id;
    }
    const saldos = filas.map(({ x, ars, usd }) => ({ foto_id: id, fuente_id: x.id, ars: ars.value === '' ? 0 : parseFloat(ars.value), usd: usd.value === '' ? 0 : parseFloat(usd.value) }));
    if (saldos.length) {
      const r = await sb.from('foto_saldos').upsert(saldos, { onConflict: 'foto_id,fuente_id' });
      if (r.error) { fail(r.error); return false; }
    }
    state.fotoSel = id;
    await recargar();
  } });
  modal(f ? 'Foto del ' + fechaLarga(f.fecha) : 'Nueva foto de liquidez', el('div', {},
    el('div', { class: 'row2' }, field('Fecha', fecha), field('Dólar oficial venta', cotI)),
    botonCotizacion(cotI, info), info,
    el('table', { class: 'mini fuentes-tbl' },
      el('thead', {}, el('tr', {}, el('th', { class: 'l' }, 'Fuente'), el('th', {}, 'Pesos'), el('th', {}, 'Dólares'))),
      el('tbody', {}, filas.map(({ x, ars, usd }) => el('tr', {}, el('td', { class: 'l' }, x.nombre), el('td', {}, ars), el('td', {}, usd))))),
    el('div', { class: 'hint' }, f ? 'Corregí lo que haga falta.' : (base ? 'Se copiaron los saldos de la última foto: actualizalos con los de hoy.' : 'Cargá el saldo de cada fuente (vacío = 0).'))), botones);
}

function eliminarFoto(f) {
  modal('Eliminar foto', el('div', {}, 'Se borra la foto del ' + fechaLarga(f.fecha) + ' con todos sus saldos. Esto no se puede deshacer.'), [
    { text: 'Cancelar' },
    { text: 'Eliminar', kind: 'danger', run: async () => {
      const { error } = await sb.from('fotos').delete().eq('id', f.id);
      if (error) { fail(error); return false; }
      if (state.fotoSel === f.id) state.fotoSel = null;
      await recargar();
    } },
  ]);
}

function gestionarFuentes() {
  const fila = x => el('div', { class: 'frow' + (x.activa ? '' : ' off') },
    el('span', {}, x.nombre, el('span', { class: 'mut' }, ` · ${TIPOS_FUENTE.find(t => t[0] === x.tipo)?.[1] || x.tipo} · ${x.titular}`)),
    x.activa ? el('button', { class: 'btn small', onclick: () => editarFuente(x) }, 'Editar')
      : el('button', { class: 'btn small', onclick: async () => {
        const { error } = await sb.from('fuentes').update({ activa: true }).eq('id', x.id);
        if (error) return fail(error);
        await recargar(); gestionarFuentes();
      } }, 'Reactivar'));
  const activas = state.fuentes.filter(x => x.activa), quitadas = state.fuentes.filter(x => !x.activa);
  modal('Fuentes de dinero', el('div', {},
    activas.map(fila),
    quitadas.length ? el('div', { class: 'hint', style: 'margin-top:10px' }, 'Quitadas (conservan su historial)') : null,
    quitadas.map(fila)),
    [{ text: 'Cerrar' }, { text: '+ Fuente', kind: 'pri', run: async () => { editarFuente(null); return false; } }]);
}

function editarFuente(x) {
  const nombre = el('input', { type: 'text', value: x ? x.nombre : '', placeholder: 'Ej: Brubank Nico' });
  const tipo = el('select', {}, TIPOS_FUENTE.map(([v, t]) => el('option', { value: v, selected: x && x.tipo === v }, t)));
  const titular = el('select', {}, RESP.map(r => el('option', { value: r, selected: (x ? x.titular : 'Nico') === r }, r)));
  const conf = el('input', { type: 'text', placeholder: 'Escribí BORRAR para borrar por completo' });
  const volver = async () => { gestionarFuentes(); return false; };
  const botones = [{ text: 'Volver', run: volver }];
  if (x) {
    botones.push({ text: 'Quitar', kind: 'danger', run: async () => {
      const { error } = await sb.from('fuentes').update({ activa: false }).eq('id', x.id);
      if (error) { fail(error); return false; }
      await recargar(); return volver();
    } });
    botones.push({ text: 'Borrar…', kind: 'danger', run: async () => {
      if (conf.value.trim().toUpperCase() !== 'BORRAR') { toast('Escribí BORRAR para confirmar'); return false; }
      const { error } = await sb.from('fuentes').delete().eq('id', x.id);
      if (error) { fail(error); return false; }
      await recargar(); return volver();
    } });
  }
  botones.push({ text: 'Guardar', kind: 'pri', run: async () => {
    const n = nombre.value.trim();
    if (!n) { toast('Escribí un nombre'); return false; }
    if (state.fuentes.some(y => y.nombre.toLowerCase() === n.toLowerCase() && (!x || y.id !== x.id))) { toast('Ya existe una fuente con ese nombre'); return false; }
    const fila = { nombre: n, tipo: tipo.value, titular: titular.value };
    const r = x ? await sb.from('fuentes').update(fila).eq('id', x.id)
      : await sb.from('fuentes').insert({ ...fila, orden: Math.max(0, ...state.fuentes.map(y => y.orden)) + 1 });
    if (r.error) { fail(r.error); return false; }
    await recargar(); return volver();
  } });
  modal(x ? 'Editar fuente' : 'Nueva fuente', el('div', {},
    field('Nombre', nombre), el('div', { class: 'row2' }, field('Tipo', tipo), field('Titular', titular)),
    x ? el('div', {}, el('div', { class: 'hint' }, '"Quitar" la oculta de las fotos nuevas pero conserva el historial. "Borrar…" elimina también sus saldos de todas las fotos.'), conf) : null),
    botones);
}

// ============ Análisis de resúmenes de tarjeta ============
const sinTildes = s => String(s ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '');
const XLSX_URL = 'https://cdn.jsdelivr.net/npm/xlsx@0.18.5/dist/xlsx.full.min.js';

// "$6.667.403,05" / "U$S-61,06" / "$-7.566.968,76" -> número (vacío = 0)
function numeroAR(txt) {
  const t = String(txt ?? '').replace(/U\$S|\$|\s/g, '');
  if (!t || t === '-') return 0;
  const n = parseFloat(t.replace(/\./g, '').replace(',', '.'));
  return isFinite(n) ? n : 0;
}
const fechaAR = txt => { const m = String(txt ?? '').match(/(\d{1,2})\/(\d{1,2})\/(\d{4})/); return m ? `${m[3]}-${p2(m[2])}-${p2(m[1])}` : null; };
const redondear2 = n => Math.round(n * 100) / 100;

// Nombre "limpio" del comercio: sin tildes ni mayúsculas, sin el prefijo de Mercado Pago y sin números de local o comprobante.
// Sirve para agrupar y para comparar contra las reglas.
function claveComercio(desc) {
  const t = sinTildes(desc).toLowerCase().replace(/^\s*(merpago|mercpago)\*/, '').replace(/[*#]/g, ' ').trim();
  const palabras = t.split(/\s+/).filter(w => {
    if (!w) return false;
    const digitos = (w.match(/\d/g) || []).length;
    return !(digitos >= 2 || (digitos >= 1 && w.length <= 4));
  });
  return palabras.join(' ').trim() || t;
}

// Lee un resumen de Visa Santander (filas de la planilla) y devuelve los consumos, impuestos y totales. null = formato desconocido.
function parsearResumen(filas) {
  const f = filas.map(r => [0, 1, 2, 3, 4, 5].map(i => String(r[i] ?? '').trim()));
  const buscar = re => f.findIndex(r => re.test(r[0]));
  const iTar = buscar(/terminada en \d{4}/i), iCierre = buscar(/^fecha de cierre/i), iTot = buscar(/^total a pagar/i);
  if (iTar < 0 || iCierre < 0 || iTot < 0 || !f[iCierre + 1] || !f[iTot + 1]) return null;
  const out = { terminacion: f[iTar][0].match(/terminada en (\d{4})/i)[1], cierre: fechaAR(f[iCierre + 1][0]), vencimiento: fechaAR(f[iCierre + 1][1]),
    totalArs: numeroAR(f[iTot + 1][0]), totalUsd: numeroAR(f[iTot + 1][1]), titulares: [], totalesTitular: [], lineas: [] };
  if (!out.cierre) return null;
  let sec = null, titular = null, fecha = null;
  for (const [a, b, c, d, e, g] of f) {
    if (/^aviso importante/i.test(a)) break;
    if (/^pago de tarjeta y devoluciones/i.test(a)) { sec = 'ajustes'; titular = null; fecha = null; continue; }
    const mt = a.match(/^(?:adicional de|tarjeta de)\s+(.+?)\s+-\s+/i);
    if (mt) { sec = 'consumos'; titular = mt[1].trim(); fecha = null; if (!out.titulares.includes(titular)) out.titulares.push(titular); continue; }
    if (/^otros conceptos/i.test(a)) { sec = 'otros'; continue; }
    if (/^total de /i.test(a)) { if (sec === 'consumos') out.totalesTitular.push({ titular, ars: numeroAR(e), usd: numeroAR(g) }); sec = null; continue; }
    if (!sec || /^fecha$/i.test(a) || /^descripci/i.test(a)) continue;
    if (sec === 'otros') {
      if (a && b) out.lineas.push({ tipo: 'IMPUESTO', titular: null, fecha: null, descripcion: a, comercio: claveComercio(a), cuota_nro: null, cuota_total: null, comprobante: '', ars: numeroAR(b), usd: 0 });
      continue;
    }
    if (!b) continue;
    const ars = numeroAR(e), usd = numeroAR(g);
    if (!ars && !usd) continue;
    if (a) fecha = fechaAR(a);
    if (sec === 'ajustes' && /^su pago/i.test(b)) continue;   // pago del resumen anterior: no forma parte del total a pagar
    const mc = c.match(/(\d+)\s+de\s+(\d+)/i);
    out.lineas.push({ tipo: sec === 'ajustes' ? 'AJUSTE' : 'CONSUMO', titular, fecha, descripcion: b, comercio: claveComercio(b),
      cuota_nro: mc ? +mc[1] : null, cuota_total: mc ? +mc[2] : null, comprobante: d === '-' ? '' : d, ars, usd });
  }
  out.sumaArs = redondear2(out.lineas.reduce((s, l) => s + l.ars, 0));
  out.sumaUsd = redondear2(out.lineas.reduce((s, l) => s + l.usd, 0));
  out.difArs = redondear2(out.sumaArs - out.totalArs);
  out.difUsd = redondear2(out.sumaUsd - out.totalUsd);
  return out;
}

// Categoría de una línea: los impuestos y ajustes van a "Impuestos y cargos"; el resto, según la regla más larga que coincida
function categoriaPara(l, reglas, cats) {
  if (l.tipo !== 'CONSUMO') return cats.find(c => c.nombre === 'Impuestos y cargos')?.id || null;
  const clave = claveComercio(l.descripcion);
  const orden = [...reglas].sort((x, y) => y.palabra.length - x.palabra.length);
  return orden.find(r => clave.includes(r.palabra))?.categoria_id || null;
}

function cargarScript(url) {
  if (window.XLSX) return Promise.resolve();
  return new Promise((ok, mal) => { const s = document.createElement('script'); s.src = url; s.onload = ok; s.onerror = () => mal(new Error('no se pudo cargar el lector de Excel')); document.head.append(s); });
}
function filasCSV(texto) {
  const sep = (texto.split('\n')[0].match(/;/g) || []).length > (texto.split('\n')[0].match(/,/g) || []).length ? ';' : ',';
  return texto.split(/\r?\n/).map(l => { const r = []; let cur = '', q = false;
    for (const ch of l) { if (ch === '"') q = !q; else if (ch === sep && !q) { r.push(cur); cur = ''; } else cur += ch; }
    r.push(cur); return r; });
}
async function leerArchivoTabla(file) {
  if (/\.csv$/i.test(file.name)) return filasCSV(await file.text());
  await cargarScript(XLSX_URL);
  const wb = window.XLSX.read(await file.arrayBuffer(), { type: 'array' });
  return window.XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { header: 1, raw: false, defval: '' });
}

// ---- datos ----
const an = () => state.an;
async function cargarAnalisis() {
  const a = an();
  try {
    const [ca, re, ti, rs, co] = await Promise.all([
      fetchAll(() => sb.from('categorias').select('*').order('orden')),
      fetchAll(() => sb.from('reglas_categoria').select('*').order('id')),
      fetchAll(() => sb.from('titulares').select('*').order('nombre')),
      fetchAll(() => sb.from('resumenes').select('*').order('id')),
      fetchAll(() => sb.from('consumos').select('*').order('id')),
    ]);
    Object.assign(a, { categorias: ca, reglas: re, titulares: ti, resumenes: rs, consumos: co, ok: true });
    if (!a.sel || !rs.some(r => r.id === a.sel)) a.sel = [...rs].sort((x, y) => (x.fecha_cierre < y.fecha_cierre ? 1 : -1))[0]?.id || null;
  } catch (e) { console.warn('Análisis no disponible', e); a.ok = false; }
  a.cargado = true;
}
const recargarAnalisis = async () => { await cargarAnalisis(); render(); };
const personaDe = c => (c.titular ? (an().titulares.find(t => t.nombre === c.titular)?.responsable || 'Familiar') : '');
const resumenDe = c => an().resumenes.find(r => r.id === c.resumen_id);
const enPesos = c => +c.ars + +c.usd * (+resumenDe(c)?.cotizacion || 0);
const pasaPersona = c => !an().persona || (c.titular && personaDe(c) === an().persona);
const nombreResumen = r => `${state.tarjetas.find(t => t.id === r.tarjeta_id)?.nombre || 'Tarjeta'} · vence ${fechaLarga(r.fecha_vencimiento || r.fecha_cierre)}`;
const sumarMes = (anio, mes, k) => { const t = anio * 12 + (mes - 1) + k; return Math.floor(t / 12) * 100 + (t % 12) + 1; };
const etiquetaMes = ym => `${MESES[(ym % 100) - 1]} ${Math.floor(ym / 100)}`;

function cuotasPendientes() {
  const ultimo = new Map();
  for (const r of an().resumenes) { const p = ultimo.get(r.tarjeta_id); if (!p || r.fecha_cierre > p.fecha_cierre) ultimo.set(r.tarjeta_id, r); }
  const detalle = [], meses = new Map();
  for (const r of ultimo.values()) {
    for (const c of an().consumos.filter(x => x.resumen_id === r.id && x.cuota_total > x.cuota_nro && pasaPersona(x))) {
      const restan = c.cuota_total - c.cuota_nro, monto = enPesos(c);
      detalle.push({ r, c, restan, monto, termina: sumarMes(r.anio, r.mes, restan) });
      for (let k = 1; k <= restan; k++) { const ym = sumarMes(r.anio, r.mes, k); meses.set(ym, (meses.get(ym) || 0) + monto); }
    }
  }
  detalle.sort((x, y) => y.monto - x.monto);
  return { detalle, meses: [...meses.entries()].sort((x, y) => x[0] - y[0]) };
}

// ---- pantalla ----
function vistaAnalisis() {
  const admin = esAdmin(), a = an();
  if (!a.cargado) return el('div', { class: 'saldos' }, el('div', { class: 'card' }, 'Cargando…'));
  if (!a.ok) return el('div', { class: 'saldos' }, el('div', { class: 'card' },
    'Todavía falta crear las tablas de Análisis: ejecutá migracion_analisis.sql en el SQL Editor de Supabase y recargá la página.'));
  const res = a.resumenes.find(r => r.id === a.sel);
  const ordenados = [...a.resumenes].sort((x, y) => (x.fecha_cierre < y.fecha_cierre ? 1 : -1));
  const ctrl = el('div', { class: 'ctrl' },
    ordenados.length ? el('select', { onchange: ev => { a.sel = ev.target.value; a.abierta = null; render(); } },
      ordenados.map(r => el('option', { value: r.id, selected: r.id === a.sel }, nombreResumen(r)))) : null,
    el('select', { title: 'Ver los consumos de una persona', onchange: ev => { a.persona = ev.target.value; render(); } },
      el('option', { value: '' }, 'Persona: todas'), RESP.map(p => el('option', { value: p, selected: a.persona === p }, p))),
    admin ? el('button', { class: 'btn pri', onclick: cargarResumen }, '+ Cargar resumen') : null,
    admin ? el('button', { class: 'btn', onclick: gestionarCategorias }, 'Categorías') : null,
    admin ? el('button', { class: 'btn', onclick: gestionarReglas }, 'Reglas') : null,
    admin && res ? el('button', { class: 'btn', onclick: () => eliminarResumen(res) }, 'Eliminar resumen') : null);
  if (!res) return el('div', { class: 'saldos' }, ctrl, el('div', { class: 'card' }, el('h3', {}, 'Análisis de tarjetas'),
    el('div', { class: 'hint' }, admin ? 'Todavía no cargaste ningún resumen. Tocá "+ Cargar resumen" y elegí el Excel que descargás del banco.' : 'Todavía no hay resúmenes cargados.')));

  const propios = a.consumos.filter(c => c.resumen_id === res.id);
  const filtrados = propios.filter(pasaPersona);
  const cot = +res.cotizacion || 0;
  const tarjeta = state.tarjetas.find(t => t.id === res.tarjeta_id);
  const sumaA = redondear2(propios.reduce((s, c) => s + +c.ars, 0)), sumaU = redondear2(propios.reduce((s, c) => s + +c.usd, 0));
  const okTotal = Math.abs(sumaA - +res.total_ars) < 0.05 && Math.abs(sumaU - +res.total_usd) < 0.05;

  const cab = el('div', { class: 'card' }, el('h3', {}, 'Resumen ' + (tarjeta ? tarjeta.nombre : '')),
    el('div', { class: 'kv' }, el('span', {}, 'Cierre / vencimiento'), el('b', {}, `${fechaLarga(res.fecha_cierre)} / ${res.fecha_vencimiento ? fechaLarga(res.fecha_vencimiento) : '–'}`)),
    el('div', { class: 'kv' }, el('span', {}, 'Total a pagar'), el('b', {}, `${$ars(+res.total_ars)} + ${$usd(+res.total_usd)}`)),
    el('div', { class: 'kv' }, el('span', {}, 'Dólar para convertir'), el('b', {}, cot ? nf.format(cot) : 'sin cargar')),
    el('div', { class: 'estado ' + (okTotal ? 'bien' : 'mal') }, okTotal ? '✓ Los consumos cargados suman exactamente el total del resumen.'
      : `⚠ Los consumos cargados difieren del total: ${$ars(sumaA - +res.total_ars)} y ${$usd(sumaU - +res.total_usd)}.`));

  // --- gasto por categoría del resumen elegido ---
  const grupos = new Map();
  for (const c of filtrados) { const k = c.categoria_id || 'null'; const g = grupos.get(k) || { k, lineas: [], total: 0 }; g.lineas.push(c); g.total += enPesos(c); grupos.set(k, g); }
  const lista = [...grupos.values()].sort((x, y) => y.total - x.total);
  const totalGral = lista.reduce((s, g) => s + g.total, 0);
  const maxG = Math.max(1, ...lista.map(g => Math.abs(g.total)));
  const filasCat = lista.flatMap(g => {
    const nombre = g.k === 'null' ? 'Sin clasificar' : (a.categorias.find(c => c.id === g.k)?.nombre || '?');
    const abierta = a.abierta === g.k;
    const fila = el('tr', { class: 'hrow' + (g.k === 'null' ? ' sinclas' : ''), onclick: () => { a.abierta = abierta ? null : g.k; render(); } },
      el('td', { class: 'l' }, (abierta ? '▾ ' : '▸ ') + nombre, el('span', { class: 'mut' }, ` · ${g.lineas.length}`)),
      el('td', { class: 'ibarra' }, el('div', { class: 'ibar', style: `width:${Math.max(2, Math.round(Math.abs(g.total) / maxG * 100))}%` })),
      el('td', {}, nf.format(g.total)), el('td', { class: 'mut' }, totalGral ? Math.round(g.total / totalGral * 100) + '%' : ''));
    if (!abierta) return [fila];
    const det = [...g.lineas].sort((x, y) => (x.fecha || '') < (y.fecha || '') ? -1 : 1).map(c => el('tr', { class: 'det' },
      el('td', { class: 'l', colspan: 2 }, (c.fecha ? fechaCorta(c.fecha) + '  ' : ''),
        el('span', { class: admin && c.tipo === 'CONSUMO' ? 'lnk' : '', onclick: admin && c.tipo === 'CONSUMO' ? ev => { ev.stopPropagation(); asignarCategoria([c], claveComercio(c.descripcion) || c.descripcion); } : null }, c.descripcion.trim()),
        c.cuota_total ? el('span', { class: 'mut' }, ` · cuota ${c.cuota_nro} de ${c.cuota_total}`) : null),
      el('td', {}, +c.ars ? nf.format(+c.ars) : (+c.usd ? 'US$ ' + nf2.format(+c.usd) : '')), el('td', {})));
    return [fila, ...det];
  });
  const gasto = el('div', { class: 'card' }, el('h3', {}, 'Gasto por categoría', el('span', { class: 'mut' }, a.persona ? ` · solo ${a.persona}` : '')),
    filasCat.length ? el('div', { class: 'tscroll' }, el('table', { class: 'mini' },
      el('thead', {}, el('tr', {}, el('th', { class: 'l' }, 'Categoría'), el('th', {}), el('th', {}, 'Total $'), el('th', {}, '%'))),
      el('tbody', {}, filasCat, el('tr', { class: 'tot' }, el('td', { class: 'l' }, 'Total'), el('td'), el('td', {}, nf.format(totalGral)), el('td'))))) : el('div', { class: 'hint' }, 'No hay consumos para esta selección.'),
    el('div', { class: 'hint' }, 'Los dólares se pasan a pesos con el dólar del resumen.' + (a.persona ? ' Con una persona elegida no se incluyen impuestos ni ajustes del resumen.' : '') + (admin ? ' Tocá un consumo para cambiarle la categoría.' : '')));

  // --- comercios sin clasificar (de todos los resúmenes) ---
  const sin = new Map();
  for (const c of a.consumos.filter(x => !x.categoria_id && x.tipo === 'CONSUMO' && pasaPersona(x))) {
    const k = claveComercio(c.descripcion) || c.descripcion; const g = sin.get(k) || { k, lineas: [], total: 0 }; g.lineas.push(c); g.total += enPesos(c); sin.set(k, g);
  }
  const sinLista = [...sin.values()].sort((x, y) => Math.abs(y.total) - Math.abs(x.total));
  const sinCard = !sinLista.length ? null : el('div', { class: 'card' }, el('h3', {}, `Comercios sin clasificar (${sinLista.length})`),
    el('div', { class: 'tscroll lim' }, el('table', { class: 'mini' }, el('tbody', {}, sinLista.map(g => el('tr', {},
      el('td', { class: 'l' }, g.k, el('span', { class: 'mut' }, ` · ${g.lineas.length} ${g.lineas.length === 1 ? 'consumo' : 'consumos'}`)),
      el('td', {}, nf.format(g.total)),
      el('td', {}, admin ? el('button', { class: 'btn small', onclick: () => asignarCategoria(g.lineas, g.k) }, 'Asignar') : '')))))),
    el('div', { class: 'hint' }, 'Al asignar una categoría podés dejar la regla guardada: los próximos resúmenes se clasifican solos.'));

  // --- evolución por categoría y mes ---
  const porMes = new Map();
  for (const r of a.resumenes) { const ym = r.anio * 100 + r.mes; if (!porMes.has(ym)) porMes.set(ym, []); porMes.get(ym).push(r.id); }
  const cols = [...porMes.keys()].sort((x, y) => x - y).slice(-12);
  const celdas = new Map();   // categoria -> ym -> total
  for (const c of a.consumos.filter(pasaPersona)) {
    const r = resumenDe(c); if (!r) continue; const ym = r.anio * 100 + r.mes; if (!cols.includes(ym)) continue;
    const k = c.categoria_id || 'null'; if (!celdas.has(k)) celdas.set(k, new Map()); celdas.get(k).set(ym, (celdas.get(k).get(ym) || 0) + enPesos(c));
  }
  const filasEv = [...celdas.entries()].map(([k, m]) => ({ k, m, tot: [...m.values()].reduce((s, v) => s + v, 0) })).sort((x, y) => y.tot - x.tot);
  const maxGlobal = Math.max(1, ...filasEv.flatMap(f => [...f.m.values()].map(Math.abs)));
  const evol = el('div', { class: 'card' }, el('h3', {}, 'Evolución por categoría y mes', el('span', { class: 'mut' }, ' · según el mes de vencimiento')),
    cols.length ? el('div', { class: 'tscroll' }, el('table', { class: 'mini evol' },
      el('thead', {}, el('tr', {}, el('th', { class: 'l' }, 'Categoría'), cols.map(ym => el('th', {}, etiquetaMes(ym))))),
      el('tbody', {}, filasEv.map(({ k, m }) => { const mx = cols.length > 1 ? Math.max(1, ...[...m.values()].map(Math.abs)) : maxGlobal;
          return el('tr', {}, el('td', { class: 'l' }, k === 'null' ? 'Sin clasificar' : (a.categorias.find(c => c.id === k)?.nombre || '?')),
            cols.map(ym => { const v = m.get(ym); return el('td', { class: 'heat', style: v ? `background:rgba(15,118,110,${(0.08 + 0.42 * Math.min(1, Math.abs(v) / mx)).toFixed(2)})` : '' }, v ? nf.format(v) : ''); })); }),
        el('tr', { class: 'tot' }, el('td', { class: 'l' }, 'Total'), cols.map(ym => el('td', {}, nf.format(filasEv.reduce((s, f) => s + (f.m.get(ym) || 0), 0)))))))) : el('div', { class: 'hint' }, 'Todavía no hay datos.'),
    el('div', { class: 'hint' }, 'Con más resúmenes cargados se ve cómo cambia cada categoría de un mes a otro.'));

  // --- cuotas pendientes ---
  const cp = cuotasPendientes();
  const cuotas = el('div', { class: 'card' }, el('h3', {}, 'Cuotas pendientes', el('span', { class: 'mut' }, ' · según el último resumen de cada tarjeta')),
    cp.detalle.length ? el('div', {},
      el('div', { class: 'tscroll' }, el('table', { class: 'mini' },
        el('thead', {}, el('tr', {}, el('th', { class: 'l' }, 'Mes'), el('th', {}, 'Cuotas a pagar'))),
        el('tbody', {}, cp.meses.map(([ym, v]) => el('tr', {}, el('td', { class: 'l' }, etiquetaMes(ym)), el('td', {}, nf.format(v))))))),
      el('div', { class: 'tscroll', style: 'margin-top:10px' }, el('table', { class: 'mini' },
        el('thead', {}, el('tr', {}, el('th', { class: 'l' }, 'Compra'), el('th', {}, 'Cuota'), el('th', {}, 'Restan'), el('th', {}, 'Monto'), el('th', {}, 'Termina'))),
        el('tbody', {}, cp.detalle.map(({ c, restan, monto, termina }) => el('tr', {},
          el('td', { class: 'l' }, c.descripcion.trim(), el('span', { class: 'mut' }, ' · ' + (state.tarjetas.find(t => t.id === resumenDe(c).tarjeta_id)?.nombre || ''))),
          el('td', {}, `${c.cuota_nro} de ${c.cuota_total}`), el('td', {}, restan), el('td', {}, nf.format(monto)), el('td', {}, etiquetaMes(termina)))))))) :
      el('div', { class: 'hint' }, 'No hay compras en cuotas pendientes en el último resumen.'),
    el('div', { class: 'hint' }, 'Es lo que ya está comprometido para los próximos meses; no incluye compras nuevas.'));

  return el('div', { class: 'saldos' }, ctrl, cab, gasto, sinCard, evol, cuotas);
}

// ---- cargar un resumen ----
function cargarResumen() {
  const inp = el('input', { type: 'file', accept: '.xlsx,.xls,.csv' });
  modal('Cargar resumen de tarjeta', el('div', {},
    field('Archivo del resumen (Excel o CSV)', inp),
    el('div', { class: 'hint' }, 'Por ahora se reconoce el formato de la Visa Santander; las demás tarjetas se suman cuando tengamos un ejemplo. El archivo se lee en tu navegador y no se sube a ningún lado: solo se guardan los consumos.')),
    [{ text: 'Cancelar' }, { text: 'Leer archivo', kind: 'pri', run: async () => {
      const f = inp.files[0];
      if (!f) { toast('Elegí un archivo'); return false; }
      let filas;
      try { filas = await leerArchivoTabla(f); } catch (e) { toast('No pude leer el archivo: ' + e.message); return false; }
      await importarDesdeFilas(filas, f.name);
      return false;
    } }]);
}

async function importarDesdeFilas(filas, nombreArchivo) {
  const a = an();
  const res = parsearResumen(filas);
  if (!res || !res.lineas.length) { toast('No reconocí el formato: por ahora solo la Visa Santander'); return; }
  const ven = res.vencimiento || res.cierre;
  const anio = +ven.slice(0, 4), mes = +ven.slice(5, 7);
  const comboT = el('select', {}, el('option', { value: '' }, '— elegí la tarjeta —'),
    state.tarjetas.filter(t => t.activa).map(t => el('option', { value: t.id, selected: t.terminacion === res.terminacion }, t.nombre)));
  const mapas = res.titulares.map(n => ({ n, sel: el('select', {}, el('option', { value: '' }, '— ¿quién es? —'),
    RESP.map(p => el('option', { value: p, selected: a.titulares.find(t => t.nombre === n)?.responsable === p }, p))) }));
  const cotI = el('input', { type: 'number', step: 'any', inputmode: 'decimal',
    value: (anio === state.anio ? state.meses.get(mes)?.cotizacion_venta : null) ?? [...state.fotos].sort((x, y) => (x.fecha < y.fecha ? 1 : -1))[0]?.cotizacion ?? '' });
  const infoC = el('div', { class: 'hint' }, 'Dólar oficial (venta) para pasar a pesos los consumos en dólares.');
  const existe = () => a.resumenes.find(r => r.tarjeta_id === comboT.value && r.fecha_cierre === res.cierre);
  const reemplazar = el('input', { type: 'checkbox' });
  const sinClas = res.lineas.filter(l => l.tipo === 'CONSUMO' && !categoriaPara(l, a.reglas, a.categorias)).length;
  const dif = res.difArs || res.difUsd;
  modal('Resumen listo para cargar', el('div', {},
    el('div', { class: 'kv' }, el('span', {}, 'Tarjeta terminada en'), el('b', {}, res.terminacion)),
    el('div', { class: 'kv' }, el('span', {}, 'Cierre / vencimiento'), el('b', {}, `${fechaLarga(res.cierre)} / ${fechaLarga(ven)}`)),
    el('div', { class: 'kv' }, el('span', {}, 'Total a pagar'), el('b', {}, `${$ars(res.totalArs)} + ${$usd(res.totalUsd)}`)),
    el('div', { class: 'kv' }, el('span', {}, 'Renglones leídos'), el('b', {}, `${res.lineas.length} (${sinClas} comercios a clasificar)`)),
    el('div', { class: 'estado ' + (dif ? 'mal' : 'bien') }, dif ? `⚠ Lo leído difiere del total: ${$ars(res.difArs)} y ${$usd(res.difUsd)}. Revisá el archivo antes de importar.` : '✓ Lo leído suma exactamente el total a pagar.'),
    field('Tarjeta de la app', comboT),
    mapas.map(m => field('Titular: ' + m.n, m.sel)),
    field('Dólar oficial venta', cotI), botonCotizacion(cotI, infoC), infoC,
    el('label', { class: 'check' }, reemplazar, 'Si ya cargué este resumen, reemplazarlo')),
    [{ text: 'Cancelar' }, { text: 'Importar', kind: 'pri', run: async () => {
      if (!comboT.value) { toast('Elegí a qué tarjeta corresponde'); return false; }
      if (mapas.some(m => !m.sel.value)) { toast('Indicá quién es cada titular'); return false; }
      const cotz = cotI.value === '' ? null : parseFloat(cotI.value);
      if (res.lineas.some(l => l.usd) && !cotz) { toast('Falta el dólar para convertir los consumos en dólares'); return false; }
      const ex = existe();
      if (ex && !reemplazar.checked) { toast('Ese resumen ya está cargado: tildá "reemplazarlo" si querés volver a importarlo'); return false; }
      if (ex) { const r = await sb.from('resumenes').delete().eq('id', ex.id); if (r.error) { fail(r.error); return false; } }
      const rt = await sb.from('titulares').upsert(mapas.map(m => ({ nombre: m.n, responsable: m.sel.value })), { onConflict: 'nombre' });
      if (rt.error) { fail(rt.error); return false; }
      const tj = state.tarjetas.find(t => t.id === comboT.value);
      if (tj && tj.terminacion !== res.terminacion) { const r = await sb.from('tarjetas').update({ terminacion: res.terminacion }).eq('id', tj.id); if (r.error) { fail(r.error); return false; } }
      const rr = await sb.from('resumenes').insert({ tarjeta_id: comboT.value, anio, mes, fecha_cierre: res.cierre, fecha_vencimiento: res.vencimiento,
        total_ars: res.totalArs, total_usd: res.totalUsd, cotizacion: cotz, archivo: nombreArchivo }).select().single();
      if (rr.error) { fail(rr.error); return false; }
      const filasDb = res.lineas.map((l, i) => ({ resumen_id: rr.data.id, linea: i + 1, titular: l.titular, fecha: l.fecha, descripcion: l.descripcion, comercio: l.comercio,
        cuota_nro: l.cuota_nro, cuota_total: l.cuota_total, comprobante: l.comprobante, ars: l.ars, usd: l.usd, tipo: l.tipo, categoria_id: categoriaPara(l, a.reglas, a.categorias) }));
      for (let i = 0; i < filasDb.length; i += 200) {
        const r = await sb.from('consumos').insert(filasDb.slice(i, i + 200));
        if (r.error) { fail(r.error); return false; }
      }
      a.sel = rr.data.id; a.abierta = null;
      await recargar();           // refresca tarjetas (terminación)
      await recargarAnalisis();
      toast(sinClas ? `Resumen cargado. Quedaron ${sinClas} consumos sin clasificar: asignales categoría abajo.` : 'Resumen cargado y clasificado.');
    } }]);
}

function eliminarResumen(r) {
  modal('Eliminar resumen', el('div', {}, `Se borra el resumen ${nombreResumen(r)} con todos sus consumos. Esto no se puede deshacer.`), [
    { text: 'Cancelar' },
    { text: 'Eliminar', kind: 'danger', run: async () => {
      const { error } = await sb.from('resumenes').delete().eq('id', r.id);
      if (error) { fail(error); return false; }
      an().sel = null; await recargarAnalisis();
    } }]);
}

// ---- categorías y reglas ----
const comboCategorias = sel => el('select', {}, el('option', { value: '' }, '— Sin clasificar —'),
  an().categorias.map(c => el('option', { value: c.id, selected: c.id === sel }, c.nombre)));

async function aplicarCategoria(ids, categoriaId) {
  for (let i = 0; i < ids.length; i += 100) {
    const { error } = await sb.from('consumos').update({ categoria_id: categoriaId }).in('id', ids.slice(i, i + 100));
    if (error) return error;
  }
  return null;
}

function asignarCategoria(lineas, clave) {
  const a = an();
  const cat = comboCategorias(lineas.length === 1 ? lineas[0].categoria_id : null);
  const palabra = el('input', { type: 'text', value: clave });
  const aplicar = el('input', { type: 'checkbox', checked: true });
  modal('Asignar categoría', el('div', {},
    el('div', {}, el('b', {}, clave), el('span', { class: 'mut' }, ` · ${lineas.length} ${lineas.length === 1 ? 'consumo' : 'consumos'}`)),
    field('Categoría', cat),
    field('Palabra del comercio para la regla', palabra),
    el('label', { class: 'check' }, aplicar, 'Recordarlo: aplicar a todos los consumos parecidos y a los próximos resúmenes'),
    el('div', { class: 'hint' }, 'Sin tildar, el cambio vale solo para lo que tocaste.')),
    [{ text: 'Cancelar' }, { text: 'Guardar', kind: 'pri', run: async () => {
      const catId = cat.value || null;
      let ids = lineas.map(l => l.id);
      if (aplicar.checked && catId) {
        const p = sinTildes(palabra.value).toLowerCase().trim();
        if (p.length < 3) { toast('La palabra de la regla es muy corta'); return false; }
        const r = await sb.from('reglas_categoria').upsert({ palabra: p, categoria_id: catId }, { onConflict: 'palabra' });
        if (r.error) { fail(r.error); return false; }
        ids = [...new Set([...ids, ...a.consumos.filter(c => c.tipo === 'CONSUMO' && !c.categoria_id && claveComercio(c.descripcion).includes(p)).map(c => c.id)])];
      }
      const err = await aplicarCategoria(ids, catId);
      if (err) { fail(err); return false; }
      await recargarAnalisis();
    } }]);
}

function gestionarCategorias() {
  const a = an();
  const fila = c => el('div', { class: 'frow' },
    el('span', {}, c.nombre, el('span', { class: 'mut' }, ` · ${a.consumos.filter(x => x.categoria_id === c.id).length} consumos`)),
    el('button', { class: 'btn small', onclick: () => editarCategoria(c) }, 'Editar'));
  modal('Categorías', el('div', { class: 'lim' }, a.categorias.map(fila)),
    [{ text: 'Cerrar' }, { text: '+ Categoría', kind: 'pri', run: async () => { editarCategoria(null); return false; } }]);
}
function editarCategoria(c) {
  const a = an();
  const nombre = el('input', { type: 'text', value: c ? c.nombre : '', placeholder: 'Ej: Regalos' });
  const conf = el('input', { type: 'text', placeholder: 'Escribí BORRAR para eliminarla' });
  const volver = async () => { gestionarCategorias(); return false; };
  const botones = [{ text: 'Volver', run: volver }];
  if (c) botones.push({ text: 'Eliminar…', kind: 'danger', run: async () => {
    if (conf.value.trim().toUpperCase() !== 'BORRAR') { toast('Escribí BORRAR para confirmar'); return false; }
    const { error } = await sb.from('categorias').delete().eq('id', c.id);
    if (error) { fail(error); return false; }
    await cargarAnalisis(); render(); return volver();
  } });
  botones.push({ text: 'Guardar', kind: 'pri', run: async () => {
    const n = nombre.value.trim();
    if (!n) { toast('Escribí un nombre'); return false; }
    if (a.categorias.some(x => x.nombre.toLowerCase() === n.toLowerCase() && (!c || x.id !== c.id))) { toast('Ya existe una categoría con ese nombre'); return false; }
    const r = c ? await sb.from('categorias').update({ nombre: n }).eq('id', c.id)
      : await sb.from('categorias').insert({ nombre: n, orden: Math.max(0, ...a.categorias.map(x => x.orden)) + 1 });
    if (r.error) { fail(r.error); return false; }
    await cargarAnalisis(); render(); return volver();
  } });
  modal(c ? 'Editar categoría' : 'Nueva categoría', el('div', {}, field('Nombre', nombre),
    c ? el('div', {}, el('div', { class: 'hint' }, 'Al eliminarla, sus consumos quedan sin clasificar y se borran sus reglas.'), conf) : null), botones);
}

function gestionarReglas() {
  const a = an();
  const filtro = el('input', { type: 'text', placeholder: 'Buscar…' });
  const lista = el('div', { class: 'lim' });
  const pintar = () => {
    const q = sinTildes(filtro.value).toLowerCase().trim();
    lista.replaceChildren(...[...a.reglas].filter(r => !q || r.palabra.includes(q) || (a.categorias.find(c => c.id === r.categoria_id)?.nombre || '').toLowerCase().includes(q))
      .sort((x, y) => x.palabra.localeCompare(y.palabra)).map(r => el('div', { class: 'frow' },
        el('span', {}, r.palabra, el('span', { class: 'mut' }, ' → ' + (a.categorias.find(c => c.id === r.categoria_id)?.nombre || '?'))),
        el('button', { class: 'btn small', onclick: () => editarRegla(r) }, 'Editar'))));
  };
  filtro.oninput = pintar; pintar();
  modal('Reglas de clasificación', el('div', {}, filtro, lista,
    el('div', { class: 'hint' }, 'Cada regla dice: si el comercio contiene esta palabra, va a esa categoría. Se usa la palabra más larga que coincida.')),
    [{ text: 'Cerrar' },
      { text: 'Aplicar a sin clasificar', run: async () => {
        const ids = new Map();
        for (const c of a.consumos.filter(x => x.tipo === 'CONSUMO' && !x.categoria_id)) { const k = categoriaPara(c, a.reglas, a.categorias); if (k) { if (!ids.has(k)) ids.set(k, []); ids.get(k).push(c.id); } }
        for (const [k, lst] of ids) { const err = await aplicarCategoria(lst, k); if (err) { fail(err); return false; } }
        await recargarAnalisis(); toast([...ids.values()].reduce((s, l) => s + l.length, 0) + ' consumos clasificados');
      } },
      { text: '+ Regla', kind: 'pri', run: async () => { editarRegla(null); return false; } }]);
}
function editarRegla(r) {
  const a = an();
  const palabra = el('input', { type: 'text', value: r ? r.palabra : '', placeholder: 'Ej: farmacity' });
  const cat = el('select', {}, a.categorias.map(c => el('option', { value: c.id, selected: r && r.categoria_id === c.id }, c.nombre)));
  const volver = async () => { gestionarReglas(); return false; };
  const botones = [{ text: 'Volver', run: volver }];
  if (r) botones.push({ text: 'Eliminar', kind: 'danger', run: async () => {
    const { error } = await sb.from('reglas_categoria').delete().eq('id', r.id);
    if (error) { fail(error); return false; }
    await cargarAnalisis(); render(); return volver();
  } });
  botones.push({ text: 'Guardar', kind: 'pri', run: async () => {
    const p = sinTildes(palabra.value).toLowerCase().trim();
    if (p.length < 3) { toast('La palabra es muy corta'); return false; }
    if (a.reglas.some(x => x.palabra === p && (!r || x.id !== r.id))) { toast('Ya hay una regla con esa palabra'); return false; }
    const x = r ? await sb.from('reglas_categoria').update({ palabra: p, categoria_id: cat.value }).eq('id', r.id)
      : await sb.from('reglas_categoria').insert({ palabra: p, categoria_id: cat.value });
    if (x.error) { fail(x.error); return false; }
    await cargarAnalisis(); render(); return volver();
  } });
  modal(r ? 'Editar regla' : 'Nueva regla', el('div', {}, field('Palabra del comercio', palabra), field('Categoría', cat),
    el('div', { class: 'hint' }, 'Se escribe sin tildes y en minúsculas. Vale para los próximos resúmenes y para "Aplicar a sin clasificar".')), botones);
}

// ============ Arranque ============
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
iniciar().catch(fail);
