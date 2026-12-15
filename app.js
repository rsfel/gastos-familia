/* Gastos familia — app web sin dependencias.
 * Modo local: guarda en localStorage del dispositivo.
 * Modo compartido: usa una API de Google Apps Script sobre una planilla de Google Sheets.
 * Los cambios hechos sin conexión quedan en cola y se envían al volver la señal.
 */
(() => {
  'use strict';

  // ---------- Configuración ----------
  const CATS_DEFAULT = [
    '🛒 Supermercado', '🍽️ Comida fuera', '🏠 Casa y cuentas', '🚗 Transporte',
    '💊 Salud', '⚽ Deporte', '🎓 Educación', '🎉 Entretención', '👕 Ropa', '🛍️ Compras', '🍦 Gustitos',
    '📺 Suscripciones', '🛡️ Seguros', '🎁 Regalos', '✈️ Viajes', '💸 Intereses', '🏦 Bancos y comisiones',
    '🤷 No sé', '📦 Otros'
  ];
  // v3 (dic 2026): categorías nuevas y Hijos eliminada (sus gastos van a Educación, Salud, etc.)
  const CATS_V3 = ['🛍️ Compras', '🍦 Gustitos', '📺 Suscripciones', '🛡️ Seguros', '💸 Intereses', '🤷 No sé'];
  const CATS_QUITADAS_V3 = ['👶 Hijos'];
  // Categorías que agrega la importación de cartolas (se suman a las listas ya guardadas en cada teléfono)
  const CATS_NUEVAS = ['🏦 Bancos y comisiones'];
  const SIN_CAT = '❓ Por clasificar';
  // Solo los movimientos de tipo gasto suman (los importados pueden ser pagos de tarjeta, inversiones, transferencias…)
  const esGasto = g => !g.tipo || g.tipo === 'gasto';
  const PERSONAS_DEFAULT = ['Rafael', 'Danit'];
  const COBRAR = '🔁 Por cobrar';                 // parte que pagaste por otros y te devuelven: no es gasto
  const AMBITOS = ['Familiar', 'Personal'];
  const amb = a => (a === 'personal' ? 'personal' : 'familiar');
  const nombreAmb = a => (amb(a) === 'personal' ? 'Personal' : 'Familiar');
  // Un movimiento puede venir dividido en partes (columna "partes", JSON). Sin partes es una sola parte.
  function partesDe(g) {
    if (g.partes) {
      try {
        const p = JSON.parse(g.partes);
        if (Array.isArray(p) && p.length) return p.map(x => ({ monto: Number(x.monto) || 0, categoria: x.categoria || SIN_CAT, ambito: amb(x.ambito) }));
      } catch { /* partes mal escritas: se usa el movimiento entero */ }
    }
    return [{ monto: Number(g.monto) || 0, categoria: g.cobro ? COBRAR : (g.categoria || SIN_CAT), ambito: amb(g.ambito) }];
  }
  const montoCobrar = g => partesDe(g).filter(p => p.categoria === COBRAR).reduce((s, p) => s + p.monto, 0);

  const LS = {
    get(k, def) { try { const v = localStorage.getItem(k); return v === null ? def : JSON.parse(v); } catch { return def; } },
    set(k, v) { localStorage.setItem(k, JSON.stringify(v)); }
  };
  (() => { // una vez: sumar las categorías nuevas a la lista guardada
    const c = LS.get('cfg.cats', null);
    if (c && !LS.get('cfg.catsV2', false)) {
      const otros = c.indexOf('📦 Otros');
      const faltan = CATS_NUEVAS.filter(x => !c.includes(x));
      if (otros >= 0) c.splice(otros, 0, ...faltan); else c.push(...faltan);
      LS.set('cfg.cats', c);
    }
    LS.set('cfg.catsV2', true);
    // Efectivo no es categoría: un retiro se clasifica según en qué se usó la plata
    const c3 = LS.get('cfg.cats', null);
    if (c3 && c3.includes('💵 Efectivo')) LS.set('cfg.cats', c3.filter(x => x !== '💵 Efectivo'));
    // v3: sumar categorías nuevas antes de "Otros" y quitar Hijos (una sola vez por teléfono)
    const c4 = LS.get('cfg.cats', null);
    if (c4 && !LS.get('cfg.catsV3', false)) {
      const lista = c4.filter(x => !CATS_QUITADAS_V3.includes(x));
      const faltan = CATS_V3.filter(x => !lista.includes(x));
      const otros = lista.indexOf('📦 Otros');
      if (otros >= 0) lista.splice(otros, 0, ...faltan); else lista.push(...faltan);
      LS.set('cfg.cats', lista);
    }
    LS.set('cfg.catsV3', true);
    // v4: Deporte, justo después de Salud
    const c5 = LS.get('cfg.cats', null);
    if (c5 && !LS.get('cfg.catsV4', false) && !c5.includes('⚽ Deporte')) {
      const i = c5.indexOf('💊 Salud');
      const j = i >= 0 ? i + 1 : Math.max(0, c5.indexOf('📦 Otros'));
      c5.splice(j >= 0 ? j : c5.length, 0, '⚽ Deporte');
      LS.set('cfg.cats', c5);
    }
    LS.set('cfg.catsV4', true);
  })();
  const esGiro = g => /^GIRO\b|CAJERO|REDBANC|RETIRO EFECTIVO/.test(String(g.glosa || '').toUpperCase());

  const cfg = {
    get url() { return LS.get('cfg.url', ''); },
    get token() { return LS.get('cfg.token', ''); },
    get personas() { return LS.get('cfg.personas', PERSONAS_DEFAULT); },
    get cats() { return LS.get('cfg.cats', CATS_DEFAULT); },
    get yo() { return LS.get('cfg.yo', this.personas[0]); },
    get remoto() { return !!this.url; }
  };

  // ---------- Utilidades ----------
  const $ = (s, el = document) => el.querySelector(s);
  const $$ = (s, el = document) => [...el.querySelectorAll(s)];
  const clp = n => '$' + Math.round(n).toLocaleString('es-CL');
  const hoy = () => {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  };
  const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  const mesDe = fecha => fecha.slice(0, 7);
  const nombreMes = ym => {
    const [y, m] = ym.split('-').map(Number);
    const t = new Date(y, m - 1, 1).toLocaleDateString('es-CL', { month: 'long', year: 'numeric' });
    return t.charAt(0).toUpperCase() + t.slice(1);
  };
  const sumarMes = (ym, delta) => {
    const [y, m] = ym.split('-').map(Number);
    const d = new Date(y, m - 1 + delta, 1);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
  };
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  let toastT;
  function toast(msg) {
    const t = $('#toast');
    t.textContent = msg;
    t.classList.add('ver');
    clearTimeout(toastT);
    toastT = setTimeout(() => t.classList.remove('ver'), 2200);
  }

  // ---------- Datos ----------
  // cache: { 'YYYY-MM': [gastos] } (en modo local es la fuente de verdad)
  // cola: [{op:'add'|'update'|'delete', gasto?, id?}] cambios aún no enviados a la planilla
  const store = {
    cacheKey() { return cfg.remoto ? 'datos.cache' : 'datos.local'; },
    cache() { return LS.get(this.cacheKey(), {}); },
    guardarCache(c) { LS.set(this.cacheKey(), c); },
    cola() { return LS.get('datos.cola', []); },
    guardarCola(q) { LS.set('datos.cola', q); },

    // Gastos del mes, con los cambios pendientes aplicados encima.
    delMes(ym) {
      let lista = [...(this.cache()[ym] || [])];
      if (cfg.remoto) {
        for (const c of this.cola()) {
          if (c.op === 'add' && mesDe(c.gasto.fecha) === ym && !lista.some(g => g.id === c.gasto.id)) lista.push({ ...c.gasto, _pend: true });
          if (c.op === 'update') {
            lista = lista.filter(g => g.id !== c.gasto.id);
            if (mesDe(c.gasto.fecha) === ym) lista.push({ ...c.gasto, _pend: true });
          }
          if (c.op === 'delete') lista = lista.filter(g => g.id !== c.id);
        }
      }
      return lista.sort((a, b) => (b.fecha + b.creado).localeCompare(a.fecha + a.creado));
    },
    gastosDelMes(ym) {
      return this.delMes(ym).filter(esGasto).map(g => g.categoria ? g : { ...g, categoria: SIN_CAT });
    },
    // Partes que suman como gasto (sin lo por cobrar), con el filtro familiar/personal aplicado
    partesDelMes(ym, filtro = '') {
      return this.gastosDelMes(ym).flatMap(g => partesDe(g).map(p => ({ ...g, ...p })))
        .filter(p => p.categoria !== COBRAR && (!filtro || p.ambito === filtro));
    },
    // Todos los movimientos con algo por cobrar (de cualquier mes)
    porCobrar() {
      const meses = new Set([...Object.keys(this.cache()), ...this.cola().filter(c => c.gasto).map(c => mesDe(c.gasto.fecha))]);
      return [...meses].flatMap(ym => this.gastosDelMes(ym)).filter(g => g.cobro === 'pendiente' && montoCobrar(g) > 0)
        .sort((a, b) => a.fecha.localeCompare(b.fecha));
    },

    aplicarLocal(op) {
      const c = this.cache();
      const quitar = id => { for (const k of Object.keys(c)) c[k] = c[k].filter(g => g.id !== id); };
      if (op.op === 'delete') quitar(op.id);
      else {
        quitar(op.gasto.id);
        const k = mesDe(op.gasto.fecha);
        (c[k] = c[k] || []).push(op.gasto);
      }
      this.guardarCache(c);
    },

    async cambiar(op) {
      if (!cfg.remoto) { this.aplicarLocal(op); return; }
      const q = this.cola(); q.push(op); this.guardarCola(q);
      await sync();
    }
  };

  // ---------- API remota ----------
  async function apiGet(params) {
    const u = new URL(cfg.url);
    u.searchParams.set('token', cfg.token);
    for (const [k, v] of Object.entries(params)) u.searchParams.set(k, v);
    const r = await fetch(u, { cache: 'no-store' });
    const j = await r.json();
    if (!j.ok) throw new Error(j.error || 'Error de la API');
    return j;
  }
  async function apiPost(body) {
    // Sin header Content-Type a propósito: así el navegador no hace preflight CORS (Apps Script no lo soporta).
    const r = await fetch(cfg.url, { method: 'POST', body: JSON.stringify({ token: cfg.token, ...body }) });
    const j = await r.json();
    if (!j.ok) throw new Error(j.error || 'Error de la API');
    return j;
  }

  let sincronizando = false;
  async function sync() {
    if (!cfg.remoto) { pintarEstado(); return; }
    if (sincronizando) return;
    sincronizando = true;
    pintarEstado();
    try {
      // 1) enviar cola
      let q = store.cola();
      while (q.length) {
        await apiPost(q[0]);
        q = store.cola(); q.shift(); store.guardarCola(q);
      }
      // 2) traer todos los gastos (son pocos miles a lo más) y ordenarlos por mes
      const j = await apiGet({});
      const c = {};
      for (const g of j.gastos) (c[mesDe(g.fecha)] = c[mesDe(g.fecha)] || []).push(g);
      store.guardarCache(c);
      // 3) movimientos del banco por clasificar
      estado.pendientes = (await apiGet({ pendientes: 1 })).gastos;
      estado.ultimoError = '';
    } catch (e) {
      estado.ultimoError = navigator.onLine ? e.message : 'Sin conexión';
    } finally {
      sincronizando = false;
      pintarEstado();
      pintarTodo();
    }
  }

  // ---------- Estado de UI ----------
  const estado = {
    vista: 'agregar',
    mes: mesDe(hoy()),
    cat: null,
    pagador: null,
    ultimoError: '',
    pendientes: [],
    ambito: 'familiar',
    porCobrar: false,
    partes: null,          // null = sin dividir; si no, [{monto, categoria, ambito}]
    filtro: '',            // filtro del resumen: '' | 'familiar' | 'personal'
    clasifAmb: {},         // ámbito elegido en cada movimiento por clasificar
    clasifNota: {}         // nota escrita (para no perderla si la lista se vuelve a pintar)
  };

  function pintarEstado() {
    const el = $('#estado');
    el.className = 'estado';
    if (!cfg.remoto) { el.textContent = 'Solo este equipo'; el.classList.add('local'); return; }
    const n = store.cola().length;
    if (sincronizando) { el.textContent = 'Sincronizando…'; el.classList.add('pend'); }
    else if (n) { el.textContent = `${n} pendiente${n > 1 ? 's' : ''}`; el.classList.add('pend'); el.title = estado.ultimoError; }
    else if (estado.ultimoError) { el.textContent = estado.ultimoError; el.classList.add('pend'); }
    else { el.textContent = 'Sincronizado'; el.classList.add('ok'); }
  }

  // ---------- Vistas ----------
  const TITULOS = { agregar: 'Nuevo gasto', movs: 'Movimientos', resumen: 'Resumen', ajustes: 'Ajustes', clasificar: 'Por clasificar' };
  function irA(v) {
    estado.vista = v;
    $$('.vista').forEach(s => s.classList.toggle('activa', s.id === 'v-' + v));
    $$('.tabbar button').forEach(b => b.classList.toggle('activa', b.dataset.vista === (v === 'clasificar' ? 'movs' : v)));
    $('#titulo').textContent = $('#edit-id').value && v === 'agregar' ? 'Editar gasto' : TITULOS[v];
    pintarTodo();
    if (v === 'agregar') setTimeout(() => $('#monto').focus(), 50);
  }

  function chipsRadio(cont, opciones, seleccion, onSel) {
    cont.innerHTML = opciones.map(o =>
      `<button type="button" class="chip" role="radio" aria-checked="${o === seleccion}" data-v="${esc(o)}">${esc(o)}</button>`).join('');
    cont.onclick = e => {
      const b = e.target.closest('.chip'); if (!b) return;
      onSel(b.dataset.v);
      $$('.chip', cont).forEach(x => x.setAttribute('aria-checked', x === b));
    };
  }

  function pintarForm() {
    if (!estado.cat || !cfg.cats.includes(estado.cat)) estado.cat = null;
    if (!estado.pagador || !cfg.personas.includes(estado.pagador)) estado.pagador = cfg.yo;
    chipsRadio($('#chips-cat'), cfg.cats, estado.cat, v => estado.cat = v);
    chipsRadio($('#chips-pagador'), cfg.personas, estado.pagador, v => estado.pagador = v);
    chipsRadio($('#chips-ambito'), AMBITOS, nombreAmb(estado.ambito), v => estado.ambito = amb(v.toLowerCase()));
    $('#por-cobrar').checked = estado.porCobrar;
    if (!$('#fecha').value) $('#fecha').value = hoy();
    pintarPartes();
  }

  const montoForm = () => Number($('#monto').value.replace(/\D/g, '')) || 0;
  function pintarPartes() {
    const dividido = !!estado.partes;
    $('#partes-wrap').classList.toggle('oculto', !dividido);
    $('#bloque-simple').classList.toggle('oculto', dividido);
    $('#btn-dividir').textContent = dividido ? '✕ No dividir' : '✂️ Dividir en varias categorías o partes por cobrar';
    if (!dividido) return;
    const opcCat = c => cfg.cats.concat(COBRAR).map(x => `<option${x === c ? ' selected' : ''}>${esc(x)}</option>`).join('');
    $('#partes').innerHTML = estado.partes.map((p, i) => `
      <div class="parte" data-i="${i}">
        <input class="p-monto" inputmode="numeric" placeholder="$ monto" value="${p.monto ? Number(p.monto).toLocaleString('es-CL') : ''}" aria-label="Monto de la parte ${i + 1}">
        <select class="p-cat" aria-label="Categoría de la parte ${i + 1}"><option value="">Categoría…</option>${opcCat(p.categoria)}</select>
        <button type="button" class="p-del" aria-label="Quitar parte">✕</button>
        <select class="p-amb${p.categoria === COBRAR ? ' oculto' : ''}" aria-label="Familiar o personal">${AMBITOS.map(a => `<option value="${a.toLowerCase()}"${amb(p.ambito) === a.toLowerCase() ? ' selected' : ''}>${a}</option>`).join('')}</select>
      </div>`).join('');
    pintarResto();
  }
  function pintarResto() {
    if (!estado.partes) return;
    const resto = montoForm() - estado.partes.reduce((s, p) => s + (Number(p.monto) || 0), 0);
    const el = $('#partes-resto');
    el.textContent = resto === 0 ? '✓ Las partes suman el total' : resto > 0 ? `Falta asignar ${clp(resto)}` : `Te pasaste por ${clp(-resto)}`;
    el.classList.toggle('mal', resto !== 0);
  }

  function pintarMesLabels() { $$('.mes-label').forEach(e => e.textContent = nombreMes(estado.mes)); }

  function pintarMovs() {
    const fCat = $('#f-cat'), fPag = $('#f-pag');
    const selCat = fCat.value, selPag = fPag.value;
    fCat.innerHTML = '<option value="">Todas las categorías</option>' + cfg.cats.map(c => `<option>${esc(c)}</option>`).join('');
    fPag.innerHTML = '<option value="">Todos</option>' + cfg.personas.map(c => `<option>${esc(c)}</option>`).join('');
    fCat.value = selCat; fPag.value = estado.fPagInicial ? selPag : cfg.yo;   // por defecto, solo lo que pagó quien usa el teléfono
    estado.fPagInicial = true;
    const selPagF = fPag.value;

    const lista = store.gastosDelMes(estado.mes).filter(g => (!selCat || partesDe(g).some(p => p.categoria === selCat)) && (!selPagF || g.pagador === selPagF));
    const total = lista.reduce((s, g) => s + partesDe(g).filter(p => p.categoria !== COBRAR && (!selCat || p.categoria === selCat)).reduce((t, p) => t + p.monto, 0), 0);
    $('#movs-total').textContent = `${lista.length} gasto${lista.length === 1 ? '' : 's'} · ${clp(total)}`;
    const ul = $('#lista-movs');
    if (!lista.length) { ul.innerHTML = `<li class="vacio">No hay gastos en este mes.${botonUltimoMes()}</li>`; return; }
    let html = '', diaAnt = '';
    for (const g of lista) {
      if (g.fecha !== diaAnt) {
        diaAnt = g.fecha;
        const [y, m, d] = g.fecha.split('-').map(Number);
        html += `<li class="dia">${new Date(y, m - 1, d).toLocaleDateString('es-CL', { weekday: 'long', day: 'numeric', month: 'short' })}</li>`;
      }
      const ps = partesDe(g), dividido = ps.length > 1;
      const badges = (dividido ? '<span class="badge">Dividido</span>' : (ps[0].ambito === 'personal' ? '<span class="badge personal">Personal</span>' : ''))
        + (g.cobro === 'pendiente' ? '<span class="badge cobrar">Por cobrar</span>' : g.cobro === 'cobrado' ? '<span class="badge cobrado">Cobrado</span>' : '');
      html += `<li class="mov${g._pend ? ' pendiente' : ''}">
        <span class="cat">${esc(dividido ? `${(ps.find(p => p.categoria !== COBRAR) || ps[0]).categoria} + ${ps.length - 1} más` : g.categoria)}${badges}</span><span class="monto">${clp(g.monto)}</span>
        ${dividido ? `<span class="partes-det">${ps.map(p => `${esc(p.categoria)} ${clp(p.monto)}${p.categoria !== COBRAR && p.ambito === 'personal' ? ' (personal)' : ''}`).join(' · ')}</span>` : ''}
        <span class="meta"><span>${esc(g.pagador)}${g.nota ? ' · ' + esc(g.nota) : ''}${g.glosa ? ' · ' + esc(g.glosa) : ''}${g._pend ? ' · pendiente' : ''}</span>
          <span class="acciones"><button data-edit="${esc(g.id)}">Editar</button><button class="borrar" data-del="${esc(g.id)}">Borrar</button></span></span>
      </li>`;
    }
    ul.innerHTML = html;
  }

  // Último mes (antes del visible) que tiene gastos: para no mostrar una pantalla vacía sin salida
  function ultimoMesConGastos() {
    return Object.keys(store.cache()).filter(ym => ym < estado.mes && store.gastosDelMes(ym).length).sort().pop();
  }
  function botonUltimoMes() {
    const ym = ultimoMesConGastos();
    return ym ? `<br><button type="button" class="btn-secundario ir-mes" data-mes="${ym}">Ver ${esc(nombreMes(ym))}</button>` : '';
  }
  document.addEventListener('click', e => {
    const b = e.target.closest('.ir-mes'); if (!b) return;
    estado.mes = b.dataset.mes;
    pintarTodo();
  });

  function barras(cont, pares, total, conBoton) {
    if (!pares.length) { cont.innerHTML = `<p class="vacio">Sin datos este mes.${conBoton ? botonUltimoMes() : ''}</p>`; return; }
    const max = Math.max(...pares.map(p => p[1]));
    cont.innerHTML = pares.map(([k, v]) => `
      <div class="barra-fila">
        <div class="barra-top"><span>${esc(k)}</span><span class="v">${clp(v)}<span class="p">${total ? Math.round(v / total * 100) : 0}%</span></span></div>
        <div class="barra"><i style="width:${max ? (v / max * 100).toFixed(1) : 0}%"></i></div>
      </div>`).join('');
  }

  function agrupar(lista, campo) {
    const m = new Map();
    for (const g of lista) m.set(g[campo], (m.get(g[campo]) || 0) + Number(g.monto));
    return [...m.entries()].sort((a, b) => b[1] - a[1]);
  }

  function pintarResumen() {
    chipsRadio($('#r-filtro'), ['Todo', ...AMBITOS], estado.filtro ? nombreAmb(estado.filtro) : 'Todo', v => { estado.filtro = v === 'Todo' ? '' : amb(v.toLowerCase()); pintarResumen(); });
    const lista = store.partesDelMes(estado.mes, estado.filtro);
    const total = lista.reduce((s, g) => s + Number(g.monto), 0);
    $('#r-total').textContent = clp(total);
    const ant = store.partesDelMes(sumarMes(estado.mes, -1), estado.filtro);
    const totAnt = ant.reduce((s, g) => s + Number(g.monto), 0);
    $('#r-comparacion').textContent = totAnt
      ? `Mes anterior: ${clp(totAnt)} (${total >= totAnt ? '+' : ''}${Math.round((total - totAnt) / totAnt * 100)}%)`
      : `${lista.length} gasto${lista.length === 1 ? '' : 's'}`;
    const personas = agrupar(lista, 'pagador');
    for (const p of cfg.personas) if (!personas.some(x => x[0] === p)) personas.push([p, 0]);
    barras($('#r-personas'), total ? personas : [], total);
    barras($('#r-categorias'), agrupar(lista, 'categoria'), total, true);
    // familiar vs personal de cada uno
    barras($('#r-ambitos'), agrupar(lista.map(p => ({ ...p, grupo: p.ambito === 'personal' ? 'Personal · ' + p.pagador : 'Familiar' })), 'grupo'), total);
    // por cobrar (de cualquier mes)
    const pc = store.porCobrar();
    const totPc = pc.reduce((s, g) => s + montoCobrar(g), 0);
    const fechaCorta = f => { const [y, m, d] = f.split('-').map(Number); return new Date(y, m - 1, d).toLocaleDateString('es-CL', { day: 'numeric', month: 'short' }); };
    $('#r-cobrar').innerHTML = !pc.length ? '<p class="vacio">No tienes nada pendiente de cobro.</p>'
      : `<p class="cobrar-total">Pendiente: ${clp(totPc)}</p>` + pc.map(g => `
        <div class="cobrar-fila">
          <span>${esc(g.nota || g.glosa || g.categoria)}</span>
          <button type="button" data-cobrado="${esc(g.id)}">Cobrado ✓</button>
          <span class="meta">${fechaCorta(g.fecha)} · ${clp(montoCobrar(g))} de ${clp(g.monto)} · pagó ${esc(g.pagador)}</span>
        </div>`).join('');
  }

  function pintarAjustes() {
    $('#cfg-url').value = cfg.url;
    $('#cfg-token').value = cfg.token;
    $('#cfg-personas').value = cfg.personas.join(', ');
    $('#cfg-cats').value = cfg.cats.join('\n');
    $('#cfg-yo').innerHTML = cfg.personas.map(p => `<option${p === cfg.yo ? ' selected' : ''}>${esc(p)}</option>`).join('');
  }

  // Cada uno clasifica solo lo que pagó (sin importar de quién es la tarjeta). El resumen sigue mostrando todo.
  const esMio = g => !g.pagador || g.pagador === cfg.yo || !cfg.personas.includes(g.pagador);
  const misPendientes = () => estado.pendientes.filter(esMio);

  function pintarAvisoPend() {
    const n = misPendientes().length;
    $$('.aviso-pend').forEach(b => {
      b.classList.toggle('oculto', !n || !cfg.remoto);
      b.textContent = `🏦 ${n} movimiento${n === 1 ? '' : 's'} del banco por clasificar ›`;
    });
  }

  function pintarClasificar() {
    const ul = $('#lista-clasificar');
    const lista = misPendientes().sort((a, b) => b.fecha.localeCompare(a.fecha));
    const otros = estado.pendientes.length - lista.length;
    $('#clasif-quien').textContent = `Estás viendo lo que pagó ${cfg.yo}.` + (otros ? ` Hay ${otros} más de ${cfg.personas.filter(x => x !== cfg.yo).join(' y ')}, que se ven en su teléfono.` : '');
    if (!lista.length) { ul.innerHTML = '<li class="vacio">¡Todo clasificado! 🎉</li>'; return; }
    const fechaCorta = f => { const [y, m, d] = f.split('-').map(Number); return new Date(y, m - 1, d).toLocaleDateString('es-CL', { day: 'numeric', month: 'short' }); };
    ul.innerHTML = lista.map(g => {
      const p = g.parecido;
      return `<li class="clasif" data-id="${esc(g.id)}">
        <div class="cab"><span>${esc(g.glosa || g.nota)}</span><span class="monto">${clp(g.monto)}</span></div>
        <div class="meta">${fechaCorta(g.fecha)} · ${esc(g.origen)}</div>
        <input class="nota-clasif" data-nota type="text" maxlength="200" placeholder="Nota (opcional): ej. cumpleaños de la abuela" value="${esc(estado.clasifNota[g.id] ?? g.nota ?? '')}">
        ${esGiro(g) ? '<div class="parecido">💵 Retiro en efectivo: ¿en qué se usó? Elige esa categoría, o divídelo si fue para varias cosas.</div>' : ''}
        ${p ? `<div class="parecido">¿Es el mismo gasto que anotaste el ${fechaCorta(p.fecha)}? ${esc(p.categoria)}${p.nota ? ' · ' + esc(p.nota) : ''} · ${esc(p.pagador)}
          <div class="otras"><button data-accion="duplicado">Sí, es el mismo</button></div></div>` : ''}
        <div class="amb">${AMBITOS.map(a => `<button type="button" class="chip" role="radio" data-amb="${a.toLowerCase()}" aria-checked="${amb(estado.clasifAmb[g.id]) === a.toLowerCase()}">${a}</button>`).join('')}</div>
        ${g.comercio && !esGiro(g) ? `<label class="auto"><input type="checkbox" data-auto> Clasificar automáticamente así en adelante <span class="com">(${esc(g.comercio)})</span></label>` : ''}
        <div class="chips">${cfg.cats.map(c => `<button type="button" class="chip" data-cat="${esc(c)}">${esc(c)}</button>`).join('')}</div>
        <div class="otras">
          <button data-accion="cobrar">🔁 Por cobrar</button>
          <button data-accion="dividir">✂️ Dividir…</button>
          <button data-accion="transferencia">No es gasto (transferencia)</button>
          <button data-accion="ingreso">Es un ingreso</button>
          ${cfg.personas.filter(x => x !== cfg.yo).map(x => `<button data-accion="pasar" data-a="${esc(x)}">Lo pagó ${esc(x)}</button>`).join('')}
        </div>
      </li>`;
    }).join('');
  }

  function pintarTodo() {
    pintarMesLabels();
    pintarAvisoPend();
    if (estado.vista === 'clasificar') pintarClasificar();
    if (estado.vista === 'agregar') pintarForm();
    if (estado.vista === 'movs') pintarMovs();
    if (estado.vista === 'resumen') pintarResumen();
  }

  // ---------- Eventos ----------
  $('.tabbar').addEventListener('click', e => {
    const b = e.target.closest('button'); if (b) irA(b.dataset.vista);
  });
  $$('.mes-btn').forEach(b => b.addEventListener('click', () => {
    estado.mes = sumarMes(estado.mes, Number(b.dataset.delta));
    pintarTodo();
    sync();
  }));
  $('#f-cat').addEventListener('change', pintarMovs);
  $('#f-pag').addEventListener('change', pintarMovs);

  // Monto con separador de miles mientras se escribe
  $('#monto').addEventListener('input', e => {
    const n = e.target.value.replace(/\D/g, '').replace(/^0+/, '');
    e.target.value = n ? Number(n).toLocaleString('es-CL') : '';
  });

  function limpiarForm() {
    $('#monto').value = ''; $('#nota').value = ''; $('#fecha').value = hoy(); $('#edit-id').value = '';
    estado.cat = null; estado.pagador = cfg.yo; estado.ambito = 'familiar'; estado.porCobrar = false; estado.partes = null;
    $('#btn-guardar').textContent = 'Guardar gasto';
    $('#btn-cancelar-edit').classList.add('oculto');
    $('#titulo').textContent = TITULOS.agregar;
    pintarForm();
  }

  $('#form-gasto').addEventListener('submit', async e => {
    e.preventDefault();
    const monto = montoForm();
    if (!monto) { toast('Ingresa un monto'); $('#monto').focus(); return; }
    let partes = '', categoria = estado.cat, cobro = '';
    if (estado.partes) {
      const ps = estado.partes.filter(p => Number(p.monto) > 0 || p.categoria);
      if (ps.length < 2) { toast('Una división necesita al menos dos partes'); return; }
      if (ps.some(p => !(Number(p.monto) > 0) || !p.categoria)) { toast('Cada parte necesita monto y categoría'); return; }
      const suma = ps.reduce((s, p) => s + Number(p.monto), 0);
      if (suma !== monto) { toast(suma < monto ? `Falta asignar ${clp(monto - suma)}` : `Las partes suman ${clp(suma - monto)} de más`); return; }
      partes = JSON.stringify(ps.map(p => ({ monto: Number(p.monto), categoria: p.categoria, ambito: p.categoria === COBRAR ? '' : amb(p.ambito) })));
      categoria = (ps.find(p => p.categoria !== COBRAR) || ps[0]).categoria;
      if (ps.some(p => p.categoria === COBRAR)) cobro = 'pendiente';
    } else {
      if (!categoria) { toast('Elige una categoría'); return; }
      if (estado.porCobrar) cobro = 'pendiente';
    }
    const editId = $('#edit-id').value;
    const previo = editId ? Object.values(store.cache()).flat().concat(store.cola().map(c => c.gasto).filter(Boolean), estado.pendientes).find(g => g.id === editId) : null;
    if (cobro && previo?.cobro === 'cobrado') cobro = 'cobrado';
    const gasto = {
      ...(previo || {}),
      id: editId || uid(),
      fecha: $('#fecha').value || hoy(),
      monto,
      categoria,
      pagador: estado.pagador,
      nota: $('#nota').value.trim(),
      ambito: estado.partes ? '' : amb(estado.ambito),
      partes,
      cobro,
      creado: previo?.creado || new Date().toISOString(),
      registradoPor: previo?.registradoPor || cfg.yo
    };
    delete gasto._pend; delete gasto.parecido;
    if (!gasto.tipo || gasto.tipo === 'posible_duplicado') gasto.tipo = previo ? 'gasto' : gasto.tipo;
    if (previo && !esGasto(previo)) gasto.tipo = 'gasto';
    if (gasto.tipo === 'gasto' && previo?.tipo === 'posible_duplicado') gasto.vinculo = '';
    estado.pendientes = estado.pendientes.filter(x => x.id !== gasto.id);
    const btn = $('#btn-guardar'); btn.disabled = true;
    const op = editId ? 'update' : 'add';
    limpiarForm();
    estado.mes = mesDe(gasto.fecha);
    toast(`${editId ? 'Actualizado' : 'Guardado'}: ${clp(monto)} en ${gasto.categoria}`);
    try { await store.cambiar({ op, gasto }); } finally { btn.disabled = false; }
  });

  $('#btn-cancelar-edit').addEventListener('click', () => { limpiarForm(); irA('movs'); });

  $$('[data-ir]').forEach(b => b.addEventListener('click', () => irA(b.dataset.ir)));

  $('#lista-clasificar').addEventListener('input', e => {
    const li = e.target.closest('.clasif');
    if (li && e.target.matches('[data-nota]')) estado.clasifNota[li.dataset.id] = e.target.value;
  });

  $('#lista-clasificar').addEventListener('click', async e => {
    const li = e.target.closest('.clasif'); if (!li) return;
    const ambB = e.target.closest('[data-amb]');
    if (ambB) {
      estado.clasifAmb[li.dataset.id] = ambB.dataset.amb;
      $$('[data-amb]', li).forEach(x => x.setAttribute('aria-checked', x === ambB));
      return;
    }
    const chip = e.target.closest('[data-cat]'), acc = e.target.closest('[data-accion]');
    if (!chip && !acc) return;
    const id = li.dataset.id;
    const g = estado.pendientes.find(x => x.id === id);
    const nota = ((li.querySelector('[data-nota]') || {}).value || '').trim();
    if (acc && acc.dataset.accion === 'dividir') { if (g) editar({ ...g, nota, ambito: estado.clasifAmb[id] || g.ambito }); return; }
    if (acc && acc.dataset.accion === 'pasar') {
      if (!g) return;
      const gasto = { ...g, nota, pagador: acc.dataset.a };
      delete gasto.parecido; delete gasto._pend;
      g.pagador = acc.dataset.a;
      toast(`Pasado a ${acc.dataset.a}: lo clasifica desde su teléfono`);
      pintarTodo();
      await store.cambiar({ op: 'update', gasto });
      return;
    }
    if (acc && acc.dataset.accion === 'cobrar') {
      if (!g) return;
      const gasto = { ...g, nota, tipo: 'gasto', categoria: COBRAR, cobro: 'pendiente', partes: '', vinculo: '' };
      delete gasto.parecido; delete gasto._pend;
      estado.pendientes = estado.pendientes.filter(x => x.id !== id);
      toast(`${clp(g.monto)} queda por cobrar`);
      pintarTodo();
      await store.cambiar({ op: 'update', gasto });
      return;
    }
    const auto = !!(li.querySelector('[data-auto]') || {}).checked;   // la persona decide si se aplica solo a ese comercio en adelante
    const body = chip ? { op: 'clasificar', id, categoria: chip.dataset.cat, ambito: amb(estado.clasifAmb[id]), aprender: auto, nota }
      : { op: 'tipo', id, tipo: acc.dataset.accion, aprender: auto && acc.dataset.accion !== 'duplicado', nota };
    li.classList.add('ocupado');
    try {
      const r = await apiPost(body);
      estado.pendientes = estado.pendientes.filter(g => g.id !== id);
      const extra = r.otros ? ` y ${r.otros} más del mismo comercio` : '';
      const regla = auto && g && g.comercio ? ` · ${g.comercio} se clasificará así en adelante` : '';
      toast(chip ? `Guardado en ${chip.dataset.cat}${extra}${regla}` : acc.dataset.accion === 'duplicado' ? 'Listo, no se cuenta dos veces' : `Marcado${extra}${regla}`);
      if (r.otros) await sync(); else pintarTodo();
    } catch (err) {
      li.classList.remove('ocupado');
      toast(navigator.onLine ? 'No se pudo guardar: ' + err.message : 'Necesitas conexión para clasificar');
    }
  });

  $('#lista-movs').addEventListener('click', async e => {
    const del = e.target.closest('[data-del]');
    const edit = e.target.closest('[data-edit]');
    if (del) {
      const g = store.delMes(estado.mes).find(x => x.id === del.dataset.del);
      if (!g || !confirm(`¿Borrar ${clp(g.monto)} en ${g.categoria}?`)) return;
      await store.cambiar({ op: 'delete', id: g.id });
      toast('Gasto borrado');
      pintarTodo();
    }
    if (edit) {
      const g = store.delMes(estado.mes).find(x => x.id === edit.dataset.edit);
      if (g) editar(g);
    }
  });

  function editar(g) {
    $('#edit-id').value = g.id;
    $('#monto').value = Number(g.monto).toLocaleString('es-CL');
    $('#fecha').value = g.fecha;
    $('#nota').value = g.nota || '';
    estado.cat = g.categoria === COBRAR ? null : (g.categoria || null);
    estado.pagador = g.pagador || cfg.yo;
    estado.ambito = amb(g.ambito);
    estado.porCobrar = !!g.cobro && !g.partes;
    const ps = g.partes ? partesDe(g) : null;
    estado.partes = ps && ps.length > 1 ? ps : null;
    $('#btn-guardar').textContent = 'Guardar cambios';
    $('#btn-cancelar-edit').classList.remove('oculto');
    irA('agregar');
    $('#titulo').textContent = g.origen && g.origen !== 'manual' ? 'Clasificar movimiento' : 'Editar gasto';
  }

  // Dividir: partes del gasto
  $('#btn-dividir').addEventListener('click', () => {
    if (estado.partes) { estado.partes = null; pintarPartes(); return; }
    const m = montoForm();
    estado.partes = [
      { monto: m, categoria: estado.porCobrar ? COBRAR : (estado.cat || ''), ambito: estado.ambito },
      { monto: 0, categoria: '', ambito: estado.ambito }
    ];
    pintarPartes();
  });
  $('#btn-add-parte').addEventListener('click', () => {
    const resto = montoForm() - estado.partes.reduce((s, p) => s + (Number(p.monto) || 0), 0);
    estado.partes.push({ monto: Math.max(resto, 0), categoria: '', ambito: 'familiar' });
    pintarPartes();
  });
  $('#partes').addEventListener('input', e => {
    const fila = e.target.closest('.parte'); if (!fila) return;
    const p = estado.partes[Number(fila.dataset.i)];
    if (e.target.classList.contains('p-monto')) {
      const n = e.target.value.replace(/\D/g, '').replace(/^0+/, '');
      e.target.value = n ? Number(n).toLocaleString('es-CL') : '';
      p.monto = Number(n) || 0;
      pintarResto();
    }
  });
  $('#partes').addEventListener('change', e => {
    const fila = e.target.closest('.parte'); if (!fila) return;
    const p = estado.partes[Number(fila.dataset.i)];
    if (e.target.classList.contains('p-cat')) { p.categoria = e.target.value; pintarPartes(); }
    if (e.target.classList.contains('p-amb')) p.ambito = e.target.value;
  });
  $('#partes').addEventListener('click', e => {
    const b = e.target.closest('.p-del'); if (!b) return;
    estado.partes.splice(Number(b.closest('.parte').dataset.i), 1);
    if (!estado.partes.length) estado.partes = null;
    pintarPartes();
  });
  $('#por-cobrar').addEventListener('change', e => { estado.porCobrar = e.target.checked; });
  $('#monto').addEventListener('input', pintarResto);

  // Marcar como cobrado
  $('#r-cobrar').addEventListener('click', async e => {
    const b = e.target.closest('[data-cobrado]'); if (!b) return;
    const g = store.porCobrar().find(x => x.id === b.dataset.cobrado); if (!g) return;
    const gasto = { ...g, cobro: 'cobrado' }; delete gasto._pend;
    toast(`Cobrado: ${clp(montoCobrar(g))}`);
    await store.cambiar({ op: 'update', gasto });
    pintarTodo();
  });

  $('#btn-guardar-cfg').addEventListener('click', async () => {
    const url = $('#cfg-url').value.trim(), token = $('#cfg-token').value.trim();
    const msg = $('#cfg-msg');
    if (url && !/^https:\/\/script\.google(usercontent)?\.com\//.test(url)) { msg.textContent = 'La URL debe ser de script.google.com'; return; }
    if (!url) { LS.set('cfg.url', ''); LS.set('cfg.token', ''); msg.textContent = 'Modo local: los gastos se guardan solo en este equipo.'; pintarEstado(); return; }
    const urlAnterior = cfg.url, tokenAnterior = cfg.token;
    LS.set('cfg.url', url); LS.set('cfg.token', token);
    msg.textContent = 'Probando…';
    try {
      await apiGet({ mes: estado.mes });
      // Primera conexión: subir lo que había en modo local
      const locales = Object.values(LS.get('datos.local', {})).flat();
      if (!urlAnterior && locales.length && confirm(`Hay ${locales.length} gastos guardados solo en este equipo. ¿Subirlos a la planilla compartida?`)) {
        const q = store.cola(); for (const g of locales) q.push({ op: 'add', gasto: g }); store.guardarCola(q);
        LS.set('datos.local', {});
      }
      msg.textContent = '¡Conectado a la planilla! ✅';
      await sync();
    } catch (e) {
      LS.set('cfg.url', urlAnterior); LS.set('cfg.token', tokenAnterior);
      msg.textContent = 'No se pudo conectar: ' + e.message;
    }
    pintarEstado();
  });

  $('#btn-guardar-listas').addEventListener('click', () => {
    const personas = $('#cfg-personas').value.split(',').map(s => s.trim()).filter(Boolean);
    const cats = $('#cfg-cats').value.split('\n').map(s => s.trim()).filter(Boolean);
    if (!personas.length || !cats.length) { toast('Necesitas al menos una persona y una categoría'); return; }
    LS.set('cfg.personas', personas);
    LS.set('cfg.cats', cats);
    LS.set('cfg.yo', personas.includes($('#cfg-yo').value) ? $('#cfg-yo').value : personas[0]);
    pintarAjustes();
    toast('Guardado');
  });
  $('#cfg-yo').addEventListener('change', e => { LS.set('cfg.yo', e.target.value); estado.pagador = e.target.value; toast(`Este equipo es de ${e.target.value}`); });

  $('#btn-csv').addEventListener('click', () => {
    const lista = store.gastosDelMes(estado.mes).flatMap(g => partesDe(g).map(p => ({ ...g, ...p })));
    const filas = [['fecha', 'monto', 'categoria', 'familiar/personal', 'pagador', 'nota', 'glosa banco', 'cobro']]
      .concat(lista.map(g => [g.fecha, g.monto, g.categoria, g.categoria === COBRAR ? '' : g.ambito, g.pagador, g.nota || '', g.glosa || '', g.categoria === COBRAR ? g.cobro : '']));
    const csv = filas.map(f => f.map(v => `"${String(v).replace(/"/g, '""')}"`).join(';')).join('\n');
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob(['﻿' + csv], { type: 'text/csv;charset=utf-8' }));
    a.download = `gastos-${estado.mes}.csv`;
    a.click();
  });

  window.addEventListener('online', sync);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') sync(); });

  // ---------- Inicio ----------
  if ('serviceWorker' in navigator && location.protocol !== 'file:') navigator.serviceWorker.register('sw.js').catch(() => {});
  pintarAjustes();
  irA('agregar');
  pintarEstado();
  sync();
})();
