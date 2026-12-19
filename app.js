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
  const traer = conCotizacion ? el('button', { class: 'btn small', type: 'button', onclick: async ev => {
    const b = ev.currentTarget; b.disabled = true; b.textContent = 'Buscando…';
    try {
      const { valor, fuente } = await cotizacionOficial();
      inp.value = valor;
      info.textContent = `Dólar oficial (venta) de hoy según ${fuente}. Revisalo y tocá Guardar.`;
    } catch (_) { toast('No se pudo traer la cotización: cargala a mano'); }
    b.disabled = false; b.textContent = 'Traer la de hoy';
  } }, 'Traer la de hoy') : null;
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
    render();
  } catch (e) { fail(e); }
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
const deGrupo = g => todosGrupo(g).filter(visible);                   // lo que muestra la vista
const sumGrupo = (g, mes) => deGrupo(g).reduce((s, c) => s + (val(c.id, mes) || 0), 0);
const baseGanancias = () => state.conceptos.find(c => c.grupo === 'INGRESO' && c.base_ganancias);
// Imp. ganancias del mes: si hay importe real (recibo) manda ese; si no, % estimado × concepto base
function impGanancias(mes) {
  const base = baseGanancias();
  if (!base || !visible(base)) return 0;
  const m = state.meses.get(mes);
  if (m && m.ganancias_real != null) return -(+m.ganancias_real);
  return -(val(base.id, mes) || 0) * (+(m?.pct_ganancias || 0));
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

function render() {
  const app = $('#app');
  // Conserva la posición de la grilla al volver a dibujar (salvo al cambiar de año)
  const previo = $('.wrap');
  const pos = previo && !state.irArriba ? [previo.scrollTop, previo.scrollLeft] : [0, 0];
  state.irArriba = false;
  const selAnio = el('select', { onchange: ev => { state.irArriba = true; cargarAnio(parseInt(ev.target.value, 10)); } },
    state.anios.map(a => el('option', { value: a, selected: a === state.anio }, a)));
  const fila1 = el('div', { class: 'barrow' },
    el('h1', {}, 'Finanzas'), selAnio,
    esAdmin() ? el('button', { class: 'btn', onclick: nuevoAnio }, '+ Año') : null,
    el('span', { class: 'badge' }, esAdmin() ? 'Admin' : 'Solo lectura'),
    el('button', { class: 'btn', onclick: salir }, 'Salir'));
  const filtros = el('div', { class: 'filtros' },
    el('span', { class: 'badge' }, 'Ver:'),
    chip('Todos', state.filtro.size === 0, () => { state.filtro.clear(); render(); }),
    RESP.map(r => chip(r, state.filtro.has(r), () => alternarFiltro(r))));
  app.replaceChildren(el('div', { class: 'bar' }, fila1, filtros), el('div', { class: 'wrap' }, tabla()));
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

  // --- Resumen ---
  body.append(
    fila(['SALDO', state.filtro.size ? el('span', { class: 'vista' }, ' · vista: ' + [...state.filtro].join(' + ')) : null], saldo, { cls: 'sum s1', cellCls: v => signCls(v), signed: true }),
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
        if (mes?.cerrado) return toast('Mes cerrado: reabrilo (🔓) para cambiar la cotización');
        askNumber(`Cotización ${MESES[m - 1]} ${state.anio}`, mes?.cotizacion_venta, v => guardarMes(m, { cotizacion_venta: v }),
          'Dólar oficial, cotización de venta.', true);
      } : null,
    }),
  );
  body.append(el('tr', { class: 'meta' },
    el('td', { class: 'name' }, 'Cierre del Mes'),
    M.map(m => {
      const c = state.meses.get(m)?.cerrado;
      const td = el('td', { class: 'cell' }, el('span', { class: admin ? 'lock' : '' }, c ? '🔒' : '🔓'));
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
      const bloques = state.tarjetas.filter(t => t.activa).map(t => ({ nombre: t.nombre, items: cs.filter(c => c.tarjeta_id === t.id) }));
      const huerfanos = cs.filter(c => !c.tarjeta_id || !state.tarjetas.some(t => t.id === c.tarjeta_id));
      if (huerfanos.length) bloques.push({ nombre: '(sin tarjeta)', items: huerfanos });
      for (const { nombre: t, items } of bloques) {
        if (state.filtro.size && !items.length) continue;
        body.append(el('tr', { class: 'sub' },
          el('td', { class: 'name' }, t),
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
    el('option', { value: x, selected: (m ? m.estado : 'proyectado') === x }, x)));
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
      const { error } = await sb.from('tarjetas').insert({ nombre: n, orden });
      if (error) { fail(error); return false; }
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
    field('Nombre', nombre), c.grupo === 'TARJETA' ? field('Tarjeta', tarjeta) : null,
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
        if (c.grupo === 'TARJETA') upd.tarjeta_id = tarjeta.value;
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

// ============ Arranque ============
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
iniciar().catch(fail);
