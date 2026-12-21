// MDE · Taller — núcleo de la app: sesión, estructura, navegación y utilidades.
window.App = (() => {
  const cfg = window.MDE_CONFIG;
  const st = {
    usuarioId: null, nombre: '', roles: [], prefijo: 'OT-', prefijoOC: 'OC-',
    noLeidos: 0, limpiar: [], vistas: {}, rutaActual: ''
  };

  // ---------------- Utilidades ----------------
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g,
    c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const num = (n, dec) => n == null || n === '' ? '' :
    Number(n).toLocaleString('es-AR', { maximumFractionDigits: dec == null ? 2 : dec });
  const parseNum = s => {
    s = String(s == null ? '' : s).trim();
    if (!s) return NaN;
    if (s.includes(',')) s = s.replace(/\./g, '').replace(',', '.');
    return Number(s);
  };
  const nroOT = n => n == null ? '' : st.prefijo + String(n).padStart(6, '0');
  // Nombre del mecánico con su número adelante: "N° 3 · JUAN PÉREZ" (sin número, solo el nombre).
  const conNumero = u => !u ? '' : (u.numero ? `N° ${u.numero} · ` : '') + (u.nombre || '');
  const fecha = d => {
    if (!d) return '';
    const x = d.length === 10 ? new Date(d + 'T00:00:00') : new Date(d);
    return x.toLocaleDateString('es-AR', { day: '2-digit', month: '2-digit', year: 'numeric' });
  };
  const fechaHora = d => d ? new Date(d).toLocaleString('es-AR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : '';
  const hoyISO = () => { const d = new Date(); d.setMinutes(d.getMinutes() - d.getTimezoneOffset()); return d.toISOString().slice(0, 10); };
  const horaActual = () => new Date().toTimeString().slice(0, 5);
  // Campo de fecha: con un clic en cualquier parte se despliega el calendario (también se puede escribir la fecha).
  const abrirCalendario = inp => inp.addEventListener('click', () => { try { inp.showPicker(); } catch (e) { /* navegador viejo: queda el ícono */ } });
  // Duración legible: "45 min", "2 h 10 min", "1 d 3 h".
  const duracionTexto = min => {
    min = Math.max(0, Math.round(Number(min) || 0));
    if (min < 60) return `${min} min`;
    const d = Math.floor(min / 1440), h = Math.floor((min % 1440) / 60), m = min % 60;
    return d ? `${d} d${h ? ' ' + h + ' h' : ''}` : `${h} h${m ? ' ' + m + ' min' : ''}`;
  };
  const duracion = ms => {
    const s = Math.max(0, Math.floor(ms / 1000));
    const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), x = s % 60;
    return [h, m, x].map(v => String(v).padStart(2, '0')).join(':');
  };
  const tiene = r => st.roles.includes(r);
  const esAdmin = () => tiene('ADMINISTRADOR');
  const esOficina = () => tiene('OFICINA') || tiene('ADMINISTRADOR');
  const veTodas = () => esOficina() || tiene('DEPOSITO');
  const limpiarCodigo = c => String(c || '').replace(/\s+/g, '').toUpperCase();

  const ESTADOS_OT = ['ABIERTA', 'EN DIAGNÓSTICO', 'EN REPARACIÓN', 'ESPERANDO REPUESTOS', 'FINALIZADA', 'PRESUPUESTADA', 'FACTURADA', 'CERRADA', 'PRUEBA'];
  const TIPOS = ['LIVIANA', 'PESADA', 'MINIBÚS'];
  const ROLES = [['ADMINISTRADOR', 'Administrador'], ['OFICINA', 'Oficina'], ['DEPOSITO', 'Depósito'], ['MECANICO', 'Mecánico']];
  const MOTIVOS = [['FALTA DE REPUESTO', 'Falta de repuesto'], ['ESPERA DEL CLIENTE', 'Espera del cliente'],
                   ['FIN DE JORNADA', 'Fin de jornada'], ['TRABAJO EXTERNO', 'Trabajo externo'], ['COMIDA', 'Comida'], ['OTRO', 'Otro']];
  const textoMotivo = m => (MOTIVOS.find(x => x[0] === m) || [m, m])[1];
  // Pausa abierta de una OT (las pausas vienen embebidas en la consulta de la OT)
  const pausaAbierta = ot => ot && Array.isArray(ot.pausas) ? ot.pausas.find(p => !p.fin) || null : null;
  const chipPausa = p => p ? `<span class="chip rojo">Pausada · ${esc(textoMotivo(p.motivo))}</span>` : '';

  function chipEstadoOT(e) {
    const c = { 'ABIERTA': '', 'EN DIAGNÓSTICO': 'ambar', 'EN REPARACIÓN': 'azul', 'ESPERANDO REPUESTOS': 'ambar',
                'FINALIZADA': 'verde', 'PRESUPUESTADA': 'presupuestada', 'FACTURADA': 'facturada', 'CERRADA': 'oscuro', 'PRUEBA': '' }[e] || '';
    return `<span class="chip ${c}">${esc(e)}</span>`;
  }
  function chipEstadoTarea(e) {
    const c = { 'PENDIENTE': '', 'EN CURSO': 'azul', 'PAUSADA': 'ambar', 'HECHA': 'verde' }[e] || '';
    const t = { 'PENDIENTE': 'Pendiente', 'EN CURSO': 'En curso', 'PAUSADA': 'Pausada', 'HECHA': 'Hecha' }[e] || e;
    return `<span class="chip ${c}">${esc(t)}</span>`;
  }

  function errMsg(e) {
    if (!e) return '';
    const m = e.message || String(e);
    if (/Could not find the function.*p_(vencimiento|fecha_ingreso)/i.test(m)) return 'Falta correr en Supabase el paso 32 de la base de datos (32_vencimiento_y_fecha_ingreso.sql).';
    if (/invalid input value for enum .*PRESUPUESTADA/i.test(m)) return 'Falta correr en Supabase el paso 33 de la base de datos (33_estado_presupuestada.sql).';
    if (/row-level security|permission denied/i.test(m)) return 'No tenés permiso para hacer esto.';
    if (/oc_ot_segun_destino/i.test(m)) return 'La OT tiene órdenes de compra: anulalas antes de eliminar la OT.';
    if (/ordenes_compra_proveedor_id_fkey/i.test(m)) return 'El proveedor tiene órdenes de compra: desactivalo en lugar de eliminarlo.';
    if (/movimientos_cuenta_corriente_cliente_id_fkey/i.test(m)) return 'El cliente tiene movimientos en cuenta corriente: no se puede eliminar.';
    if (/duplicate key/i.test(m)) {
      if (/proveedores_nombre/i.test(m)) return 'Ya existe un proveedor con ese nombre.';
      if (/proveedores_cuit/i.test(m)) return 'Ya existe un proveedor con ese CUIT.';
      if (/dominio/i.test(m)) return 'Ese dominio ya está cargado.';
      if (/tempario/i.test(m)) return 'Esa tarea ya existe para ese tipo y categoría.';
      if (/repuestos_pkey|codigo_limpio/i.test(m)) return 'Ya existe un repuesto con ese código.';
      return 'Ya existe un registro igual.';
    }
    if (/foreign key/i.test(m)) return 'No se puede: hay datos que dependen de este registro.';
    if (/Invalid login credentials/i.test(m)) return 'Usuario o contraseña incorrectos.';
    if (/Email not confirmed/i.test(m)) return 'El usuario no está confirmado. Pedile al Administrador que lo confirme.';
    return m;
  }

  // ---------------- Avisos en pantalla ----------------
  function toast(msg, tipo) {
    const cont = document.getElementById('toast');
    const el = document.createElement('div');
    el.className = 't' + (tipo === 'error' ? ' error' : '');
    el.textContent = msg;
    cont.appendChild(el);
    setTimeout(() => el.remove(), tipo === 'error' ? 6000 : 3000);
  }

  // Ventana modal genérica. campos: [{id, label, tipo, valor, opciones, ayuda, obligatorio}]
  function modal({ titulo, html, campos, textoOk, textoCancelar, peligro, soloCerrar }) {
    return new Promise(resolve => {
      const fondo = document.createElement('div');
      fondo.className = 'modal-fondo';
      const camposHtml = (campos || []).map(c => {
        const id = 'm-' + c.id;
        let input;
        if (c.tipo === 'select') {
          input = `<select id="${id}">${c.opciones.map(o => {
            const [v, t] = Array.isArray(o) ? o : [o, o];
            return `<option value="${esc(v)}" ${String(v) === String(c.valor) ? 'selected' : ''}>${esc(t)}</option>`;
          }).join('')}</select>`;
        } else if (c.tipo === 'textarea') {
          input = `<textarea id="${id}">${esc(c.valor || '')}</textarea>`;
        } else {
          input = `<input id="${id}" type="${c.tipo || 'text'}" value="${esc(c.valor == null ? '' : c.valor)}"
                    ${c.inputmode ? `inputmode="${c.inputmode}"` : ''} ${c.autocomplete ? `autocomplete="${c.autocomplete}"` : ''}>`;
        }
        return `<div class="campo"><label for="${id}" class="${c.obligatorio ? 'obligatorio' : ''}">${esc(c.label)}</label>${input}
                ${c.ayuda ? `<div class="nota">${esc(c.ayuda)}</div>` : ''}</div>`;
      }).join('');
      fondo.innerHTML = `<div class="modal" role="dialog" aria-modal="true" aria-labelledby="m-titulo">
        <h2 id="m-titulo">${esc(titulo || '')}</h2>
        ${html || ''}${camposHtml}
        <div class="error-box oculto" id="m-error"></div>
        <div class="acciones">
          ${soloCerrar ? '' : `<button class="btn" data-m="no">${esc(textoCancelar || 'Cancelar')}</button>`}
          <button class="btn ${peligro ? 'btn-peligro' : 'btn-primario'}" data-m="si">${esc(textoOk || 'Aceptar')}</button>
        </div></div>`;
      document.body.appendChild(fondo);
      const primero = fondo.querySelector('input, select, textarea');
      (primero || fondo.querySelector('[data-m=si]')).focus();
      const cerrar = v => { fondo.remove(); document.removeEventListener('keydown', tecla); resolve(v); };
      const leer = () => {
        const o = {};
        for (const c of (campos || [])) o[c.id] = fondo.querySelector('#m-' + c.id).value;
        return o;
      };
      const aceptar = () => {
        if (!campos) return cerrar(true);
        const v = leer();
        const falta = (campos || []).find(c => c.obligatorio && !String(v[c.id]).trim());
        if (falta) {
          const err = fondo.querySelector('#m-error');
          err.textContent = 'Completá: ' + falta.label;
          err.classList.remove('oculto');
          return;
        }
        cerrar(v);
      };
      function tecla(ev) {
        if (ev.key === 'Escape') cerrar(campos ? null : false);
        if (ev.key === 'Enter' && ev.target.tagName !== 'TEXTAREA') { ev.preventDefault(); aceptar(); }
      }
      document.addEventListener('keydown', tecla);
      fondo.addEventListener('click', ev => {
        const b = ev.target.closest('[data-m]');
        if (ev.target === fondo) return cerrar(campos ? null : false);
        if (!b) return;
        if (b.dataset.m === 'no') cerrar(campos ? null : false);
        else aceptar();
      });
    });
  }
  const confirmar = (mensaje, opciones) => modal(Object.assign({ titulo: 'Confirmar', html: `<p>${esc(mensaje)}</p>` }, opciones || {}));

  // ---------------- Falta de stock: cargar lo que hay y pedir el resto a Depósito ----------------
  // Devuelve { cargar, pedir, nota } o null si se cancela.
  async function decidirFaltante({ descripcion, codigo, cantidad, disponible, alGuardar }) {
    const disp = Math.max(0, Math.round((Number(disponible) || 0) * 100) / 100);
    const falta = Math.round((cantidad - disp) * 100) / 100;
    const html = `<p style="margin-top:0"><b>${esc(descripcion || codigo)}</b><br><span class="nota">Cód. ${esc(codigo)}</span></p>
      <p>${disp > 0 ? `Hay <b>${num(disp)}</b> en stock y necesitás <b>${num(cantidad)}</b>.` : `No hay stock. Necesitás <b>${num(cantidad)}</b>.`}</p>
      <p class="nota">El pedido les llega a Depósito y Administración. Cuando lo tengan, le avisan a quien lo pidió.${alGuardar ? ' Se envía al guardar la OT.' : ''}</p>`;
    const campos = [];
    if (disp > 0) campos.push({ id: 'accion', label: '¿Qué hacemos?', tipo: 'select', valor: 'parcial',
      opciones: [['parcial', `Cargar los ${num(disp)} que hay y pedir ${num(falta)}`], ['todo', `No cargar nada y pedir los ${num(cantidad)}`]] });
    campos.push({ id: 'nota', label: 'Nota para Depósito (opcional)', valor: '' });
    const v = await modal({ titulo: disp > 0 ? 'No alcanza el stock' : 'No hay stock', html, campos,
                            textoOk: 'Pedir a Depósito', textoCancelar: 'Volver' });
    if (!v) return null;
    const parcial = disp > 0 && v.accion === 'parcial';
    return { cargar: parcial ? disp : 0, pedir: parcial ? falta : cantidad, nota: v.nota.trim() || null };
  }
  const pedirADeposito = (otId, codigo, cantidad, tareaId, nota) =>
    Api.rpc('pedir_repuesto', { p_ot_id: Number(otId), p_codigo: codigo, p_cantidad: cantidad, p_tarea_id: tareaId ? Number(tareaId) : null, p_detalle: nota || null });
  const esFaltaDeStock = e => /stock insuficiente/i.test((e && e.message) || '');

  // ---------------- Butacas (minibús 19+1) ----------------
  const TRABAJOS_BUTACA = [['REEMPLAZO', 'Reemplazo de butaca'], ['REPARACION', 'Reparación'], ['CAMBIO DE REPUESTO', 'Cambio de repuesto'],
                           ['COLOCACION DE CINTO', 'Colocación de cinto'], ['REEMPLAZO DE CINTO', 'Reemplazo de cinto']];
  const esTareaButaca = desc => /butac|asiento/i.test(desc || '');
  const ordenButaca = b => (b === 'COND' ? 0 : Number(b));
  const nombreButaca = b => (b === 'COND' ? 'Conductor' : 'Butaca ' + b);
  const posTrabajo = v => { const i = TRABAJOS_BUTACA.findIndex(t => t[0] === v); return i < 0 ? 99 : i; };
  const textoTrabajos = lista => (lista || []).slice().sort((a, b) => posTrabajo(a) - posTrabajo(b)).map(v => { const x = TRABAJOS_BUTACA.find(t => t[0] === v); return x ? x[1].toLowerCase() : v.toLowerCase(); }).join(', ');
  const resumenButacas = lista => (lista || []).slice().sort((a, b) => ordenButaca(a.butaca) - ordenButaca(b.butaca))
    .map(b => `${b.butaca === 'COND' ? 'Cond.' : b.butaca}: ${textoTrabajos(b.trabajos)}`).join(' · ');

  // ---------------- Buscadores desplegables (repuestos y unidades) ----------------
  // Mientras se escribe, muestran lo que coincide. alElegir(item) recibe el elegido.
  let acContador = 0;
  function resaltar(texto, buscado) {
    const t = String(texto || '');
    const b = String(buscado || '').trim();
    if (!b) return esc(t);
    const palabras = b.split(/\s+/).filter(Boolean).map(w => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
    if (!palabras.length) return esc(t);
    const re = new RegExp('(' + palabras.join('|') + ')', 'ig');
    return t.split(re).map((parte, i) => i % 2 ? `<mark>${esc(parte)}</mark>` : esc(parte)).join('');
  }
  function resaltarCodigo(codigo, buscado) {
    const limpio = String(buscado || '').replace(/\s+/g, '').toUpperCase();
    const c = String(codigo || '');
    if (!limpio) return esc(c);
    // Ubica la coincidencia ignorando espacios del código
    const mapa = []; let sinEsp = '';
    for (let i = 0; i < c.length; i++) if (!/\s/.test(c[i])) { mapa.push(i); sinEsp += c[i].toUpperCase(); }
    const p = sinEsp.indexOf(limpio);
    if (p < 0) return esc(c);
    const ini = mapa[p], fin = mapa[p + limpio.length - 1] + 1;
    return esc(c.slice(0, ini)) + '<mark>' + esc(c.slice(ini, fin)) + '</mark>' + esc(c.slice(fin));
  }
  // Buscador genérico: muestra una lista mientras se escribe.
  //   buscar(texto) -> Promise<items>, fila(item, texto) -> html, valor(item) -> texto que queda en el campo
  //   minimo: letras mínimas para buscar (número o función; 0 = muestra la lista al entrar al campo)
  function autocompletar(input, { buscar, fila, valor, vacio, minimo = 2, alElegir, alEscribir }) {
    const id = 'ac-' + (++acContador);
    const caja = document.createElement('div');
    caja.className = 'ac-caja';
    input.parentNode.insertBefore(caja, input);
    caja.appendChild(input);
    const lista = document.createElement('ul');
    lista.className = 'ac-lista oculto';
    lista.id = id;
    lista.setAttribute('role', 'listbox');
    caja.appendChild(lista);
    input.setAttribute('autocomplete', 'off');
    input.setAttribute('role', 'combobox');
    input.setAttribute('aria-autocomplete', 'list');
    input.setAttribute('aria-controls', id);
    input.setAttribute('aria-expanded', 'false');
    let items = [], activo = -1, timer = null, consulta = 0, buscado = null;
    const min = () => (typeof minimo === 'function' ? minimo() : minimo);

    const cerrar = () => { lista.classList.add('oculto'); input.setAttribute('aria-expanded', 'false'); activo = -1; };
    const marcar = i => {
      activo = i;
      lista.querySelectorAll('li[data-i]').forEach(li => li.setAttribute('aria-selected', String(Number(li.dataset.i) === i)));
      const li = lista.querySelector(`li[data-i="${i}"]`);
      if (li) { li.scrollIntoView({ block: 'nearest' }); input.setAttribute('aria-activedescendant', li.id); }
    };
    const pintar = () => {
      lista.innerHTML = items.length
        ? items.map((x, i) => `<li role="option" id="${id}-${i}" data-i="${i}" aria-selected="false">${fila(x, buscado)}</li>`).join('')
        : `<li class="ac-vacio">${esc(vacio(buscado))}</li>`;
      lista.classList.remove('oculto');
      input.setAttribute('aria-expanded', 'true');
      activo = -1;
    };
    const elegir = i => {
      const x = items[i];
      if (!x) return;
      input.value = valor(x);
      cerrar();
      if (alElegir) alElegir(x);
    };
    const correr = async () => {
      const texto = input.value.trim();
      if (texto.length < min()) { cerrar(); return; }
      const n = ++consulta;
      try {
        const r = await buscar(texto);
        if (n !== consulta || document.activeElement !== input) return;
        items = r || []; buscado = texto;
        pintar();
      } catch (e) { /* sin conexión: se ignora */ }
    };
    input.addEventListener('input', () => {
      clearTimeout(timer);
      timer = setTimeout(correr, 220);
      if (alEscribir) alEscribir(input.value);
    });
    input.addEventListener('focus', () => {
      const texto = input.value.trim();
      if (texto.length < min()) return;
      if (buscado === texto && items.length) pintar(); else correr();
    });
    input.addEventListener('keydown', ev => {
      const abierta = !lista.classList.contains('oculto') && items.length;
      if (ev.key === 'ArrowDown' && abierta) { ev.preventDefault(); marcar(Math.min(activo + 1, items.length - 1)); }
      else if (ev.key === 'ArrowUp' && abierta) { ev.preventDefault(); marcar(Math.max(activo - 1, 0)); }
      else if (ev.key === 'Enter' && abierta && (activo >= 0 || items.length === 1)) { ev.preventDefault(); ev.stopPropagation(); elegir(Math.max(activo, 0)); }
      else if (ev.key === 'Escape' && !lista.classList.contains('oculto')) { ev.stopPropagation(); cerrar(); }
    });
    lista.addEventListener('pointerdown', ev => {
      const li = ev.target.closest('li[data-i]');
      ev.preventDefault();
      if (li) elegir(Number(li.dataset.i));
    });
    input.addEventListener('blur', () => setTimeout(cerrar, 120));
    return { cerrar, limpiar: () => { input.value = ''; items = []; buscado = null; cerrar(); }, olvidar: () => { buscado = null; } };
  }

  function autocompletarRepuesto(input, { alElegir, alEscribir } = {}) {
    return autocompletar(input, {
      buscar: texto => Api.rpc('buscar_repuestos', { p_texto: texto, p_limite: 12 }),
      fila: (r, b) => `<span class="ac-cod">${resaltarCodigo(r.codigo, b)}</span>
          <span class="ac-stock ${Number(r.disponible) > 0 ? 'hay' : ''}">Stock ${num(r.disponible)}</span>
          <span class="ac-desc">${resaltar(r.descripcion, b)}</span>`,
      valor: r => r.codigo,
      vacio: b => `No hay repuestos con "${b}"`,
      alElegir, alEscribir
    });
  }

  // ---------------- Buscador de unidades (dominio, INT o chasis) ----------------
  const SEL_UNIDAD = 'id,dominio,interno,chasis,tipo,cliente_id,cliente:clientes(nombre),marca:marcas(nombre),modelo:modelos(nombre)';
  const limpiarDominio = t => String(t || '').toUpperCase().replace(/[^A-Z0-9\-\/]/g, '');
  async function buscarUnidades(texto, clienteId, limite = 20) {
    const t = limpiarDominio(texto);
    const params = { select: SEL_UNIDAD, order: 'dominio', limit: t ? 40 : limite };
    if (clienteId) params.cliente_id = 'eq.' + clienteId;
    if (t) params.or = `(dominio.ilike.*${t}*,interno.ilike.*${t}*,chasis.ilike.*${t}*)`;
    const r = await Api.select('unidades', params);
    if (!t) return r;
    // Primero lo que coincide exacto, después lo que empieza igual, después el resto.
    const puntaje = u => {
      const d = limpiarDominio(u.dominio), i = limpiarDominio(u.interno);
      if (d === t || i === t) return 0;
      if (d.startsWith(t)) return 1;
      if (i.startsWith(t)) return 2;
      return d.includes(t) || i.includes(t) ? 3 : 4;
    };
    return r.sort((a, b) => puntaje(a) - puntaje(b)).slice(0, limite);
  }
  // Busca la unidad cuyo dominio o INT es exactamente el texto (si hay una sola).
  async function unidadExacta(texto, clienteId) {
    const t = limpiarDominio(texto);
    if (!t) return null;
    const r = (await buscarUnidades(t, clienteId, 40)).filter(u => limpiarDominio(u.dominio) === t || limpiarDominio(u.interno) === t);
    return r.length === 1 ? r[0] : null;
  }
  function autocompletarUnidad(input, { clienteId = () => null, alElegir, alEscribir } = {}) {
    return autocompletar(input, {
      buscar: texto => buscarUnidades(texto, clienteId()),
      minimo: () => (clienteId() ? 0 : 2),
      fila: (u, b) => `<span class="ac-cod">${resaltarCodigo(u.dominio, b)}${u.interno ? ' · INT ' + resaltarCodigo(u.interno, b) : ''}</span>
          <span class="ac-tag">${esc(u.cliente ? u.cliente.nombre : '')}</span>
          <span class="ac-desc">${esc([u.marca && u.marca.nombre, u.modelo && u.modelo.nombre].filter(Boolean).join(' ') || 'Sin marca')}${u.chasis ? ' · Chasis ' + resaltarCodigo(u.chasis, b) : ''}</span>`,
      valor: u => u.dominio,
      vacio: b => b ? `No hay unidades con "${b}"` : 'Este cliente no tiene unidades cargadas',
      alElegir, alEscribir
    });
  }

  // ---------------- Pedidos de repuesto a Depósito: modificar, entregar, cancelar ----------------
  const puedeGestionarPedidos = () => esOficina() || tiene('DEPOSITO');
  const puedeEntregarPedidos = () => tiene('DEPOSITO') || tiene('ADMINISTRADOR');
  function chipPedido(p) {
    if (p.estado === 'RESUELTO') return p.nota === 'Entregado' ? '<span class="chip verde">Entregado</span>'
      : `<span class="chip verde">Resuelto</span>${p.nota ? ` <span class="nota">${esc(p.nota)}</span>` : ''}`;
    if (p.estado === 'CANCELADO') return `<span class="chip rojo">Cancelado</span>${p.nota ? ` <span class="nota">${esc(p.nota)}</span>` : ''}`;
    return '<span class="chip ambar">Pendiente</span>';
  }
  // Botones para un pedido pendiente (el que llama maneja el clic con data-ped / data-id).
  function botonesPedido(p) {
    if (p.estado !== 'PENDIENTE' || !puedeGestionarPedidos() && !puedeEntregarPedidos()) return '';
    return `<span style="display:inline-flex;flex-direction:column;align-items:flex-start;gap:2px">${puedeEntregarPedidos() ? `<button class="btn-texto" data-ped="entregar" data-id="${p.id}">Entregar</button> ` : ''}
      ${puedeGestionarPedidos() ? `<button class="btn-texto" data-ped="modificar" data-id="${p.id}">Modificar</button>
      <button class="btn-texto" style="color:var(--rojo)" data-ped="cancelar" data-id="${p.id}">Cancelar</button>` : ''}</span>`;
  }
  // Devuelve true si se hizo el cambio (para recargar la pantalla).
  async function accionPedido(accion, p) {
    if (accion === 'modificar') {
      const espera = modal({ titulo: 'Modificar pedido de repuesto', textoOk: 'Guardar', campos: [
        { id: 'cod', label: 'Código del repuesto (buscalo por código o descripción; vacío si no está en la lista)', valor: p.codigo || '', autocomplete: 'off' },
        { id: 'desc', label: 'Descripción', valor: p.descripcion, obligatorio: true },
        { id: 'cant', label: 'Cantidad', valor: String(p.cantidad).replace('.', ','), inputmode: 'decimal', obligatorio: true },
        { id: 'det', label: 'Nota', tipo: 'textarea', valor: p.detalle || '' }] });
      const inp = document.getElementById('m-cod');
      if (inp) autocompletarRepuesto(inp, { alElegir: r => { const d = document.getElementById('m-desc'); if (d) d.value = r.descripcion; } });
      const v = await espera;
      if (!v) return false;
      const c = parseNum(v.cant);
      if (!(c > 0)) { toast('La cantidad tiene que ser mayor a cero', 'error'); return false; }
      try {
        await Api.rpc('modificar_pedido_repuesto', { p_id: p.id, p_codigo: v.cod.trim() || null, p_descripcion: v.desc.trim().toUpperCase(),
                                                     p_cantidad: c, p_detalle: v.det.trim() || null });
        toast('Pedido modificado'); return true;
      } catch (e) { toast(errMsg(e), 'error'); return false; }
    }
    if (accion === 'entregar') {
      if (!p.codigo) { toast('Este pedido no tiene código: tocá Modificar y elegí el repuesto de la lista', 'error'); return false; }
      let hay = 0;
      try { const x = (await Api.rpc('consultar_stock', { p_codigo: p.codigo }))[0]; hay = x ? Number(x.disponible) : 0; } catch (e) { /* sigue con 0 */ }
      if (!(hay > 0)) { toast(`No hay stock de ${p.codigo}. Cargá el ingreso en Stock antes de entregarlo.`, 'error'); return false; }
      const sugerida = Math.min(Number(p.cantidad), hay);
      const v = await modal({ titulo: 'Entregar repuesto', textoOk: 'Entregar',
        html: `<p><b>${esc(p.descripcion)}</b> (${esc(p.codigo)})<br>Pedido: ${num(p.cantidad)} · Stock: ${num(hay)}</p>
               <p class="nota">Se carga en la OT como entregado y se descuenta del stock. Si entregás menos, el resto sigue pedido.</p>`,
        campos: [{ id: 'cant', label: 'Cantidad que entregás', valor: String(sugerida).replace('.', ','), inputmode: 'decimal', obligatorio: true }] });
      if (!v) return false;
      const c = parseNum(v.cant);
      if (!(c > 0)) { toast('La cantidad tiene que ser mayor a cero', 'error'); return false; }
      try {
        await Api.rpc('entregar_pedido_repuesto', { p_id: p.id, p_cantidad: c });
        toast(c < Number(p.cantidad) ? `Entregado ${num(c)}. Siguen pedidos ${num(Number(p.cantidad) - c)}` : 'Repuesto entregado y cargado en la OT');
        return true;
      } catch (e) { toast(errMsg(e), 'error'); return false; }
    }
    if (accion === 'cancelar') {
      const v = await modal({ titulo: 'Cancelar pedido de repuesto', textoOk: 'Cancelar pedido', textoCancelar: 'Volver', peligro: true,
        html: `<p><b>${esc(p.descripcion)}</b> × ${num(p.cantidad)}</p><p class="nota">Le avisamos a quien lo pidió.</p>`,
        campos: [{ id: 'motivo', label: '¿Por qué se cancela?', tipo: 'textarea', obligatorio: true }] });
      if (!v) return false;
      try { await Api.rpc('cancelar_pedido_repuesto', { p_id: p.id, p_motivo: v.motivo.trim() }); toast('Pedido cancelado'); return true; }
      catch (e) { toast(errMsg(e), 'error'); return false; }
    }
    return false;
  }

  // ---------------- Estructura ----------------
  const ICONOS = {
    menu: '<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M4 6h16M4 12h16M4 18h16"/></svg>',
    campana: '<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M18 8a6 6 0 0 0-12 0c0 7-3 9-3 9h18s-3-2-3-9M13.7 21a2 2 0 0 1-3.4 0"/></svg>',
    lista: '<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M9 6h11M9 12h11M9 18h11M4 6h.01M4 12h.01M4 18h.01"/></svg>',
    escanear: '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M3 7V4h3M21 7V4h-3M3 17v3h3M21 17v3h-3M7 8v8M10 8v8M13 8v8M17 8v8"/></svg>',
    pedido: '<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 5v14M5 12h14"/></svg>',
    solicitudes: '<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M8 4h8l4 4v12H4V4h4M8 4v4h8M8 13h8M8 17h5"/></svg>',
    pausa: '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4"><path d="M9 5v14M15 5v14"/></svg>',
    atras: '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M15 18l-6-6 6-6"/></svg>',
    taller: '<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/></svg>',
    chat: '<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 12a8 8 0 0 1-11.6 7.1L4 20l1-4.6A8 8 0 1 1 21 12z"/></svg>',
    lapiz: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M4 20h4L19 9l-4-4L4 16v4z"/></svg>'
  };

  function menuItems() {
    const items = [];
    if (tiene('MECANICO')) {
      items.push(['grupo', 'Mecánico']);
      items.push(['#/tareas', 'Mis tareas']);
      items.push(['#/taller', 'OT del taller']);
      items.push(['#/pedir-ot', 'Pedir OT nueva']);
      items.push(['#/mis-solicitudes', 'Mis solicitudes']);
    }
    if (veTodas()) {
      items.push(['grupo', 'Taller']);
      items.push(['#/ots', 'Órdenes de trabajo']);
      if (esOficina()) {
        items.push(['#/parte-diario', 'Parte diario']);
        items.push(['#/ot-nueva', 'Nueva OT']);
        items.push(['#/solicitudes', 'Solicitudes']);
        items.push(['#/clientes', 'Clientes y unidades']);
      }
      items.push(['#/stock', 'Stock y repuestos']);
      items.push(['grupo', 'Compras']);
      items.push(['#/compras', 'Órdenes de compra']);
      items.push(['#/proveedores', 'Proveedores']);
      if (esOficina()) {
        items.push(['grupo', 'Cobranzas']);
        items.push(['#/cuentas', 'Cuentas corrientes']);
      }
    }
    if (esAdmin()) {
      items.push(['grupo', 'Administración']);
      items.push(['#/tempario', 'Tempario']);
      items.push(['#/usuarios', 'Usuarios']);
      items.push(['#/reportes', 'Reportes']);
      items.push(['#/trazabilidad', 'Trazabilidad']);
    }
    items.push(['grupo', 'General']);
    items.push(['#/chat', 'Chat']);
    items.push(['#/avisos', 'Avisos']);
    return items;
  }

  function armarEstructura() {
    const soloMecanico = tiene('MECANICO') && !veTodas();
    document.body.classList.toggle('con-inferior', tiene('MECANICO'));
    const app = document.getElementById('app');
    app.innerHTML = `
      <header class="top">
        <button class="icono-btn" id="btn-menu" aria-label="Abrir menú">${ICONOS.menu}</button>
        <div class="marca">MDE · Taller</div>
        <span class="quien">${esc(st.nombre)}</span>
        <a href="#/chat" class="icono-btn" aria-label="Chat">${ICONOS.chat}<span class="badge oculto" id="badge-chat"></span></a>
        <a href="#/avisos" class="icono-btn" aria-label="Avisos">${ICONOS.campana}<span class="badge oculto" id="badge-top"></span></a>
      </header>
      <div class="cuerpo">
        <nav class="lateral" id="lateral" aria-label="Menú">
          ${menuItems().map(([h, t]) => h === 'grupo' ? `<div class="grupo">${esc(t)}</div>` : `<a href="${h}">${esc(t)}</a>`).join('')}
          <button class="salir" id="btn-salir">Salir</button>
        </nav>
        <main id="main"></main>
      </div>
      <nav class="inferior" aria-label="Accesos rápidos">
        <a href="#/tareas">${ICONOS.lista}Tareas</a>
        <a href="#/taller">${ICONOS.taller}OT</a>
        <a href="#/pedir-ot">${ICONOS.pedido}Pedir OT</a>
        <a href="#/mis-solicitudes">${ICONOS.solicitudes}Solicitudes</a>
        <a href="#/avisos">${ICONOS.campana}Avisos<span class="badge oculto" id="badge-inf"></span></a>
      </nav>`;
    if (soloMecanico) document.getElementById('btn-menu').classList.add('oculto');
    document.getElementById('btn-menu').addEventListener('click', () => document.getElementById('lateral').classList.toggle('abierto'));
    document.getElementById('lateral').addEventListener('click', ev => {
      if (ev.target.closest('a')) document.getElementById('lateral').classList.remove('abierto');
    });
    document.getElementById('btn-salir').addEventListener('click', salir);
  }

  function marcarActivo(hash) {
    const base = '#/' + (hash.split('/')[1] || '');
    const alias = { '#/tarea': '#/tareas', '#/escanear': '#/tareas', '#/pausar': '#/tareas', '#/solicitar': '#/tareas',
                    '#/ot': '#/ots', '#/imprimir': '#/ots', '#/solicitud-ot': '#/solicitudes', '#/ingreso': '#/stock',
                    '#/oc': '#/compras', '#/oc-nueva': '#/compras', '#/cuenta': '#/cuentas', '#/cuenta-resumen': '#/cuentas' };
    document.querySelectorAll('.lateral a, .inferior a').forEach(a => {
      a.classList.toggle('activo', a.getAttribute('href') === (alias[base] || base));
    });
  }

  // ---------------- Avisos (contador) ----------------
  async function actualizarAvisos() {
    if (!st.usuarioId) return;
    try {
      const filas = await Api.select('avisos', { select: 'id', leido: 'is.false' });
      st.noLeidos = filas.length;
      for (const id of ['badge-top', 'badge-inf']) {
        const b = document.getElementById(id);
        if (!b) continue;
        b.textContent = st.noLeidos > 99 ? '99+' : st.noLeidos;
        b.classList.toggle('oculto', st.noLeidos === 0);
      }
    } catch (e) { /* sin conexión: se reintenta en el próximo ciclo */ }
    actualizarChat();
  }
  // Mensajes de chat sin leer (contador en el ícono del chat).
  async function actualizarChat() {
    if (!st.usuarioId) return;
    try {
      const n = Number(await Api.rpc('chat_sin_leer')) || 0;
      const b = document.getElementById('badge-chat');
      if (b) { b.textContent = n > 99 ? '99+' : n; b.classList.toggle('oculto', n === 0); }
    } catch (e) { /* sin conexión o chat sin instalar */ }
  }

  // ---------------- Navegación ----------------
  const rutas = [];
  function ruta(patron, vista, roles) { rutas.push({ patron, vista, roles }); }

  function inicio() {
    if (veTodas()) return '#/ots';
    if (tiene('MECANICO')) return '#/tareas';
    return '#/avisos';
  }

  async function navegar() {
    const hash = location.hash || inicio();
    for (const f of st.limpiar.splice(0)) { try { f(); } catch (e) { /* nada */ } }
    const viejo = document.getElementById('main');
    if (!viejo) return;
    // Cada pantalla arranca con un contenedor nuevo, sin los eventos de la anterior.
    const main = viejo.cloneNode(false);
    viejo.replaceWith(main);
    marcarActivo(hash);
    for (const r of rutas) {
      const m = hash.match(r.patron);
      if (!m) continue;
      if (r.roles && !r.roles.some(tiene)) { main.innerHTML = '<div class="tarjeta">No tenés acceso a esta sección.</div>'; return; }
      st.rutaActual = hash;
      main.innerHTML = '<div class="vacio">Cargando…</div>';
      window.scrollTo(0, 0);
      try { await r.vista(main, ...m.slice(1)); }
      catch (e) {
        console.error(e);
        if (st.rutaActual === hash) main.innerHTML = `<div class="error-box">No se pudo cargar: ${esc(errMsg(e))}</div>
          <button class="btn" onclick="location.reload()">Reintentar</button>`;
      }
      actualizarAvisos();
      return;
    }
    location.hash = inicio();
  }

  function ir(h) { if (location.hash === h) navegar(); else location.hash = h; }

  // Delegación de eventos: on(root, 'click', '[data-accion=x]', fn)
  function on(root, evento, selector, fn) {
    root.addEventListener(evento, ev => {
      const el = ev.target.closest(selector);
      if (el && root.contains(el)) fn(ev, el);
    });
  }

  // ---------------- Sesión ----------------
  function pantallaIngreso(mensaje) {
    document.body.classList.remove('con-inferior');
    document.getElementById('app').innerHTML = `
      <div class="login">
        <form id="f-login" autocomplete="on">
          <h1>MDE · Taller</h1>
          <div class="sub">${esc(cfg.empresa)}</div>
          <div class="campo"><label for="l-usuario">Usuario o email</label>
            <input id="l-usuario" name="username" autocomplete="username" autocapitalize="none" autocorrect="off" spellcheck="false" required></div>
          <div class="campo"><label for="l-clave">Contraseña</label>
            <input id="l-clave" name="password" type="password" autocomplete="current-password" required></div>
          <div class="error-box ${mensaje ? '' : 'oculto'}" id="l-error">${esc(mensaje || '')}</div>
          <button class="btn btn-primario btn-grande" type="submit">Entrar</button>
        </form>
      </div>`;
    document.getElementById('f-login').addEventListener('submit', async ev => {
      ev.preventDefault();
      const u = document.getElementById('l-usuario').value.trim();
      const p = document.getElementById('l-clave').value;
      const err = document.getElementById('l-error');
      const btn = ev.target.querySelector('button');
      btn.disabled = true; btn.textContent = 'Entrando…'; err.classList.add('oculto');
      try {
        const email = u.includes('@') ? u : (u.toLowerCase() + '@' + cfg.dominioUsuarios);
        await Api.login(email, p);
        await arrancar();
      } catch (e) {
        err.textContent = errMsg(e); err.classList.remove('oculto');
        btn.disabled = false; btn.textContent = 'Entrar';
      }
    });
    document.getElementById('l-usuario').focus();
  }

  async function salir() {
    st.usuarioId = null; st.roles = [];
    await Api.logout();
    location.hash = '';
    pantallaIngreso();
  }

  let intervaloAvisos = null, intervaloChat = null;
  async function arrancar() {
    if (!Api.sesion) return pantallaIngreso();
    st.usuarioId = Api.usuarioId;
    try {
      const [yo, roles, cfgFilas] = await Promise.all([
        Api.select('usuarios', { select: 'nombre,activo', id: 'eq.' + st.usuarioId }),
        Api.select('usuario_roles', { select: 'rol', usuario_id: 'eq.' + st.usuarioId }),
        Api.select('configuracion', { select: 'clave,valor' }).catch(() => [])
      ]);
      st.nombre = (yo[0] && yo[0].nombre) || '';
      st.roles = roles.map(r => r.rol);
      const pref = cfgFilas.find(c => c.clave === 'prefijo_ot');
      if (pref) st.prefijo = pref.valor || '';
      const prefOC = cfgFilas.find(c => c.clave === 'prefijo_oc');
      if (prefOC) st.prefijoOC = prefOC.valor || '';
      if (yo[0] && yo[0].activo === false) { await Api.logout(); return pantallaIngreso('Tu usuario está desactivado.'); }
      if (!st.roles.length) {
        await Api.logout();
        return pantallaIngreso('Tu usuario todavía no tiene un rol asignado. Pedile al Administrador que te lo asigne.');
      }
    } catch (e) {
      if (!Api.sesion) return pantallaIngreso('Tu sesión venció. Volvé a entrar.');
      document.getElementById('app').innerHTML = `<div style="padding:24px"><div class="error-box">No se pudo conectar: ${esc(errMsg(e))}</div>
        <button class="btn" onclick="location.reload()">Reintentar</button></div>`;
      return;
    }
    armarEstructura();
    if (!location.hash || location.hash === '#/' || location.hash === '#') location.hash = inicio();
    else navegar();
    clearInterval(intervaloAvisos);
    intervaloAvisos = setInterval(actualizarAvisos, 45000);
    clearInterval(intervaloChat);
    intervaloChat = setInterval(() => { if (!document.hidden) actualizarChat(); }, 20000);
  }

  window.addEventListener('hashchange', () => { if (st.usuarioId) navegar(); });
  window.addEventListener('mde:sesion-vencida', () => { if (!Api.sesion && st.usuarioId) { st.usuarioId = null; pantallaIngreso('Tu sesión venció. Volvé a entrar.'); } });
  document.addEventListener('visibilitychange', () => { if (!document.hidden) actualizarAvisos(); });

  // ---------------- Vista: Avisos ----------------
  ruta(/^#\/avisos$/, async main => {
    // oc_id existe desde el paso 26 de la base; si todavía no se corrió, se piden los avisos sin él.
    const avisos = await Api.select('avisos', { select: 'id,tipo,mensaje,ot_id,oc_id,leido,creado_en', order: 'creado_en.desc', limit: 100 })
      .catch(() => Api.select('avisos', { select: 'id,tipo,mensaje,ot_id,leido,creado_en', order: 'creado_en.desc', limit: 100 }));
    main.innerHTML = `
      <div class="encabezado"><div><h1>Avisos</h1><div class="sub">${avisos.filter(a => !a.leido).length} sin leer</div></div>
        <div class="acciones">${avisos.some(a => !a.leido) ? '<button class="btn" data-accion="leer-todo">Marcar todo como leído</button>' : ''}</div></div>
      <div class="tarjeta">${avisos.length ? avisos.map(a => `
        <div class="aviso-item ${a.leido ? '' : 'nuevo'}"><span class="punto"></span>
          <div><div>${esc(a.mensaje)}</div>
          <div class="cuando">${fechaHora(a.creado_en)}${a.oc_id && veTodas() ? ` · <a href="#/oc/${a.oc_id}">Ver OC</a>` : ''}${a.ot_id && veTodas() ? ` · <a href="#/ot/${a.ot_id}">Ver OT</a>` : ''}</div></div></div>`).join('')
        : '<div class="vacio">No tenés avisos.</div>'}</div>`;
    on(main, 'click', '[data-accion=leer-todo]', async () => {
      try { await Api.update('avisos', { leido: 'is.false' }, { leido: true }); toast('Avisos marcados como leídos'); navegar(); }
      catch (e) { toast(errMsg(e), 'error'); }
    });
  }, null);

  // ---------------- Arranque ----------------
  if ('serviceWorker' in navigator && location.protocol === 'https:') {
    navigator.serviceWorker.register('sw.js').catch(() => {});
  }

  return {
    st, cfg, esc, num, parseNum, nroOT, conNumero, fecha, fechaHora, hoyISO, horaActual, abrirCalendario, duracion, duracionTexto, tiene, esAdmin, esOficina,
    veTodas, limpiarCodigo, chipEstadoOT, chipEstadoTarea, errMsg, toast, modal, confirmar, ICONOS, ESTADOS_OT,
    TIPOS, ROLES, MOTIVOS, textoMotivo, pausaAbierta, chipPausa, autocompletar, autocompletarRepuesto,
    autocompletarUnidad, unidadExacta, decidirFaltante, pedirADeposito, esFaltaDeStock,
    TRABAJOS_BUTACA, esTareaButaca, ordenButaca, nombreButaca, textoTrabajos, resumenButacas,
    chipPedido, botonesPedido, accionPedido, ruta, ir, on, navegar, actualizarAvisos, actualizarChat, arrancar
  };
})();
