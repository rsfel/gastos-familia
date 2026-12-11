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
    '💊 Salud', '👶 Hijos', '🎓 Educación', '🎉 Entretención', '👕 Ropa',
    '🎁 Regalos', '✈️ Viajes', '🏦 Bancos y comisiones', '💵 Efectivo', '📦 Otros'
  ];
  // Categorías que agrega la importación de cartolas (se suman a las listas ya guardadas en cada teléfono)
  const CATS_NUEVAS = ['🏦 Bancos y comisiones', '💵 Efectivo'];
  const SIN_CAT = '❓ Por clasificar';
  // Solo los movimientos de tipo gasto suman (los importados pueden ser pagos de tarjeta, inversiones, transferencias…)
  const esGasto = g => !g.tipo || g.tipo === 'gasto';
  const PERSONAS_DEFAULT = ['Rafael', 'Danit'];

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
  })();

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
    pendientes: []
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
    if (!$('#fecha').value) $('#fecha').value = hoy();
  }

  function pintarMesLabels() { $$('.mes-label').forEach(e => e.textContent = nombreMes(estado.mes)); }

  function pintarMovs() {
    const fCat = $('#f-cat'), fPag = $('#f-pag');
    const selCat = fCat.value, selPag = fPag.value;
    fCat.innerHTML = '<option value="">Todas las categorías</option>' + cfg.cats.map(c => `<option>${esc(c)}</option>`).join('');
    fPag.innerHTML = '<option value="">Todos</option>' + cfg.personas.map(c => `<option>${esc(c)}</option>`).join('');
    fCat.value = selCat; fPag.value = selPag;

    const lista = store.gastosDelMes(estado.mes).filter(g => (!selCat || g.categoria === selCat) && (!selPag || g.pagador === selPag));
    const total = lista.reduce((s, g) => s + Number(g.monto), 0);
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
      html += `<li class="mov${g._pend ? ' pendiente' : ''}">
        <span class="cat">${esc(g.categoria)}</span><span class="monto">${clp(g.monto)}</span>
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
    const lista = store.gastosDelMes(estado.mes);
    const total = lista.reduce((s, g) => s + Number(g.monto), 0);
    $('#r-total').textContent = clp(total);
    const ant = store.gastosDelMes(sumarMes(estado.mes, -1));
    const totAnt = ant.reduce((s, g) => s + Number(g.monto), 0);
    $('#r-comparacion').textContent = totAnt
      ? `Mes anterior: ${clp(totAnt)} (${total >= totAnt ? '+' : ''}${Math.round((total - totAnt) / totAnt * 100)}%)`
      : `${lista.length} gasto${lista.length === 1 ? '' : 's'}`;
    const personas = agrupar(lista, 'pagador');
    for (const p of cfg.personas) if (!personas.some(x => x[0] === p)) personas.push([p, 0]);
    barras($('#r-personas'), total ? personas : [], total);
    barras($('#r-categorias'), agrupar(lista, 'categoria'), total, true);
  }

  function pintarAjustes() {
    $('#cfg-url').value = cfg.url;
    $('#cfg-token').value = cfg.token;
    $('#cfg-personas').value = cfg.personas.join(', ');
    $('#cfg-cats').value = cfg.cats.join('\n');
    $('#cfg-yo').innerHTML = cfg.personas.map(p => `<option${p === cfg.yo ? ' selected' : ''}>${esc(p)}</option>`).join('');
  }

  function pintarAvisoPend() {
    const n = estado.pendientes.length;
    $$('.aviso-pend').forEach(b => {
      b.classList.toggle('oculto', !n || !cfg.remoto);
      b.textContent = `🏦 ${n} movimiento${n === 1 ? '' : 's'} del banco por clasificar ›`;
    });
  }

  function pintarClasificar() {
    const ul = $('#lista-clasificar');
    const lista = [...estado.pendientes].sort((a, b) => b.fecha.localeCompare(a.fecha));
    if (!lista.length) { ul.innerHTML = '<li class="vacio">¡Todo clasificado! 🎉</li>'; return; }
    const fechaCorta = f => { const [y, m, d] = f.split('-').map(Number); return new Date(y, m - 1, d).toLocaleDateString('es-CL', { day: 'numeric', month: 'short' }); };
    ul.innerHTML = lista.map(g => {
      const p = g.parecido;
      return `<li class="clasif" data-id="${esc(g.id)}">
        <div class="cab"><span>${esc(g.glosa || g.nota)}</span><span class="monto">${clp(g.monto)}</span></div>
        <div class="meta">${fechaCorta(g.fecha)} · ${esc(g.origen)}${g.nota ? ' · ' + esc(g.nota) : ''}</div>
        ${p ? `<div class="parecido">¿Es el mismo gasto que anotaste el ${fechaCorta(p.fecha)}? ${esc(p.categoria)}${p.nota ? ' · ' + esc(p.nota) : ''} · ${esc(p.pagador)}
          <div class="otras"><button data-accion="duplicado">Sí, es el mismo</button></div></div>` : ''}
        <div class="chips">${cfg.cats.map(c => `<button type="button" class="chip" data-cat="${esc(c)}">${esc(c)}</button>`).join('')}</div>
        <div class="otras">
          <button data-accion="transferencia">No es gasto (transferencia)</button>
          <button data-accion="ingreso">Es un ingreso</button>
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
    estado.cat = null; estado.pagador = cfg.yo;
    $('#btn-guardar').textContent = 'Guardar gasto';
    $('#btn-cancelar-edit').classList.add('oculto');
    $('#titulo').textContent = TITULOS.agregar;
    pintarForm();
  }

  $('#form-gasto').addEventListener('submit', async e => {
    e.preventDefault();
    const monto = Number($('#monto').value.replace(/\D/g, ''));
    if (!monto) { toast('Ingresa un monto'); $('#monto').focus(); return; }
    if (!estado.cat) { toast('Elige una categoría'); return; }
    const editId = $('#edit-id').value;
    const previo = editId ? Object.values(store.cache()).flat().concat(store.cola().map(c => c.gasto).filter(Boolean)).find(g => g.id === editId) : null;
    const gasto = {
      ...(previo || {}),
      id: editId || uid(),
      fecha: $('#fecha').value || hoy(),
      monto,
      categoria: estado.cat,
      pagador: estado.pagador,
      nota: $('#nota').value.trim(),
      creado: previo?.creado || new Date().toISOString(),
      registradoPor: previo?.registradoPor || cfg.yo
    };
    delete gasto._pend;
    if (gasto.tipo === 'posible_duplicado') gasto.tipo = 'gasto';
    const btn = $('#btn-guardar'); btn.disabled = true;
    const op = editId ? 'update' : 'add';
    limpiarForm();
    estado.mes = mesDe(gasto.fecha);
    toast(`${editId ? 'Actualizado' : 'Guardado'}: ${clp(monto)} en ${gasto.categoria}`);
    try { await store.cambiar({ op, gasto }); } finally { btn.disabled = false; }
  });

  $('#btn-cancelar-edit').addEventListener('click', () => { limpiarForm(); irA('movs'); });

  $$('[data-ir]').forEach(b => b.addEventListener('click', () => irA(b.dataset.ir)));

  $('#lista-clasificar').addEventListener('click', async e => {
    const li = e.target.closest('.clasif'); if (!li) return;
    const chip = e.target.closest('[data-cat]'), acc = e.target.closest('[data-accion]');
    if (!chip && !acc) return;
    const id = li.dataset.id;
    const body = chip ? { op: 'clasificar', id, categoria: chip.dataset.cat }
      : { op: 'tipo', id, tipo: acc.dataset.accion, aprender: acc.dataset.accion !== 'duplicado' };
    li.classList.add('ocupado');
    try {
      const r = await apiPost(body);
      estado.pendientes = estado.pendientes.filter(g => g.id !== id);
      const extra = r.otros ? ` y ${r.otros} más del mismo comercio` : '';
      toast(chip ? `Guardado en ${chip.dataset.cat}${extra}` : acc.dataset.accion === 'duplicado' ? 'Listo, no se cuenta dos veces' : `Marcado${extra}`);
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
      if (!g) return;
      $('#edit-id').value = g.id;
      $('#monto').value = Number(g.monto).toLocaleString('es-CL');
      $('#fecha').value = g.fecha;
      $('#nota').value = g.nota || '';
      estado.cat = g.categoria; estado.pagador = g.pagador;
      $('#btn-guardar').textContent = 'Guardar cambios';
      $('#btn-cancelar-edit').classList.remove('oculto');
      irA('agregar');
    }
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
    const lista = store.gastosDelMes(estado.mes);
    const filas = [['fecha', 'monto', 'categoria', 'pagador', 'nota', 'glosa banco']].concat(lista.map(g => [g.fecha, g.monto, g.categoria, g.pagador, g.nota || '', g.glosa || '']));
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
