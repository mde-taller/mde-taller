// MDE · Taller — pantallas de oficina: órdenes de trabajo, solicitudes e impresión.
(() => {
  const { st, cfg, esc, num, parseNum, nroOT, conNumero, fecha, fechaHora, hoyISO, horaActual, abrirCalendario, esAdmin, esOficina,
          chipEstadoOT, chipEstadoTarea, errMsg, toast, modal, confirmar, ICONOS, ESTADOS_OT, TIPOS,
          textoMotivo, pausaAbierta, chipPausa, autocompletarRepuesto, autocompletarUnidad, unidadExacta,
          decidirFaltante, pedirADeposito, esFaltaDeStock, esTareaButaca, resumenButacas, duracionTexto, ruta, ir, on, navegar } = App;

  const cacheTempario = {};
  async function renumerarTareas(lista) {
    const cambios = lista.map((t, i) => ({ id: t.id, n: i + 1, antes: Number(t.renglon) })).filter(x => x.antes !== x.n);
    await Promise.all(cambios.map(x => Api.update('tareas_ot', { id: 'eq.' + x.id }, { renglon: x.n })));
  }
  async function tempario(tipo) {
    if (!cacheTempario[tipo]) {
      cacheTempario[tipo] = await Api.select('tempario', {
        select: 'id,tarea,horas,categoria:categorias_tempario(nombre)', tipo: 'eq.' + tipo, activo: 'is.true', order: 'tarea' });
    }
    return cacheTempario[tipo];
  }
  const claveTarea = x => `${x.tarea} · ${x.categoria ? x.categoria.nombre : ''}`;
  const buscarEnTempario = (lista, texto) => lista.find(y => claveTarea(y) === texto)
    || lista.filter(y => y.tarea.toUpperCase() === texto.toUpperCase()).find((y, i, arr) => arr.length === 1);
  async function mecanicos() {
    const filas = await Api.select('usuario_roles', { select: 'usuario_id,usuario:usuarios(nombre,activo,responsable_id,responsable:nombre_visible,numero:numero_visible)', rol: 'eq.MECANICO' });
    return filas.filter(f => f.usuario && f.usuario.activo)
      .map(f => ({ id: f.usuario_id, numero: f.usuario.numero, nombre: conNumero({ numero: f.usuario.numero, nombre: f.usuario.responsable_id ? `${f.usuario.nombre} (ayudante de ${f.usuario.responsable})` : f.usuario.nombre }) }))
      .sort((a, b) => (a.numero || 9999) - (b.numero || 9999) || a.nombre.localeCompare(b.nombre));
  }
  const hora = d => d ? new Date(d).toLocaleString('es-AR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : '';

  // Pide horas para una tarea escrita a mano.
  async function pedirTareaAMano(texto) {
    const v = await modal({ titulo: 'Tarea escrita a mano', textoOk: 'Agregar',
      html: '<p class="nota">No está en el tempario de este tipo de unidad. Se agrega con las horas que indiques (por unidad).</p>',
      campos: [{ id: 'desc', label: 'Tarea', valor: texto, obligatorio: true },
               { id: 'horas', label: 'Horas por unidad', valor: '', inputmode: 'decimal', obligatorio: true }] });
    if (!v) return null;
    const h = parseNum(v.horas);
    if (!(h >= 0)) { toast('Las horas no son válidas', 'error'); return null; }
    return { descripcion: v.desc.trim(), horas: h };
  }

  // ---------------- Lista de OT ----------------
  let filtroEstado = 'activas', filtroTexto = '';
  const ORDENES_OT = {
    numero: ['N° de OT, más nueva primero', 'numero.desc'],
    antigua: ['Ingreso: más antigua primero', 'fecha_ingreso.asc,hora_ingreso.asc.nullsfirst,numero.asc'],
    nueva: ['Ingreso: más nueva primero', 'fecha_ingreso.desc,hora_ingreso.desc.nullslast,numero.desc']
  };
  let ordenOTs = 'numero';
  try { const o = localStorage.getItem('mde-ots-orden'); if (ORDENES_OT[o]) ordenOTs = o; } catch (e) { /* sin almacenamiento */ }
  ruta(/^#\/ots$/, async main => {
    const params = { select: 'id,numero,estado,fecha_ingreso,tipo,km,unidad:unidades(dominio,interno),cliente:clientes(nombre),tareas:tareas_ot(estado),pausas:pausas_ot(motivo,fin)',
                     order: ORDENES_OT[ordenOTs] ? ORDENES_OT[ordenOTs][1] : 'numero.desc' };
    if (filtroEstado === 'activas') params.estado = 'not.in.(CERRADA,PRUEBA)';
    else if (filtroEstado !== 'todas') params.estado = 'eq.' + filtroEstado;   // un estado puntual: aparecen todas las OT de ese estado
    else params.limit = 1000;
    const ots = await Api.select('ordenes_trabajo', params);
    main.innerHTML = `
      <div class="encabezado"><div><h1>Órdenes de trabajo</h1><div class="sub" id="cuenta"></div></div>
        <div class="acciones">${esOficina() ? '<a class="btn btn-primario" href="#/ot-nueva">Nueva OT</a>' : ''}</div></div>
      <div class="fila-campos">
        <div class="campo"><label for="f-estado">Estado</label><select id="f-estado">
          <option value="activas">Activas (sin cerradas)</option><option value="todas">Todas</option>
          ${ESTADOS_OT.map(e => `<option value="${esc(e)}">${esc(e)}</option>`).join('')}</select></div>
        <div class="campo"><label for="f-texto">Buscar</label>
          <input id="f-texto" type="search" placeholder="N° de OT, cliente, dominio o INT" value="${esc(filtroTexto)}"></div>
        <div class="campo"><label for="f-orden">Ordenar</label><select id="f-orden">
          ${Object.entries(ORDENES_OT).map(([k, [t]]) => `<option value="${k}" ${k === ordenOTs ? 'selected' : ''}>${esc(t)}</option>`).join('')}</select></div>
      </div>
      <div class="tabla-caja"><table><thead><tr><th>N° OT</th><th>Ingreso</th><th>Cliente</th><th>Dominio · INT</th><th>Tipo</th><th>Estado</th><th>Tareas hechas</th></tr></thead>
        <tbody id="tbody"></tbody></table></div>`;
    document.getElementById('f-estado').value = filtroEstado;
    const pintar = () => {
      const q = filtroTexto.trim().toUpperCase();
      const lista = ots.filter(o => !q || [nroOT(o.numero), String(o.numero), o.cliente && o.cliente.nombre,
        o.unidad && o.unidad.dominio, o.unidad && o.unidad.interno].some(v => String(v || '').toUpperCase().includes(q)));
      document.getElementById('cuenta').textContent = `${lista.length} OT`;
      document.getElementById('tbody').innerHTML = lista.length ? lista.map(o => {
        const tot = (o.tareas || []).length, hechas = (o.tareas || []).filter(t => t.estado === 'HECHA').length;
        return `<tr class="clic" data-ot="${o.id}"><td><b>${esc(nroOT(o.numero))}</b></td><td>${fecha(o.fecha_ingreso)}</td>
          <td>${esc(o.cliente ? o.cliente.nombre : '')}</td><td>${esc(o.unidad ? o.unidad.dominio : '')}${o.unidad && o.unidad.interno ? ' · ' + esc(o.unidad.interno) : ''}</td>
          <td>${esc(o.tipo)}</td><td>${chipEstadoOT(o.estado)} ${chipPausa(pausaAbierta(o))}</td><td>${hechas}/${tot}</td></tr>`;
      }).join('') : '<tr><td colspan="7" class="vacio">No hay OT para mostrar.</td></tr>';
    };
    pintar();
    document.getElementById('f-estado').addEventListener('change', ev => { filtroEstado = ev.target.value; navegar(); });
    document.getElementById('f-orden').addEventListener('change', ev => {
      ordenOTs = ev.target.value;
      try { localStorage.setItem('mde-ots-orden', ordenOTs); } catch (e) { /* sin almacenamiento */ }
      navegar();
    });
    document.getElementById('f-texto').addEventListener('input', ev => { filtroTexto = ev.target.value; pintar(); });
    on(main, 'click', 'tr[data-ot]', (ev, tr) => ir('#/ot/' + tr.dataset.ot));
  }, ['OFICINA', 'ADMINISTRADOR', 'DEPOSITO']);

  // Texto del error, o '' si la fecha de ingreso sirve.
  const errorFechaIngreso = f => !f ? 'La fecha de ingreso no puede quedar vacía'
    : f > hoyISO() ? 'La fecha de ingreso no puede ser posterior a hoy'
    : f < '2000-01-01' ? 'Revisá el año de la fecha de ingreso' : '';

  // ---------------- Nueva OT ----------------
  ruta(/^#\/ot-nueva$/, async main => {
    const clientes = await Api.select('clientes', { select: 'id,nombre', order: 'nombre' });
    const s = { unidad: null, tipo: '', tareas: [], repuestos: [], pedidos: [] };

    main.innerHTML = `
      <div class="encabezado"><div><h1>Nueva orden de trabajo</h1><div class="sub">El número se asigna solo al guardar.</div></div></div>
      <div class="dos-col">
        <div class="principal">
          <section class="tarjeta"><h2>Vehículo</h2>
            <div class="fila-campos">
              <div class="campo"><label for="n-unidad" class="obligatorio">Dominio</label><input id="n-unidad" placeholder="Escribí dominio, INT o chasis"></div>
              <div class="campo"><label for="n-cliente">Cliente</label><select id="n-cliente">
                <option value="">Todos los clientes</option>${clientes.map(c => `<option value="${c.id}">${esc(c.nombre)}</option>`).join('')}</select></div>
            </div>
            <div id="n-datos-unidad" class="datos" style="margin-bottom:12px"></div>
            <div class="nota" style="margin-bottom:12px">Al elegir la unidad se completa el cliente. Si elegís primero el cliente, el buscador muestra solo sus unidades. ¿La unidad no está? Cargala en <a href="#/clientes">Clientes y unidades</a>.</div>
            <div class="fila-campos">
              <div class="campo"><label for="n-tipo" class="obligatorio">Tipo de unidad</label><select id="n-tipo">
                <option value="">Elegí…</option>${TIPOS.map(t => `<option>${t}</option>`).join('')}</select></div>
              <div class="campo"><label for="n-km" class="obligatorio">KM</label><input id="n-km" inputmode="numeric" autocomplete="off"></div>
            </div>
            <div class="fila-campos">
              <div class="campo"><label for="n-fecha" class="obligatorio">Fecha de ingreso</label><input id="n-fecha" type="date" value="${hoyISO()}" max="${hoyISO()}">
                <div class="nota">Viene con la fecha de hoy. Si el vehículo entró antes, elegí ese día.</div></div>
              <div class="campo"><label for="n-hora">Hora de ingreso</label><input id="n-hora" type="time" value="${horaActual()}"></div>
            </div>
            <div class="fila-campos">
              <div class="campo"><label for="n-presupuesto">Presupuesto</label><input id="n-presupuesto"></div>
              <div class="campo"><label for="n-otcliente">OT del cliente</label><input id="n-otcliente"></div>
            </div>
            <div class="campo"><label for="n-obs">Observaciones</label><textarea id="n-obs"></textarea></div>
          </section>
          <section class="tarjeta"><h2>Trabajos y servicios</h2>
            <form id="f-tarea" style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:8px">
              <input id="n-buscar-tarea" list="dl-tareas" placeholder="Elegí primero el tipo de unidad" autocomplete="off" disabled style="flex:3 1 260px">
              <datalist id="dl-tareas"></datalist>
              <input id="n-tarea-cant" value="1" inputmode="decimal" aria-label="Cantidad" title="Cantidad" style="flex:0 0 80px;text-align:center">
              <button class="btn" type="submit">Agregar</button></form>
            <div class="nota" style="margin-bottom:10px">Buscá por nombre en el tempario. Si no está, se agrega como tarea a mano. La cantidad multiplica las horas (ej. 2 lados).</div>
            <div class="tabla-caja"><table><thead><tr><th>#</th><th>Tarea</th><th class="num">Cant.</th><th class="num">Hs c/u</th><th class="num">Hs total</th><th></th></tr></thead><tbody id="n-tareas"></tbody></table></div>
          </section>
          <section class="tarjeta"><h2>Repuestos <span class="nota">(opcional; los mecánicos también los cargan)</span></h2>
            <form id="f-rep" style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:10px">
              <input id="n-rep-cod" placeholder="Código o descripción" style="flex:2 1 220px">
              <input id="n-rep-cant" placeholder="Cantidad" inputmode="decimal" style="flex:0 1 110px" autocomplete="off">
              <button class="btn" type="submit">Agregar</button></form>
            <div class="tabla-caja"><table><thead><tr><th>Código</th><th>Repuesto</th><th class="num">Cantidad</th><th class="num">Stock</th><th></th></tr></thead><tbody id="n-reps"></tbody></table></div>
          </section>
        </div>
        <div class="secundaria">
          <section class="tarjeta">
            <h2>Resumen</h2>
            <div class="datos" id="n-resumen"></div>
            <div class="error-box oculto" id="n-error"></div>
            <button class="btn btn-primario btn-grande" id="n-guardar" style="margin-top:12px">Guardar OT</button>
            <div class="nota" style="margin-top:8px">Obligatorio: dominio, tipo, KM, fecha de ingreso y al menos un trabajo o repuesto.</div>
          </section>
        </div>
      </div>`;

    const $ = id => document.getElementById(id);
    // Si se elige otro día, la hora de ahora no sirve: queda vacía para escribir la real (es opcional).
    let horaAMano = false;
    abrirCalendario($('n-fecha'));
    $('n-hora').addEventListener('input', () => { horaAMano = true; });
    $('n-fecha').addEventListener('change', () => { if (!horaAMano) $('n-hora').value = $('n-fecha').value === hoyISO() ? horaActual() : ''; });
    const pintarResumen = () => {
      const horas = s.tareas.reduce((a, t) => a + Number(t.horas || 0) * Number(t.cantidad || 1), 0);
      $('n-resumen').innerHTML = `
        <div class="dato"><div class="et">Trabajos</div><div class="va">${s.tareas.length}</div></div>
        <div class="dato"><div class="et">Total horas</div><div class="va">${num(horas)} h</div></div>
        <div class="dato"><div class="et">Repuestos</div><div class="va">${s.repuestos.length}</div></div>
        ${s.pedidos.length ? `<div class="dato"><div class="et">A pedir a Depósito</div><div class="va">${s.pedidos.length}</div></div>` : ''}`;
    };
    const pintarTareas = () => {
      $('n-tareas').innerHTML = s.tareas.length ? s.tareas.map((t, i) => `<tr><td>${i + 1}</td>
        <td>${esc(t.descripcion)}${t.categoria ? `<div class="nota">${esc(t.categoria)}</div>` : '<div class="nota">A mano</div>'}</td>
        <td class="num"><input class="cant-input" data-cant-t="${i}" value="${String(t.cantidad).replace('.', ',')}" inputmode="decimal" aria-label="Cantidad de ${esc(t.descripcion)}"></td>
        <td class="num">${num(t.horas)}</td><td class="num" data-total-t="${i}">${num(t.horas * t.cantidad)}</td>
        <td><button class="btn-texto" data-quitar-t="${i}">Quitar</button></td></tr>`).join('')
        : '<tr><td colspan="6" class="vacio">Sin trabajos todavía.</td></tr>';
      pintarResumen();
    };
    const pintarReps = () => {
      $('n-reps').innerHTML = s.repuestos.length || s.pedidos.length ? s.repuestos.map((r, i) => `<tr><td>${esc(r.codigo)}</td><td>${esc(r.descripcion)}</td>
        <td class="num">${num(r.cantidad)}</td><td class="num">${num(r.disponible)}</td><td><button class="btn-texto" data-quitar-r="${i}">Quitar</button></td></tr>`).join('')
        + s.pedidos.map((r, i) => `<tr><td>${esc(r.codigo)}</td><td>${esc(r.descripcion)}<div><span class="chip ambar">A pedir a Depósito</span>${r.nota ? ` <span class="nota">${esc(r.nota)}</span>` : ''}</div></td>
        <td class="num">${num(r.cantidad)}</td><td class="num">—</td><td><button class="btn-texto" data-quitar-p="${i}">Quitar</button></td></tr>`).join('')
        : '<tr><td colspan="5" class="vacio">Sin repuestos.</td></tr>';
      pintarResumen();
    };
    const cargarTempario = async () => {
      const inp = $('n-buscar-tarea');
      if (!s.tipo) { inp.disabled = true; inp.placeholder = 'Elegí primero el tipo de unidad'; $('dl-tareas').innerHTML = ''; return; }
      const lista = await tempario(s.tipo);
      $('dl-tareas').innerHTML = lista.map(x => `<option value="${esc(claveTarea(x))}">${num(x.horas)} h</option>`).join('');
      inp.disabled = false; inp.placeholder = `Buscar en tempario de unidad ${s.tipo.toLowerCase()}`;
    };
    pintarTareas(); pintarReps();

    const elegirUnidad = async u => {
      s.unidad = u;
      $('n-unidad').value = u ? u.dominio : '';
      if (u) $('n-cliente').value = String(u.cliente_id);
      $('n-datos-unidad').innerHTML = u ? `
        <div class="dato"><div class="et">Cliente</div><div class="va">${esc(u.cliente ? u.cliente.nombre : '—')}</div></div>
        <div class="dato"><div class="et">INT</div><div class="va">${esc(u.interno || '—')}</div></div>
        <div class="dato"><div class="et">Chasis</div><div class="va">${esc(u.chasis || '—')}</div></div>
        <div class="dato"><div class="et">Marca y modelo</div><div class="va">${esc([u.marca && u.marca.nombre, u.modelo && u.modelo.nombre].filter(Boolean).join(' ') || '—')}</div></div>` : '';
      if (u && u.tipo && !s.tareas.some(t => t.tempario_id)) { $('n-tipo').value = u.tipo; s.tipo = u.tipo; await cargarTempario(); }
    };
    const bUnidad = autocompletarUnidad($('n-unidad'), {
      clienteId: () => $('n-cliente').value,
      alElegir: u => { elegirUnidad(u); $('n-km').focus(); },
      alEscribir: () => { if (s.unidad) { s.unidad = null; $('n-datos-unidad').innerHTML = ''; } }
    });
    $('n-cliente').addEventListener('change', ev => {
      bUnidad.olvidar();
      if (s.unidad && String(s.unidad.cliente_id) !== ev.target.value) { elegirUnidad(null); }
    });
    $('n-tipo').addEventListener('change', async ev => {
      if (s.tareas.some(t => t.tempario_id) && ev.target.value !== s.tipo) {
        const ok = await confirmar('Cambiar el tipo de unidad quita las tareas del tempario ya agregadas. ¿Seguir?');
        if (!ok) { ev.target.value = s.tipo; return; }
        s.tareas = s.tareas.filter(t => !t.tempario_id); pintarTareas();
      }
      s.tipo = ev.target.value; await cargarTempario();
    });
    $('f-tarea').addEventListener('submit', async ev => {
      ev.preventDefault();
      const texto = $('n-buscar-tarea').value.trim();
      const cant = parseNum($('n-tarea-cant').value);
      if (!texto) return;
      if (!(cant > 0)) return toast('La cantidad tiene que ser mayor a cero', 'error');
      const x = buscarEnTempario(await tempario(s.tipo), texto);
      if (x) s.tareas.push({ tempario_id: x.id, descripcion: x.tarea, horas: Number(x.horas), cantidad: cant, categoria: x.categoria ? x.categoria.nombre : '' });
      else { const m = await pedirTareaAMano(texto); if (!m) return; s.tareas.push(Object.assign(m, { cantidad: cant })); }
      $('n-buscar-tarea').value = ''; $('n-tarea-cant').value = '1'; pintarTareas(); $('n-buscar-tarea').focus();
    });
    on(main, 'input', '[data-cant-t]', (ev, inp) => {
      const i = Number(inp.dataset.cantT), c = parseNum(inp.value);
      if (c > 0) { s.tareas[i].cantidad = c; main.querySelector(`[data-total-t="${i}"]`).textContent = num(s.tareas[i].horas * c); pintarResumen(); }
    });
    let repElegido = null;
    autocompletarRepuesto($('n-rep-cod'), { alElegir: r => { repElegido = r; $('n-rep-cant').focus(); },
                                           alEscribir: () => { repElegido = null; } });
    $('f-rep').addEventListener('submit', async ev => {
      ev.preventDefault();
      const cod = $('n-rep-cod').value.trim(), cant = parseNum($('n-rep-cant').value);
      if (!cod) return;
      if (!(cant > 0)) return toast('Indicá una cantidad mayor a cero', 'error');
      try {
        const r = repElegido || (await Api.rpc('consultar_stock', { p_codigo: cod }))[0];
        if (!r) return toast('No existe un repuesto con ese código: elegilo de la lista', 'error');
        const yaPedido = s.repuestos.filter(x => x.codigo === r.codigo).reduce((a, x) => a + x.cantidad, 0);
        const libre = Number(r.disponible) - yaPedido;
        if (cant > libre) {
          // No alcanza: se carga lo que hay (si quiere) y el resto se le pide a Depósito al guardar.
          const d = await decidirFaltante({ descripcion: r.descripcion, codigo: r.codigo, cantidad: cant, disponible: libre, alGuardar: true });
          if (!d) return;
          if (d.cargar > 0) s.repuestos.push({ codigo: r.codigo, descripcion: r.descripcion, cantidad: d.cargar, disponible: Number(r.disponible) });
          s.pedidos.push({ codigo: r.codigo, descripcion: r.descripcion, cantidad: d.pedir, nota: d.nota });
        } else {
          s.repuestos.push({ codigo: r.codigo, descripcion: r.descripcion, cantidad: cant, disponible: Number(r.disponible) });
        }
        repElegido = null; $('n-rep-cod').value = ''; $('n-rep-cant').value = ''; pintarReps(); $('n-rep-cod').focus();
      } catch (e) { toast(errMsg(e), 'error'); }
    });
    on(main, 'click', '[data-quitar-t]', (ev, b) => { s.tareas.splice(Number(b.dataset.quitarT), 1); pintarTareas(); });
    on(main, 'click', '[data-quitar-r]', (ev, b) => { s.repuestos.splice(Number(b.dataset.quitarR), 1); pintarReps(); });
    on(main, 'click', '[data-quitar-p]', (ev, b) => { s.pedidos.splice(Number(b.dataset.quitarP), 1); pintarReps(); });
    $('n-guardar').addEventListener('click', async ev => {
      const err = $('n-error');
      const falta = [];
      if (!s.unidad && $('n-unidad').value.trim()) {
        const u = await unidadExacta($('n-unidad').value, $('n-cliente').value).catch(() => null);
        if (u) await elegirUnidad(u);
      }
      if (!s.unidad) falta.push('dominio (elegilo de la lista)');
      if (!$('n-tipo').value) falta.push('tipo de unidad');
      const km = parseInt(String($('n-km').value).replace(/\D/g, ''), 10);
      if (isNaN(km)) falta.push('KM');
      const fIngreso = $('n-fecha').value;
      if (!fIngreso) falta.push('fecha de ingreso');
      if (!s.tareas.length && !s.repuestos.length) falta.push('al menos un trabajo o repuesto cargado');
      if (falta.length) { err.textContent = 'Falta: ' + falta.join(', ') + '.'; err.classList.remove('oculto'); return; }
      const errFecha = errorFechaIngreso(fIngreso);
      if (errFecha) { err.textContent = errFecha + '.'; err.classList.remove('oculto'); return; }
      err.classList.add('oculto');
      ev.target.disabled = true; ev.target.textContent = 'Guardando…';
      try {
        const id = await Api.rpc('crear_ot', {
          p_unidad_id: s.unidad.id, p_km: km, p_tipo: $('n-tipo').value,
          p_tareas: s.tareas.map(t => t.tempario_id ? { tempario_id: t.tempario_id, cantidad: t.cantidad }
                                                    : { descripcion: t.descripcion, horas: t.horas, cantidad: t.cantidad }),
          p_repuestos: s.repuestos.map(r => ({ codigo: r.codigo, cantidad: r.cantidad })),
          p_observaciones: $('n-obs').value.trim() || null, p_presupuesto: $('n-presupuesto').value.trim() || null,
          p_ot_cliente: $('n-otcliente').value.trim() || null, p_hora_ingreso: $('n-hora').value || null,
          p_fecha_ingreso: fIngreso
        });
        let fallos = 0;
        for (const p of s.pedidos) {
          try { await pedirADeposito(id, p.codigo, p.cantidad, null, p.nota); } catch (e2) { fallos++; }
        }
        if (fallos) toast(`OT guardada, pero ${fallos} pedido${fallos === 1 ? '' : 's'} a Depósito no se pudo enviar: pedilo desde la OT.`, 'error');
        else toast(s.pedidos.length ? `OT guardada. Se pidieron ${s.pedidos.length} repuesto${s.pedidos.length === 1 ? '' : 's'} a Depósito.` : 'OT guardada');
        ir('#/ot/' + id);
      } catch (e) {
        err.textContent = errMsg(e); err.classList.remove('oculto');
        ev.target.disabled = false; ev.target.textContent = 'Guardar OT';
      }
    });
  }, ['OFICINA', 'ADMINISTRADOR']);

  // ---------------- Solicitudes de tareas: aprobar y rechazar ----------------
  async function aprobar(sol, listaMecanicos) {
    const opciones = [['', 'Sin asignar por ahora']].concat(listaMecanicos.map(m => [m.id, m.nombre]));
    const campos = [{ id: 'mec', label: 'Asignar a', tipo: 'select', opciones, valor: sol.mecanico ? sol.mecanico.id : '' }];
    if (!sol.tempario_id) campos.push({ id: 'horas', label: 'Horas por unidad (la tarea no está en el tempario)', inputmode: 'decimal', obligatorio: true });
    const v = await modal({ titulo: 'Aprobar solicitud', textoOk: 'Aprobar',
      html: `<p><b>${esc(sol.tarea_propuesta)}</b>${Number(sol.cantidad) !== 1 ? ' × ' + num(sol.cantidad) : ''}</p><p class="nota">Falla: ${esc(sol.falla)}</p>`, campos });
    if (!v) return false;
    let horas = null;
    if (!sol.tempario_id) {
      horas = parseNum(v.horas);
      if (!(horas >= 0)) { toast('Las horas no son válidas', 'error'); return false; }
    }
    try {
      const tareaId = await Api.rpc('aprobar_solicitud', { p_solicitud_id: sol.id, p_mecanicos: v.mec ? [v.mec] : null });
      if (horas != null) await Api.update('tareas_ot', { id: 'eq.' + tareaId }, { horas });
      toast('Solicitud aprobada: la tarea se agregó a la OT');
      return true;
    } catch (e) { toast(errMsg(e), 'error'); return false; }
  }
  async function rechazar(sol) {
    const v = await modal({ titulo: 'Rechazar solicitud', textoOk: 'Rechazar', peligro: true,
      html: `<p><b>${esc(sol.tarea_propuesta)}</b></p>`,
      campos: [{ id: 'motivo', label: 'Motivo (le llega al mecánico)', tipo: 'textarea', obligatorio: true }] });
    if (!v) return false;
    try { await Api.rpc('rechazar_solicitud', { p_solicitud_id: sol.id, p_motivo: v.motivo.trim() }); toast('Solicitud rechazada'); return true; }
    catch (e) { toast(errMsg(e), 'error'); return false; }
  }
  const selSolicitud = 'id,falla,tarea_propuesta,cantidad,tempario_id,estado,motivo_rechazo,creado_en,resuelta_en,' +
                       'ot:ordenes_trabajo(id,numero,unidad:unidades(dominio)),mecanico:usuarios!solicitudes_mecanico_id_fkey(id,nombre:nombre_visible)';
  const selSolicitudOT = 'id,unidad_texto,km,tipo,tareas,repuestos,observaciones,estado,motivo_rechazo,creado_en,resuelta_en,' +
                         'unidad:unidades(id,dominio,interno,cliente:clientes(nombre)),ot:ordenes_trabajo(id,numero),' +
                         'mecanico:usuarios!solicitudes_de_ot_mecanico_id_fkey(id,nombre:nombre_visible)';

  // Pedido de un mecánico para hacer una tarea sin asignar: aprobar (queda asignada) o rechazar con motivo.
  async function resolverPedidoTarea(id, aprobar, quien, que) {
    let motivo = null;
    if (!aprobar) {
      const v = await modal({ titulo: 'Rechazar pedido de tarea', textoOk: 'Rechazar', peligro: true,
        html: `<p><b>${esc(quien)}</b> pidió hacer "${esc(que)}".</p>`,
        campos: [{ id: 'motivo', label: 'Motivo (le llega al mecánico)', tipo: 'textarea', obligatorio: true }] });
      if (!v) return false;
      motivo = v.motivo.trim();
    }
    try {
      await Api.rpc('resolver_pedido_tarea', { p_id: Number(id), p_aprobar: aprobar, p_motivo: motivo });
      toast(aprobar ? `Tarea asignada a ${quien}` : 'Pedido rechazado');
      return true;
    } catch (e) { toast(errMsg(e), 'error'); return false; }
  }
  const selPedidoTarea = 'id,descripcion,ot_id,ot_numero,dominio,creado_en,mecanico:usuarios!pedidos_tarea_mecanico_id_fkey(nombre:nombre_visible)';

  ruta(/^#\/solicitudes$/, async main => {
    const [pend, resueltas, mecs, pedidosOT, pedTareas] = await Promise.all([
      Api.select('solicitudes', { select: selSolicitud, estado: 'eq.PENDIENTE', order: 'creado_en' }),
      Api.select('solicitudes', { select: selSolicitud, estado: 'neq.PENDIENTE', order: 'resuelta_en.desc', limit: 30 }),
      mecanicos(),
      esAdmin() ? Api.select('solicitudes_de_ot', { select: selSolicitudOT, order: 'creado_en.desc', limit: 30 }) : Promise.resolve([]),
      Api.select('pedidos_tarea', { select: selPedidoTarea, estado: 'eq.PENDIENTE', order: 'creado_en' })
    ]);
    const otPend = pedidosOT.filter(s => s.estado === 'PENDIENTE');
    const otResueltas = pedidosOT.filter(s => s.estado !== 'PENDIENTE').slice(0, 10);
    main.innerHTML = `
      <div class="encabezado"><div><h1>Solicitudes</h1>
        <div class="sub">${esAdmin() ? `${otPend.length} pedidos de OT, ` : ''}${pedTareas.length} pedidos de tarea y ${pend.length} tareas nuevas pendientes</div></div>
        <div class="acciones"><a class="btn" href="#/solicitudes/imprimir">Imprimir / PDF</a></div></div>
      <h2 style="margin:0 0 10px">Mecánicos que piden una tarea</h2>
      <div class="lista-tareas" style="margin-bottom:20px">${pedTareas.length ? pedTareas.map(p => `
        <div class="tarea-card">
          <div class="linea1"><span><a href="#/ot/${p.ot_id}">${esc(nroOT(p.ot_numero))}</a> · ${esc(p.dominio || '')} · ${fechaHora(p.creado_en)}</span><span class="chip ambar">Para revisar</span></div>
          <div class="titulo">${esc(p.descripcion)}</div>
          <div class="linea3">La pide <b>${esc(p.mecanico ? p.mecanico.nombre : '')}</b>. Si la aprobás, queda asignada a él.</div>
          <div class="acciones" style="margin-top:6px"><button class="btn btn-verde" data-asignar-pt="${p.id}">Aprobar y asignar</button>
            <button class="btn btn-peligro" data-rechazar-pt="${p.id}">Rechazar</button></div>
        </div>`).join('') : '<div class="tarjeta vacio">No hay pedidos de tareas.</div>'}</div>
      ${esAdmin() ? `<h2 style="margin:0 0 10px">Pedidos de OT nueva</h2>
        <div class="lista-tareas" style="margin-bottom:20px">${otPend.length ? otPend.map(s => `
          <a class="tarea-card" href="#/solicitud-ot/${s.id}">
            <div class="linea1"><span>${esc(s.mecanico ? s.mecanico.nombre : '')} · ${fechaHora(s.creado_en)}</span><span class="chip ambar">Para revisar</span></div>
            <div class="titulo">${esc(s.unidad ? s.unidad.dominio + ' · ' + (s.unidad.cliente ? s.unidad.cliente.nombre : '') : s.unidad_texto)}</div>
            <div class="linea3">${esc(s.tipo)} · KM ${num(s.km, 0)} · ${s.tareas.length} trabajos · ${s.repuestos.length} repuestos</div>
          </a>`).join('') : '<div class="tarjeta vacio">No hay pedidos de OT para revisar.</div>'}</div>` : ''}
      <h2 style="margin:0 0 10px">Tareas pedidas en OT abiertas</h2>
      <div class="lista-tareas">${pend.length ? pend.map((s, i) => `
        <div class="tarea-card">
          <div class="linea1"><span><a href="#/ot/${s.ot.id}">${esc(nroOT(s.ot.numero))}</a> · ${esc(s.ot.unidad ? s.ot.unidad.dominio : '')} · ${esc(s.mecanico ? s.mecanico.nombre : '')} · ${fechaHora(s.creado_en)}</span></div>
          <div class="titulo">${esc(s.tarea_propuesta)}${Number(s.cantidad) !== 1 ? ' × ' + num(s.cantidad) : ''}</div>
          <div class="linea3">Falla: ${esc(s.falla)}</div>
          <div class="acciones" style="margin-top:6px"><button class="btn btn-verde" data-aprobar="${i}">Aprobar</button>
            <button class="btn btn-peligro" data-rechazar="${i}">Rechazar</button></div>
        </div>`).join('') : '<div class="tarjeta vacio">No hay tareas pendientes.</div>'}</div>
      <h2 style="margin:24px 0 10px">Resueltas recientemente</h2>
      <div class="tabla-caja"><table><thead><tr><th>Qué</th><th>Mecánico</th><th>Detalle</th><th>Resultado</th></tr></thead><tbody>
        ${otResueltas.map(s => `<tr><td>Pedido de OT</td><td>${esc(s.mecanico ? s.mecanico.nombre : '')}</td>
          <td>${esc(s.unidad ? s.unidad.dominio : s.unidad_texto)}</td><td>${s.estado === 'APROBADA'
            ? `<span class="chip verde">Aceptada</span> ${s.ot ? `<a href="#/ot/${s.ot.id}">${esc(nroOT(s.ot.numero))}</a>` : ''}`
            : `<span class="chip rojo">Rechazada</span> <span class="nota">${esc(s.motivo_rechazo)}</span>`}</td></tr>`).join('')}
        ${resueltas.map(s => `<tr><td>Tarea en ${esc(nroOT(s.ot.numero))}</td><td>${esc(s.mecanico ? s.mecanico.nombre : '')}</td>
          <td>${esc(s.tarea_propuesta)}</td><td>${s.estado === 'APROBADA' ? '<span class="chip verde">Aprobada</span>' :
          `<span class="chip rojo">Rechazada</span> <span class="nota">${esc(s.motivo_rechazo)}</span>`}</td></tr>`).join('')}
        ${!resueltas.length && !otResueltas.length ? '<tr><td colspan="4" class="vacio">Sin solicitudes resueltas.</td></tr>' : ''}</tbody></table></div>`;
    on(main, 'click', '[data-aprobar]', async (ev, b) => { if (await aprobar(pend[Number(b.dataset.aprobar)], mecs)) navegar(); });
    on(main, 'click', '[data-rechazar]', async (ev, b) => { if (await rechazar(pend[Number(b.dataset.rechazar)])) navegar(); });
    const pt = id => pedTareas.find(x => String(x.id) === id) || {};
    on(main, 'click', '[data-asignar-pt]', async (ev, b) => {
      const p = pt(b.dataset.asignarPt);
      if (await resolverPedidoTarea(p.id, true, p.mecanico ? p.mecanico.nombre : '', p.descripcion)) navegar();
    });
    on(main, 'click', '[data-rechazar-pt]', async (ev, b) => {
      const p = pt(b.dataset.rechazarPt);
      if (await resolverPedidoTarea(p.id, false, p.mecanico ? p.mecanico.nombre : '', p.descripcion)) navegar();
    });
  }, ['OFICINA', 'ADMINISTRADOR']);

  // ---------------- Revisar un pedido de OT del mecánico (Administrador) ----------------
  // ---------------- Solicitudes: versión para imprimir ----------------
  let impResueltas = false;
  ruta(/^#\/solicitudes\/imprimir$/, async main => {
    const estilo = document.createElement('style');
    estilo.textContent = '@media print { @page { size: A4 portrait; margin: 10mm; } }';
    document.head.appendChild(estilo);
    st.limpiar.push(() => estilo.remove());
    const [pend, resueltas, pedidosOT, pedTareas] = await Promise.all([
      Api.select('solicitudes', { select: selSolicitud, estado: 'eq.PENDIENTE', order: 'creado_en' }),
      impResueltas ? Api.select('solicitudes', { select: selSolicitud, estado: 'neq.PENDIENTE', order: 'resuelta_en.desc', limit: 30 }) : Promise.resolve([]),
      esAdmin() ? Api.select('solicitudes_de_ot', { select: selSolicitudOT, order: 'creado_en.desc', limit: 30 }) : Promise.resolve([]),
      Api.select('pedidos_tarea', { select: selPedidoTarea, estado: 'eq.PENDIENTE', order: 'creado_en' })
    ]);
    const otPend = pedidosOT.filter(s => s.estado === 'PENDIENTE');
    const otResueltas = impResueltas ? pedidosOT.filter(s => s.estado !== 'PENDIENTE').slice(0, 10) : [];
    const ahora = new Date().toLocaleString('es-AR', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
    const quien = m => esc(m ? m.nombre : '');
    const seccion = (titulo, cabeza, filas, vacio) => `<section class="tarjeta"><h2>${titulo} (${filas.length})</h2>
      ${filas.length ? `<div class="tabla-caja informe-tabla"><table><thead><tr>${cabeza.map(c => `<th>${c}</th>`).join('')}</tr></thead>
        <tbody>${filas.join('')}</tbody></table></div>` : `<div class="nota">${vacio}</div>`}</section>`;

    main.innerHTML = `
      <div class="acciones no-imprimir" style="margin-bottom:12px;align-items:center">
        <a class="btn" href="#/solicitudes">${ICONOS.atras} Volver a Solicitudes</a>
        <button class="btn btn-primario" data-accion="imprimir">Imprimir / Guardar PDF</button>
        <label class="check"><input type="checkbox" id="i-resueltas" ${impResueltas ? 'checked' : ''}> Incluir las resueltas recientes</label>
      </div>
      <div class="informe">
        <div class="informe-cabecera">
          <div><div class="informe-empresa">MDE Electromecánica</div><h1>Solicitudes pendientes</h1></div>
          <div class="informe-emitido">Emitido el ${esc(ahora)} por ${esc(st.nombre)}</div></div>
        ${seccion('Mecánicos que piden una tarea', ['Fecha', 'OT', 'Dominio', 'Tarea', 'Mecánico', 'Firma / resolución'],
          pedTareas.map(p => `<tr><td style="white-space:nowrap">${fechaHora(p.creado_en)}</td><td style="white-space:nowrap">${esc(nroOT(p.ot_numero))}</td>
            <td>${esc(p.dominio || '')}</td><td>${esc(p.descripcion)}</td><td>${quien(p.mecanico)}</td><td style="min-width:30mm"></td></tr>`),
          'No hay pedidos de tareas.')}
        ${esAdmin() ? seccion('Pedidos de OT nueva', ['Fecha', 'Mecánico', 'Unidad', 'Tipo · KM', 'Trabajos', 'Repuestos', 'Observaciones'],
          otPend.map(s => `<tr><td style="white-space:nowrap">${fechaHora(s.creado_en)}</td><td>${quien(s.mecanico)}</td>
            <td>${esc(s.unidad ? s.unidad.dominio + (s.unidad.interno ? ' · INT ' + s.unidad.interno : '') : s.unidad_texto || '')}
              ${s.unidad && s.unidad.cliente ? `<div class="nota">${esc(s.unidad.cliente.nombre)}</div>` : ''}</td>
            <td>${esc(s.tipo || '')}<div class="nota">KM ${num(s.km, 0)}</div></td>
            <td>${(s.tareas || []).map(t => `<div>• ${esc(t.descripcion)}${Number(t.cantidad || 1) !== 1 ? ' × ' + num(t.cantidad) : ''}</div>`).join('') || '—'}</td>
            <td>${(s.repuestos || []).map(r => `<div>• ${esc(r.descripcion || '')}${r.codigo ? ` <span class="nota">(${esc(r.codigo)})</span>` : ''} × ${num(r.cantidad)}</div>`).join('') || '—'}</td>
            <td>${esc(s.observaciones || '')}</td></tr>`),
          'No hay pedidos de OT para revisar.') : ''}
        ${seccion('Tareas nuevas pedidas en OT abiertas', ['Fecha', 'OT', 'Dominio', 'Mecánico', 'Tarea', 'Falla', 'Firma / resolución'],
          pend.map(s => `<tr><td style="white-space:nowrap">${fechaHora(s.creado_en)}</td><td style="white-space:nowrap">${esc(nroOT(s.ot.numero))}</td>
            <td>${esc(s.ot.unidad ? s.ot.unidad.dominio : '')}</td><td>${quien(s.mecanico)}</td>
            <td>${esc(s.tarea_propuesta)}${Number(s.cantidad) !== 1 ? ' × ' + num(s.cantidad) : ''}</td><td>${esc(s.falla)}</td><td style="min-width:30mm"></td></tr>`),
          'No hay tareas pendientes.')}
        ${impResueltas ? seccion('Resueltas recientemente', ['Qué', 'Mecánico', 'Detalle', 'Resultado'],
          otResueltas.map(s => `<tr><td>Pedido de OT</td><td>${quien(s.mecanico)}</td><td>${esc(s.unidad ? s.unidad.dominio : s.unidad_texto)}</td>
            <td>${s.estado === 'APROBADA' ? 'Aceptada' + (s.ot ? ' · ' + esc(nroOT(s.ot.numero)) : '') : 'Rechazada: ' + esc(s.motivo_rechazo || '')}</td></tr>`)
          .concat(resueltas.map(s => `<tr><td>Tarea en ${esc(nroOT(s.ot.numero))}</td><td>${quien(s.mecanico)}</td><td>${esc(s.tarea_propuesta)}</td>
            <td>${s.estado === 'APROBADA' ? 'Aprobada' : 'Rechazada: ' + esc(s.motivo_rechazo || '')}</td></tr>`)),
          'Sin solicitudes resueltas.') : ''}
      </div>`;
    on(main, 'click', '[data-accion=imprimir]', () => window.print());
    on(main, 'change', '#i-resueltas', (ev, cb) => { impResueltas = cb.checked; navegar(); });
  }, ['OFICINA', 'ADMINISTRADOR']);

  ruta(/^#\/solicitud-ot\/(\d+)$/, async (main, id) => {
    const filas = await Api.select('solicitudes_de_ot', { select: selSolicitudOT, id: 'eq.' + id });
    const s = filas[0];
    if (!s) { main.innerHTML = '<div class="tarjeta">No se encontró el pedido.</div>'; return; }
    const pendiente = s.estado === 'PENDIENTE';
    const [stock] = await Promise.all([
      s.repuestos.length ? Api.select('stock_disponible', { select: 'codigo,disponible',
        codigo: 'in.(' + s.repuestos.map(r => '"' + String(r.codigo).replace(/"/g, '') + '"').join(',') + ')' }) : Promise.resolve([])
    ]);
    const disp = new Map(stock.map(x => [x.codigo, Number(x.disponible)]));
    const temp = pendiente ? await tempario(s.tipo) : [];
    const horasTemp = new Map(temp.map(x => [x.id, Number(x.horas)]));
    const dis = pendiente ? '' : 'disabled';

    main.innerHTML = `
      <a class="volver" href="#/solicitudes">${ICONOS.atras} Solicitudes</a>
      <div class="encabezado"><div><h1>Pedido de OT</h1>
        <div class="sub">De ${esc(s.mecanico ? s.mecanico.nombre : '')} · ${fechaHora(s.creado_en)} · las tareas quedan sin asignar al aceptarla</div></div>
        <div class="acciones">${pendiente ? '<span class="chip ambar">Para revisar</span>' : s.estado === 'APROBADA'
          ? `<span class="chip verde">Aceptada</span> ${s.ot ? `<a class="btn" href="#/ot/${s.ot.id}">Ver ${esc(nroOT(s.ot.numero))}</a>` : ''}`
          : `<span class="chip rojo">Rechazada</span>`}</div></div>
      ${s.estado === 'RECHAZADA' ? `<div class="error-box">Motivo: ${esc(s.motivo_rechazo)}</div>` : ''}
      <section class="tarjeta"><h2>Vehículo</h2>
        ${s.unidad ? `<div class="datos" style="margin-bottom:12px">
            <div class="dato"><div class="et">Cliente</div><div class="va">${esc(s.unidad.cliente ? s.unidad.cliente.nombre : '')}</div></div>
            <div class="dato"><div class="et">Dominio</div><div class="va">${esc(s.unidad.dominio)}</div></div>
            <div class="dato"><div class="et">INT</div><div class="va">${esc(s.unidad.interno || '—')}</div></div></div>`
          : `<div class="aviso-box">El mecánico escribió: <b>${esc(s.unidad_texto)}</b>. Elegí la unidad${pendiente ? '; si no está, cargala primero en <a href="#/clientes">Clientes y unidades</a>' : ''}.</div>
            ${pendiente ? `<div class="campo"><label for="r-unidad" class="obligatorio">Unidad</label>
              <input id="r-unidad" placeholder="Escribí dominio, INT o chasis"></div>
              <div id="r-datos-unidad" class="datos" style="margin-bottom:12px"></div>` : ''}`}
        <div class="fila-campos">
          <div class="campo"><label for="r-tipo">Tipo de unidad</label><select id="r-tipo" ${dis}>${TIPOS.map(t => `<option ${t === s.tipo ? 'selected' : ''}>${t}</option>`).join('')}</select></div>
          <div class="campo"><label for="r-km">KM</label><input id="r-km" inputmode="numeric" value="${esc(s.km)}" ${dis}></div>
        </div>
        <div class="campo"><label for="r-obs">Observaciones</label><textarea id="r-obs" ${dis}>${esc(s.observaciones || '')}</textarea></div>
      </section>
      <section class="tarjeta"><h2>Trabajos</h2>
        <div class="tabla-caja"><table><thead><tr><th>Incluir</th><th>Tarea</th><th class="num">Cant.</th><th class="num">Hs c/u</th></tr></thead><tbody>
          ${s.tareas.map((t, i) => `<tr><td><label class="check"><input type="checkbox" data-inc-t="${i}" checked ${dis} aria-label="Incluir ${esc(t.descripcion)}"></label></td>
            <td>${esc(t.descripcion)}<div class="nota">${t.tempario_id ? esc(t.categoria || 'Tempario') : 'A mano: poné las horas'}</div></td>
            <td class="num"><input class="cant-input" data-cant-t="${i}" value="${String(t.cantidad || 1).replace('.', ',')}" inputmode="decimal" ${dis} aria-label="Cantidad"></td>
            <td class="num"><input class="cant-input" data-horas-t="${i}" value="${t.tempario_id ? String(horasTemp.get(t.tempario_id) ?? t.horas ?? '').replace('.', ',') : (t.horas != null ? String(t.horas).replace('.', ',') : '')}"
              inputmode="decimal" ${dis} aria-label="Horas por unidad" placeholder="0"></td></tr>`).join('') || '<tr><td colspan="4" class="vacio">Sin trabajos.</td></tr>'}
        </tbody></table></div>
      </section>
      <section class="tarjeta"><h2>Repuestos</h2>
        <div class="tabla-caja"><table><thead><tr><th>Incluir</th><th>Código</th><th>Repuesto</th><th class="num">Cant.</th><th class="num">Stock hoy</th></tr></thead><tbody>
          ${s.repuestos.map((r, i) => `<tr><td><label class="check"><input type="checkbox" data-inc-r="${i}" checked ${dis} aria-label="Incluir ${esc(r.descripcion)}"></label></td>
            <td>${esc(r.codigo)}</td><td>${esc(r.descripcion)}</td>
            <td class="num"><input class="cant-input" data-cant-r="${i}" value="${String(r.cantidad).replace('.', ',')}" inputmode="decimal" ${dis} aria-label="Cantidad"></td>
            <td class="num" style="color:${(disp.get(r.codigo) || 0) >= Number(r.cantidad) ? 'var(--verde)' : 'var(--rojo)'};font-weight:600">${num(disp.get(r.codigo) || 0)}</td></tr>`).join('')
            || '<tr><td colspan="5" class="vacio">Sin repuestos.</td></tr>'}
        </tbody></table></div>
        ${pendiente && s.repuestos.length ? '<div class="nota" style="margin-top:6px">Al aceptar se descuenta el stock. Lo que no alcance se carga hasta donde haya y el resto se le pide a Depósito.</div>' : ''}
      </section>
      <div class="error-box oculto" id="r-error"></div>
      ${pendiente ? `<div class="acciones" style="justify-content:flex-end;margin-bottom:24px">
        <button class="btn btn-peligro" data-accion="rechazar">Rechazar</button>
        <button class="btn btn-verde" data-accion="aceptar">Aceptar y crear OT</button></div>` : ''}`;

    if (!pendiente) return;
    const err = document.getElementById('r-error');
    let unidadElegida = null;
    const mostrarUnidad = u => {
      unidadElegida = u;
      const caja = document.getElementById('r-datos-unidad');
      if (caja) caja.innerHTML = u ? `
        <div class="dato"><div class="et">Cliente</div><div class="va">${esc(u.cliente ? u.cliente.nombre : '—')}</div></div>
        <div class="dato"><div class="et">INT</div><div class="va">${esc(u.interno || '—')}</div></div>
        <div class="dato"><div class="et">Marca y modelo</div><div class="va">${esc([u.marca && u.marca.nombre, u.modelo && u.modelo.nombre].filter(Boolean).join(' ') || '—')}</div></div>` : '';
    };
    if (document.getElementById('r-unidad')) {
      autocompletarUnidad(document.getElementById('r-unidad'), {
        alElegir: u => { mostrarUnidad(u); if (u.tipo) document.getElementById('r-tipo').value = u.tipo; },
        alEscribir: () => { if (unidadElegida) mostrarUnidad(null); }
      });
    }
    const mostrar = m => { err.textContent = m; err.classList.remove('oculto'); };
    on(main, 'click', '[data-accion=rechazar]', async () => {
      const v = await modal({ titulo: 'Rechazar pedido de OT', textoOk: 'Rechazar', peligro: true,
        campos: [{ id: 'motivo', label: 'Motivo (le llega al mecánico)', tipo: 'textarea', obligatorio: true }] });
      if (!v) return;
      try { await Api.rpc('rechazar_solicitud_ot', { p_id: s.id, p_motivo: v.motivo.trim() }); toast('Pedido rechazado'); ir('#/solicitudes'); }
      catch (e) { toast(errMsg(e), 'error'); }
    });
    on(main, 'click', '[data-accion=aceptar]', async (ev, b) => {
      err.classList.add('oculto');
      const unidadInp = document.getElementById('r-unidad');
      if (unidadInp && !unidadElegida && unidadInp.value.trim()) {
        const u = await unidadExacta(unidadInp.value).catch(() => null);
        if (u) mostrarUnidad(u);
      }
      if (unidadInp && !unidadElegida) return mostrar('Elegí la unidad de la lista.');
      const km = parseInt(String(document.getElementById('r-km').value).replace(/\D/g, ''), 10);
      if (isNaN(km)) return mostrar('El KM no es válido.');
      const tareas = [];
      for (const [i, t] of s.tareas.entries()) {
        if (!main.querySelector(`[data-inc-t="${i}"]`).checked) continue;
        const cant = parseNum(main.querySelector(`[data-cant-t="${i}"]`).value);
        const hTxt = main.querySelector(`[data-horas-t="${i}"]`).value;
        const h = hTxt.trim() === '' ? 0 : parseNum(hTxt);
        if (!(cant > 0)) return mostrar(`Revisá la cantidad de "${t.descripcion}".`);
        if (!(h >= 0)) return mostrar(`Revisá las horas de "${t.descripcion}".`);
        tareas.push(t.tempario_id ? { tempario_id: t.tempario_id, horas: h, cantidad: cant } : { descripcion: t.descripcion, horas: h, cantidad: cant });
      }
      const repuestos = [], aPedir = [];
      const libre = new Map(disp);
      for (const [i, r] of s.repuestos.entries()) {
        if (!main.querySelector(`[data-inc-r="${i}"]`).checked) continue;
        const cant = parseNum(main.querySelector(`[data-cant-r="${i}"]`).value);
        if (!(cant > 0)) return mostrar(`Revisá la cantidad de ${r.codigo}.`);
        // Lo que hay se carga; lo que falta se le pide a Depósito.
        const hay = Math.max(0, libre.get(r.codigo) || 0);
        const carga = Math.min(cant, hay);
        if (carga > 0) { repuestos.push({ codigo: r.codigo, cantidad: carga }); libre.set(r.codigo, hay - carga); }
        if (cant > carga) aPedir.push({ codigo: r.codigo, cantidad: Math.round((cant - carga) * 100) / 100 });
      }
      if (!tareas.length && !repuestos.length && !aPedir.length) return mostrar('La OT necesita al menos un trabajo o un repuesto.');
      b.disabled = true;
      try {
        const otId = await Api.rpc('aprobar_solicitud_ot', {
          p_id: s.id, p_unidad_id: unidadInp ? unidadElegida.id : null, p_km: km,
          p_tipo: document.getElementById('r-tipo').value, p_tareas: tareas, p_repuestos: repuestos,
          p_observaciones: document.getElementById('r-obs').value.trim() || null });
        let fallos = 0;
        for (const p of aPedir) {
          try { await pedirADeposito(otId, p.codigo, p.cantidad, null, `Del pedido de OT de ${s.mecanico ? s.mecanico.nombre : 'un mecánico'}`); }
          catch (e2) { fallos++; }
        }
        toast(fallos ? `OT creada, pero ${fallos} pedido${fallos === 1 ? '' : 's'} a Depósito no se pudo enviar.`
                     : aPedir.length ? `OT creada. Se pidieron ${aPedir.length} repuesto${aPedir.length === 1 ? '' : 's'} a Depósito.` : 'OT creada. Asigná las tareas a los mecánicos.',
              fallos ? 'error' : undefined);
        ir('#/ot/' + otId);
      } catch (e) { mostrar(errMsg(e)); b.disabled = false; }
    });
  }, ['ADMINISTRADOR']);

  // ---------------- Registro de la OT (solo Administrador) ----------------
  const TIPO_REG = {
    'OT CREADA': ['OT creada', '', 'estados'], 'ESTADO': ['Estado', 'azul', 'estados'], 'INGRESO': ['Fecha de ingreso', '', 'estados'],
    'SALIDA': ['Finalización', '', 'estados'], 'PAUSA': ['Pausa', 'rojo', 'pausas'], 'TRABAJO': ['Trabajó', 'verde', 'trabajo'],
    'ASIGNACIÓN': ['Asignada', '', 'trabajo'], 'TAREA TERMINADA': ['Terminó', 'verde', 'trabajo'], 'TAREA SOLICITADA': ['Solicitó tarea', '', 'trabajo'],
    'PIDIÓ TAREA': ['Pidió tarea', '', 'trabajo'], 'REPUESTO CARGADO': ['Repuesto', 'ambar', 'repuestos'],
    'PAUSA TAREA': ['Pausó tarea', 'rojo', 'pausas'], 'PEDIDO MODIFICADO': ['Pedido modificado', 'ambar', 'repuestos'], 'PEDIDO ENTREGADO': ['Entregó parte', 'ambar', 'repuestos'], 'TAREA DESDE OFICINA': ['Oficina', 'azul', 'trabajo'],
    'REPUESTO ENTREGADO': ['Entregado', 'ambar', 'repuestos'], 'PEDIDO DE REPUESTO': ['Pedido a Depósito', 'ambar', 'repuestos'],
    'CUENTA CORRIENTE': ['Cuenta corriente', 'facturada', 'estados'] };
  const FILTROS_REG = [['todo', 'Todo'], ['pausas', 'Pausas'], ['estados', 'Estados'], ['trabajo', 'Mecánicos'], ['repuestos', 'Repuestos']];
  let filtroReg = 'todo';
  const fh = d => new Date(d).toLocaleString('es-AR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
  const soloHora = d => new Date(d).toLocaleTimeString('es-AR', { hour: '2-digit', minute: '2-digit' });
  const mismoDia = (a, b) => new Date(a).toDateString() === new Date(b).toDateString();
  const minutosEntre = (a, b) => ((b ? new Date(b) : new Date()) - new Date(a)) / 60000;
  function pintarRegistro(cont, eventos) {
    // Resumen: tiempo en pausa por motivo y tiempo trabajado por mecánico.
    const pausas = {}, trabajo = {};
    for (const e of eventos) {
      if (e.tipo === 'PAUSA') { const k = e.detalle.split(/[:·]/)[0].trim(); pausas[k] = (pausas[k] || 0) + minutosEntre(e.momento, e.hasta); }
      if (e.tipo === 'TRABAJO') trabajo[e.usuario || '—'] = (trabajo[e.usuario || '—'] || 0) + minutosEntre(e.momento, e.hasta);
    }
    const lista = eventos.filter(e => filtroReg === 'todo' || (TIPO_REG[e.tipo] || [])[2] === filtroReg);
    cont.innerHTML = `
      <div class="datos" style="margin-bottom:12px">
        <div class="dato"><div class="et">Tiempo en pausa</div><div class="va">${Object.keys(pausas).length
          ? Object.entries(pausas).map(([k, m]) => `${esc(k)}: ${duracionTexto(m)}`).join('<br>') : 'Sin pausas'}</div></div>
        <div class="dato"><div class="et">Tiempo trabajado (cronómetro)</div><div class="va">${Object.keys(trabajo).length
          ? Object.entries(trabajo).map(([k, m]) => `${esc(k)}: ${duracionTexto(m)}`).join('<br>') : 'Sin registros'}</div></div>
      </div>
      <div class="pestanas desplazable">${FILTROS_REG.map(([f, l]) => `<button class="pestana ${f === filtroReg ? 'activa' : ''}" data-filtro-reg="${f}">${l}</button>`).join('')}</div>
      <div class="registro">${lista.length ? lista.map(e => {
        const [et, color] = TIPO_REG[e.tipo] || [e.tipo, ''];
        const conIntervalo = ['PAUSA', 'TRABAJO', 'PEDIDO DE REPUESTO', 'TAREA SOLICITADA', 'PIDIÓ TAREA'].includes(e.tipo);
        const hasta = !conIntervalo ? '' : e.hasta ? ` → ${mismoDia(e.momento, e.hasta) ? soloHora(e.hasta) : fh(e.hasta)}`
          : ['PAUSA', 'TRABAJO'].includes(e.tipo) ? ' → <b>sigue</b>' : '';
        const dur = conIntervalo && (e.hasta || ['PAUSA', 'TRABAJO'].includes(e.tipo)) ? `<div class="reg-dur">${duracionTexto(minutosEntre(e.momento, e.hasta))}${e.hasta ? '' : ' hasta ahora'}</div>` : '';
        return `<div class="reg-fila">
          <div class="reg-cuando">${fh(e.momento)}${hasta}${dur}</div>
          <div class="reg-que"><span class="chip ${color}">${esc(et)}</span> ${esc(e.detalle || '')}</div>
          <div class="reg-quien">${esc(e.usuario || '')}</div></div>`;
      }).join('') : '<div class="vacio">No hay movimientos de este tipo.</div>'}</div>`;
  }

  // ---------------- Detalle de OT ----------------
  async function cargarOT(id) {
    const [ots, tareas, reps] = await Promise.all([
      Api.select('ordenes_trabajo', { select: '*,unidad:unidades(id,dominio,interno,chasis,tipo,marca:marcas(nombre),modelo:modelos(nombre)),cliente:clientes(nombre,cuit,telefono),' +
                                              'solicitante:usuarios!ordenes_trabajo_solicitada_por_fkey(nombre:nombre_visible),' +
                                              'pausas:pausas_ot(id,motivo,detalle,inicio,fin,pausador:usuarios!pausas_ot_pausada_por_fkey(nombre:nombre_visible),reanudador:usuarios!pausas_ot_reanudada_por_fkey(nombre:nombre_visible))',
                                      id: 'eq.' + id }),
      Api.select('tareas_ot', { select: 'id,renglon,descripcion,horas,cantidad,horas_total,estado,nota_pausa,tempario(categoria:categorias_tempario(nombre)),asignaciones(mecanico_id,terminada_en,usuario:usuarios(nombre:nombre_visible,responsable_id,numero:numero_visible))',
                                ot_id: 'eq.' + id, order: 'renglon' }),
      Api.select('repuestos_ot', { select: 'id,codigo,cantidad,tarea_id,cargado_en,estado,entregado_en,repuesto:repuestos(descripcion),cargador:usuarios!repuestos_ot_cargado_por_fkey(nombre:nombre_visible),entregador:usuarios!repuestos_ot_entregado_por_fkey(nombre:nombre_visible)',
                                   ot_id: 'eq.' + id, order: 'id' })
    ]);
    const butacas = tareas.length ? await Api.select('butacas_tarea', { select: 'tarea_id,butaca,trabajos', tarea_id: 'in.(' + tareas.map(t => t.id).join(',') + ')' }) : [];
    for (const t of tareas) t.butacas = butacas.filter(b => b.tarea_id === t.id);
    return { ot: ots[0], tareas, reps };
  }

  // ---------------- Importes de la OT (paso 28 de la base) ----------------
  // Mano de obra = horas de tempario × valor hora del cliente; los servicios con precio fijo del tempario
  // (paso 30) van cantidad × precio fijo (ya con el recargo del cliente). Repuestos: precio a mano, de lista
  // o último costo + recargo. Todo sin IVA; el IVA (21 %) va al pie. Se calcula en centavos.
  const IVA_OT = 21;
  const pesos = n => '$ ' + Number(n || 0).toLocaleString('es-AR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const cent = x => Math.round(Number(x || 0) * 100);
  const AVISO_PASO28 = '<div class="nota" style="margin-top:8px">Para ver precios en la OT falta correr en Supabase el paso 28 de la base de datos (<b>base-de-datos/28_precios_ot.sql</b>).</div>';
  async function cargarImportes(id) {
    try { return await Api.rpc('importes_ot', { p_ot_id: Number(id) }); }
    catch (e) { return /importes_ot|schema cache|Could not find/i.test(errMsg(e)) ? null : { error: errMsg(e) }; }
  }
  function calcularImportes(tareas, reps, imp) {
    const vh = imp && imp.valor_hora != null ? Number(imp.valor_hora) : null;
    const porId = new Map(((imp && imp.repuestos) || []).map(x => [x.id, x]));
    const fijos = new Map(((imp && imp.tareas) || []).map(x => [x.id, Number(x.precio)]));
    const tareasImp = new Map(tareas.map(t => [t.id, fijos.has(t.id) ? Math.round(cent(t.cantidad) * cent(fijos.get(t.id)) / 100) / 100
      : vh == null ? null : Math.round(cent(t.horas_total) * cent(vh) / 100) / 100]));
    const repsImp = new Map(reps.map(r => {
      const p = porId.get(r.id) || {};
      const precio = p.precio == null ? null : Number(p.precio);
      return [r.id, Object.assign({}, p, { precio, subtotal: precio == null ? null : Math.round(cent(r.cantidad) * cent(precio) / 100) / 100 })];
    }));
    const suma = valores => valores.reduce((a, x) => a + (x == null ? 0 : cent(x)), 0) / 100;
    const mo = suma([...tareasImp.values()]);
    const rep = suma([...repsImp.values()].map(x => x.subtotal));
    const sinPrecio = [...repsImp.values()].filter(x => x.precio == null).length;
    return { vh, fijos, tareasImp, repsImp, mo, rep, sinPrecio };
  }
  // Totales de lo que se muestra (mano de obra y/o repuestos) + IVA 21 %.
  function totalesImportes(c, conMO, conRep) {
    const base = (conMO ? cent(c.mo) : 0) + (conRep ? cent(c.rep) : 0);
    const iva = Math.round(base * IVA_OT / 100);
    return { neto: base / 100, iva: iva / 100, total: (base + iva) / 100 };
  }
  const textoOrigenPrecio = (x, imp) => {
    if (!x || x.precio == null) return 'Sin precio';
    if (x.origen === 'A MANO') return 'Cargado a mano';
    if (x.origen === 'AL FACTURAR') return 'Fijado al facturar';
    if (x.origen === 'LISTA') return 'Lista de precios';
    if (x.origen === 'COSTO') return `Último costo ${x.costo != null ? pesos(x.costo) + ' ' : ''}+ ${num(imp.recargo_repuestos)} %`;
    return '';
  };
  const textoExport = imp => imp.mostrar_mano_obra || imp.mostrar_precios_repuestos
    ? `En la OT impresa / PDF salen ${[imp.mostrar_mano_obra && 'la mano de obra', imp.mostrar_precios_repuestos && 'los precios de repuestos'].filter(Boolean).join(' y ')}, con IVA ${IVA_OT} % y total al pie.`
    : 'En la OT impresa / PDF no salen precios. Para que salgan, marcá las casillas de Trabajos y servicios o de Repuestos.';
  // Precio escrito a mano: "12.500,50", "12500,5", "12.500" (punto de miles) o "12500.5".
  const parsePrecio = s => {
    s = String(s == null ? '' : s).replace(/\$/g, '').replace(/\s+/g, '');
    if (!s) return null;
    if (s.includes(',')) return Number(s.replace(/\./g, '').replace(',', '.'));
    if (/^\d{1,3}(\.\d{3})+$/.test(s)) return Number(s.replace(/\./g, ''));
    return Number(s);
  };
  const precioTexto = n => n == null || isNaN(n) ? '' : Number(n).toLocaleString('es-AR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const textoValorHora = (imp, ot) => imp.valor_hora == null ? '' : pesos(imp.valor_hora) +
    (imp.valor_hora_fijado ? ' (fijado al facturar)' : Number(imp.recargo_cliente)
      ? ` (${pesos(imp.valor_hora_base)} + ${num(imp.recargo_cliente)} % ${imp.paga_60_dias ? 'por pago a 60 días' : ot.cliente ? ot.cliente.nombre : ''})` : '');

  ruta(/^#\/ot\/(\d+)$/, async (main, id) => {
    const { ot, tareas, reps } = await cargarOT(id);
    if (!ot) { main.innerHTML = '<div class="tarjeta">No se encontró la OT.</div>'; return; }
    const puede = esOficina();
    const [mecs, sols, reales, pedidos, pedTareas, registro, cronos, compras, imp, cargoCC] = await Promise.all([
      puede ? mecanicos() : Promise.resolve([]),
      puede ? Api.select('solicitudes', { select: selSolicitud, ot_id: 'eq.' + id, estado: 'eq.PENDIENTE', order: 'creado_en' }) : Promise.resolve([]),
      esAdmin() ? Api.select('horas_reales', { select: 'tarea_id,mecanico,horas_reales,en_curso', ot_id: 'eq.' + id }) : Promise.resolve([]),
      Api.select('pedidos_repuesto', { select: 'id,descripcion,codigo,cantidad,estado,nota,detalle,creado_en,pedidor:usuarios!pedidos_repuesto_pedido_por_fkey(nombre:nombre_visible)', ot_id: 'eq.' + id, order: 'creado_en.desc' }),
      puede ? Api.select('pedidos_tarea', { select: 'id,tarea_id,descripcion,mecanico:usuarios!pedidos_tarea_mecanico_id_fkey(nombre:nombre_visible)', ot_id: 'eq.' + id, estado: 'eq.PENDIENTE', order: 'creado_en' }) : Promise.resolve([]),
      esAdmin() ? Api.rpc('registro_ot', { p_ot_id: Number(id) }).catch(() => null) : Promise.resolve(null),
      puede ? Api.rpc('cronometros_ot', { p_ot_id: Number(id) }).catch(() => []) : Promise.resolve([]),
      // Órdenes de compra de la OT (si la base todavía no tiene compras, la sección no aparece).
      window.Compras ? Compras.datosOT(id).catch(() => null) : Promise.resolve(null),
      // Precios (solo Oficina y Administrador).
      puede ? cargarImportes(id) : Promise.resolve(null),
      // Cargo en cuenta corriente (paso 31 de la base; undefined si todavía no se corrió).
      puede && window.Cuentas ? Cuentas.cargoDeOT(id) : Promise.resolve(undefined)
    ]);
    const verPrecios = !!(imp && !imp.error);
    const imps = verPrecios ? calcularImportes(tareas, reps, imp) : null;
    const casilla = (campo, texto) => `<label class="check" style="font-weight:500;font-size:.9rem"><input type="checkbox" data-mostrar="${campo}" ${imp[campo] ? 'checked' : ''}> ${texto}</label>`;
    const enCurso = (tareaId, mecId) => cronos.some(c => c.tarea_id === tareaId && c.mecanico_id === mecId);
    const otActiva = !['CERRADA', 'FACTURADA', 'PRUEBA'].includes(ot.estado);
    // OT facturada: no se tocan tareas ni repuestos (para cambiar algo, primero se cambia el estado).
    const editar = puede && ot.estado !== 'FACTURADA';
    // Numeración de tareas siempre corrida (1, 2, 3…): si quedó un salto (p. ej. por una tarea borrada), se corrige.
    if (editar && tareas.some((t, i) => Number(t.renglon) !== i + 1)) {
      try { await renumerarTareas(tareas); tareas.forEach((t, i) => { t.renglon = i + 1; }); } catch (e) { /* se reintenta la próxima vez */ }
    }
    const u = ot.unidad || {};
    const entrega = App.tiene('DEPOSITO') || esAdmin();
    const pendientesEntrega = reps.filter(r => r.estado !== 'ENTREGADO');
    const pausa = pausaAbierta(ot);
    const pausasViejas = (ot.pausas || []).filter(p => p.fin).sort((a, b) => new Date(b.inicio) - new Date(a.inicio));
    const totalHoras = tareas.reduce((a, t) => a + Number(t.horas_total || 0), 0);
    const renglonDe = new Map(tareas.map(t => [t.id, t.renglon]));
    const realesPorTarea = {};
    for (const r of reales) {
      const l = realesPorTarea[r.tarea_id] = realesPorTarea[r.tarea_id] || [];
      const ya = l.find(x => x.mecanico === r.mecanico);   // ayudante y responsable en una sola línea
      if (ya) { ya.horas_reales = Number(ya.horas_reales) + Number(r.horas_reales); ya.en_curso = ya.en_curso || r.en_curso; }
      else l.push(Object.assign({}, r));
    }
    const temp = puede ? await tempario(ot.tipo) : [];

    main.innerHTML = `
      <a class="volver no-imprimir" href="#/ots">${ICONOS.atras} Órdenes de trabajo</a>
      <div class="encabezado">
        <div><h1>${esc(nroOT(ot.numero))}</h1>
          <div class="sub">${esc(ot.cliente ? ot.cliente.nombre : '')} · ${esc(u.dominio)}${u.interno ? ' · INT ' + esc(u.interno) : ''} · ${esc(ot.tipo)}</div></div>
        <div class="acciones">
          ${puede ? `<select id="o-estado" aria-label="Estado de la OT" style="width:auto">${ESTADOS_OT.map(e => `<option ${e === ot.estado ? 'selected' : ''}>${esc(e)}</option>`).join('')}</select>`
                  : chipEstadoOT(ot.estado)}
          <a class="btn" href="#/imprimir/${ot.id}">Imprimir / PDF</a>
          ${esAdmin() ? `<a class="btn" href="#/trazabilidad/${ot.id}">Trazabilidad</a>` : ''}
          ${esAdmin() ? '<button class="btn btn-peligro" data-accion="borrar-ot">Eliminar</button>' : ''}
        </div>
      </div>
      ${pausa ? `<div class="pausa-banner">
        <div><div class="titulo">OT pausada · ${esc(textoMotivo(pausa.motivo))}</div>
          <div class="det">Por ${esc(pausa.pausador ? pausa.pausador.nombre : '')} el ${hora(pausa.inicio)}${pausa.detalle ? ' · ' + esc(pausa.detalle) : ''}</div></div>
        ${puede ? '<button class="btn btn-primario" data-accion="reanudar">Reanudar OT</button>' : ''}</div>` : ''}
      ${ot.estado === 'FACTURADA' ? '<div class="aviso-box no-imprimir">OT facturada: no se pueden cambiar tareas ni repuestos. Si hay que corregir algo, cambiá el estado.</div>' : ''}
      ${sols.length ? `<section class="tarjeta" style="border-color:var(--ambar-borde);background:var(--ambar)"><h2>Solicitudes pendientes</h2>
        ${sols.map((s, i) => `<div class="repuesto-fila"><div class="info"><div class="desc">${esc(s.tarea_propuesta)}${Number(s.cantidad) !== 1 ? ' × ' + num(s.cantidad) : ''}</div>
          <div class="cod">${esc(s.mecanico ? s.mecanico.nombre : '')} · Falla: ${esc(s.falla)}</div></div>
          <button class="btn btn-verde btn-chico" data-aprobar="${i}">Aprobar</button>
          <button class="btn btn-peligro btn-chico" data-rechazar="${i}">Rechazar</button></div>`).join('')}</section>` : ''}
      <div class="dos-col">
        <div class="principal">
          <section class="tarjeta">
            <div class="encabezado" style="margin-bottom:10px"><h2>Trabajos y servicios</h2>
              ${verPrecios ? casilla('mostrar_mano_obra', 'Mostrar mano de obra en la OT impresa') : ''}</div>
            <div class="tabla-caja"><table><thead><tr><th>#</th><th style="min-width:180px">Tarea</th>${editar ? '<th></th>' : ''}<th class="num">Cant.</th><th class="num">Hs c/u</th><th class="num">Hs total</th>${verPrecios ? '<th class="num">Importe</th>' : ''}<th>Estado</th><th>Mecánico</th>
              ${esAdmin() ? '<th>Horas reales</th>' : ''}</tr></thead><tbody>
            ${tareas.length ? tareas.map((t, i) => {
              const asig = t.asignaciones || [];
              const libres = mecs.filter(m => !asig.some(a => a.mecanico_id === m.id));
              return `<tr><td>${editar && tareas.length > 1 ? `<div class="orden-tarea">
                  <button class="btn-flecha" data-mover="${t.id}" data-dir="-1" ${i === 0 ? 'disabled' : ''} aria-label="Subir tarea" title="Subir">▲</button>
                  <span>${t.renglon}</span>
                  <button class="btn-flecha" data-mover="${t.id}" data-dir="1" ${i === tareas.length - 1 ? 'disabled' : ''} aria-label="Bajar tarea" title="Bajar">▼</button></div>` : t.renglon}</td>
                <td>${esc(t.descripcion)}${t.tempario && t.tempario.categoria ? `<div class="nota">${esc(t.tempario.categoria.nombre)}</div>` : '<div class="nota">A mano</div>'}
                  ${t.butacas.length ? `<div class="nota">Butacas: ${esc(resumenButacas(t.butacas))}</div>` : ''}
                  ${t.nota_pausa && t.estado !== 'HECHA' ? `<div class="nota" style="color:var(--rojo)"><b>Pausada:</b> ${esc(t.nota_pausa)}</div>` : ''}
                  ${editar && (t.butacas.length || esTareaButaca(t.descripcion)) && !['CERRADA', 'FACTURADA', 'PRUEBA'].includes(ot.estado) ? `<a href="#/butacas/${t.id}" class="nota">${t.butacas.length ? 'Cambiar butacas' : 'Marcar butacas en el plano'}</a>` : ''}</td>
                ${editar ? `<td><div style="display:flex;flex-direction:column;align-items:flex-start"><button class="btn-texto" data-editar-tarea="${t.id}">Editar</button><button class="btn-texto" data-quitar-tarea="${t.id}">Quitar</button></div></td>` : ''}
                <td class="num">${num(t.cantidad)}</td><td class="num">${num(t.horas)}</td><td class="num"><b>${num(t.horas_total)}</b></td>
                ${verPrecios ? `<td class="num" style="white-space:nowrap">${imps.tareasImp.get(t.id) == null ? '—' : pesos(imps.tareasImp.get(t.id))}${imps.fijos.has(t.id)
                  ? `<div class="nota">Precio fijo</div>${Number(t.cantidad) !== 1 ? `<div class="nota">${pesos(imps.fijos.get(t.id))} c/u</div>` : ''}` : ''}</td>` : ''}
                <td>${chipEstadoTarea(t.estado)}</td>
                <td>${asig.map(a => {
                  const corre = enCurso(t.id, a.mecanico_id);
                  const ctl = editar && otActiva && !a.terminada_en && t.estado !== 'HECHA';
                  return `<div style="margin:2px 0"><span class="chip ${corre ? 'azul' : ''}" style="margin:2px">${esc(conNumero(a.usuario))}${a.usuario && a.usuario.responsable_id ? ' (ayudante)' : ''}${a.terminada_en ? ' ✓' : corre ? ' · en curso' : ''}${editar ? `<button class="chip-x" data-desasignar="${t.id}" data-mec="${a.mecanico_id}" aria-label="Quitar a ${esc(a.usuario ? a.usuario.nombre : '')}">×</button>` : ''}</span>
                    ${ctl ? `<span style="white-space:nowrap">${corre ? `<button class="btn-texto" data-tarea-acc="PAUSAR" data-t="${t.id}" data-mec="${a.mecanico_id}">Pausar</button>`
                      : pausa ? '' : `<button class="btn-texto" data-tarea-acc="INICIAR" data-t="${t.id}" data-mec="${a.mecanico_id}">Iniciar</button>`}
                      <button class="btn-texto" data-tarea-acc="TERMINAR" data-t="${t.id}" data-mec="${a.mecanico_id}">Terminar</button></span>` : ''}</div>`;
                }).join('')}
                  ${editar && asig.length < 2 && libres.length ? `<select data-asignar="${t.id}" aria-label="Asignar mecánico" style="width:auto;min-height:36px;margin-top:4px">
                    <option value="">${asig.length ? '+ segundo mecánico' : 'Asignar…'}</option>${libres.map(m => `<option value="${m.id}">${esc(m.nombre)}</option>`).join('')}</select>` : ''}
                  ${!asig.length && !editar ? '<span class="nota">Sin asignar</span>' : ''}
                  ${pedTareas.filter(p => p.tarea_id === t.id).map(p => `<div class="nota" style="margin-top:4px">Pide hacerla: <b>${esc(p.mecanico ? p.mecanico.nombre : '')}</b>
                    <button class="btn-texto" data-asignar-pt="${p.id}">Asignar</button> <button class="btn-texto" data-rechazar-pt="${p.id}">Rechazar</button></div>`).join('')}</td>
                ${esAdmin() ? `<td>${(realesPorTarea[t.id] || []).map(r => `<div class="nota">${esc(r.mecanico)}: ${num(r.horas_reales)} h${r.en_curso ? ' (en curso)' : ''}</div>`).join('') || '<span class="nota">—</span>'}</td>` : ''}</tr>`;
            }).join('') : `<tr><td colspan="10" class="vacio">Sin trabajos.</td></tr>`}
            </tbody></table></div>
            <div style="margin-top:10px;font-weight:600">Total horas (tempario): ${num(totalHoras)} h${verPrecios && imps.vh != null
              ? ` · Mano de obra: ${pesos(imps.mo)} <span class="nota" style="font-weight:400">sin IVA · valor hora ${esc(textoValorHora(imp, ot))}${imps.fijos.size
                ? ` · ${imps.fijos.size === 1 ? '1 servicio va' : imps.fijos.size + ' servicios van'} por precio fijo` : ''}</span>` : ''}</div>
            ${verPrecios && imps.vh == null ? `<div class="nota">Falta el valor hora de mano de obra: lo fija el Administrador en Tempario.</div>` : ''}
            ${puede && imp && imp.error ? `<div class="error-box" style="margin-top:8px">No se pudieron cargar los precios: ${esc(imp.error)}</div>` : ''}
            ${puede && !imp && esAdmin() ? AVISO_PASO28 : ''}
            ${editar ? `<form id="f-agregar-tarea" style="display:flex;gap:8px;flex-wrap:wrap;margin-top:12px">
              <input id="o-tarea" list="dl-o-tareas" placeholder="Agregar tarea: buscá en el tempario o escribila" autocomplete="off" style="flex:3 1 260px">
              <datalist id="dl-o-tareas">${temp.map(x => `<option value="${esc(claveTarea(x))}">${num(x.horas)} h</option>`).join('')}</datalist>
              <input id="o-tarea-cant" value="1" inputmode="decimal" aria-label="Cantidad" title="Cantidad" style="flex:0 0 80px;text-align:center">
              <button class="btn" type="submit">Agregar</button></form>` : ''}
          </section>
          <section class="tarjeta">
            <div class="encabezado" style="margin-bottom:10px"><h2>Repuestos</h2>
              <div class="acciones">${verPrecios ? casilla('mostrar_precios_repuestos', 'Mostrar precios en la OT impresa') : ''}
              ${entrega && pendientesEntrega.length ? `<button class="btn btn-verde btn-chico" data-entregar-todos>Marcar entregados (${pendientesEntrega.length})</button>` : ''}</div></div>
            <div class="tabla-caja"><table><thead><tr><th>Código</th><th>Repuesto</th><th class="num">Cantidad</th>${verPrecios ? '<th class="num">Precio unit. sin IVA</th><th class="num">Subtotal</th>' : ''}<th>Tarea</th><th>Cargó</th><th>Entrega</th>${editar ? '<th></th>' : ''}</tr></thead><tbody>
              ${reps.length ? reps.map(r => `<tr><td>${esc(r.codigo)}</td><td>${esc(r.repuesto ? r.repuesto.descripcion : '')}</td><td class="num">${num(r.cantidad)}</td>
                ${verPrecios ? (x => `<td class="num" style="white-space:nowrap">${x.precio == null ? '<span class="nota">—</span>' : pesos(x.precio)}
                    <div class="nota" ${x.precio == null ? 'style="color:var(--rojo)"' : ''}>${esc(textoOrigenPrecio(x, imp))}</div>
                    ${editar ? `<button class="btn-texto" data-precio-rep="${r.id}">${x.precio == null ? 'Poner precio' : 'Cambiar'}</button>` : ''}</td>
                  <td class="num" style="white-space:nowrap">${x.subtotal == null ? '—' : pesos(x.subtotal)}</td>`)(imps.repsImp.get(r.id)) : ''}
                <td>${r.tarea_id ? '#' + renglonDe.get(r.tarea_id) : '—'}</td><td>${esc(r.cargador ? r.cargador.nombre : '')}<div class="nota">${fechaHora(r.cargado_en)}</div></td>
                <td>${r.estado === 'ENTREGADO'
                  ? `<span class="chip verde">Entregado</span><div class="nota">${esc(r.entregador ? r.entregador.nombre : '')} ${fechaHora(r.entregado_en)}</div>`
                  : `<span class="chip ambar">Pendiente</span>${entrega ? ` <button class="btn-texto" data-entregar="${r.id}">Entregar</button>` : ''}`}</td>
                ${editar ? `<td><button class="btn-texto" data-quitar-rep="${r.id}">Quitar</button></td>` : ''}</tr>`).join('')
                : `<tr><td colspan="9" class="vacio">Sin repuestos cargados.</td></tr>`}
            </tbody></table></div>
            ${verPrecios && reps.length ? `<div style="margin-top:10px;font-weight:600">Repuestos: ${pesos(imps.rep)} <span class="nota" style="font-weight:400">sin IVA</span></div>
              ${imps.sinPrecio ? `<div class="nota" style="color:var(--rojo)">${imps.sinPrecio === 1 ? 'Hay 1 repuesto sin precio' : `Hay ${imps.sinPrecio} repuestos sin precio`}: no tiene precio de lista${imp.recargo_repuestos == null ? ' (y todavía no hay % de recargo sobre el costo)' : ' ni costo de compra'}. Ponéselo con "Poner precio".</div>` : ''}` : ''}
            ${editar ? `<form id="f-agregar-rep" style="display:flex;gap:8px;flex-wrap:wrap;margin-top:12px">
              <input id="o-rep-cod" placeholder="Código o descripción" style="flex:2 1 220px">
              <input id="o-rep-cant" placeholder="Cantidad" inputmode="decimal" style="flex:0 1 110px" autocomplete="off">
              <button class="btn" type="submit">Agregar repuesto</button></form>` : ''}
          </section>
          ${verPrecios ? (tt => `<section class="tarjeta"><h2>Importes</h2>
            <div class="oc-totales" style="margin-top:0">
              <div><span>Mano de obra</span><b>${pesos(imps.mo)}</b></div>
              <div><span>Repuestos${imps.sinPrecio ? ` <span class="nota" style="color:var(--rojo)">(${imps.sinPrecio} sin precio)</span>` : ''}</span><b>${pesos(imps.rep)}</b></div>
              <div><span>Subtotal sin IVA</span><b>${pesos(tt.neto)}</b></div>
              <div><span>IVA ${IVA_OT} %</span><b>${pesos(tt.iva)}</b></div>
              <div class="total"><span>Total</span><b>${pesos(tt.total)}</b></div></div>
            <div class="nota" id="o-nota-export" style="margin-top:10px">${esc(textoExport(imp))}</div></section>`)(totalesImportes(imps, true, true)) : ''}
          ${pedidos.length || pausasViejas.length ? `<section class="tarjeta"><h2>Pausas y pedidos de repuesto</h2>
            ${pedidos.length ? `<div class="tabla-caja" style="margin-bottom:12px"><table><thead><tr><th>Repuesto pedido</th><th class="num">Cant.</th><th>Pidió</th><th>Estado</th><th></th></tr></thead><tbody>
              ${pedidos.map(p => `<tr><td>${esc(p.descripcion)}${p.codigo ? `<div class="nota">${esc(p.codigo)}</div>` : '<div class="nota">No está en la lista</div>'}${p.detalle ? `<div class="nota">Nota: ${esc(p.detalle)}</div>` : ''}</td>
                <td class="num">${num(p.cantidad)}</td><td>${esc(p.pedidor ? p.pedidor.nombre : '')}<div class="nota">${fechaHora(p.creado_en)}</div></td>
                <td>${App.chipPedido(p)}${compras ? Compras.chipPedidoOT(compras, p.id) : ''}</td><td>${['CERRADA', 'FACTURADA', 'PRUEBA'].includes(ot.estado) ? '' : App.botonesPedido(p)}</td></tr>`).join('')}
              </tbody></table></div>` : ''}
            ${pausasViejas.map(p => `<div class="nota" style="margin-bottom:4px">• ${esc(textoMotivo(p.motivo))}${p.detalle ? ' (' + esc(p.detalle) + ')' : ''}: ${hora(p.inicio)} → ${hora(p.fin)} · pausó ${esc(p.pausador ? p.pausador.nombre : '')}, reanudó ${esc(p.reanudador ? p.reanudador.nombre : '')}</div>`).join('')}
          </section>` : ''}
          ${compras ? Compras.seccionOT(compras, ot, pedidos) : ''}
          ${registro ? `<section class="tarjeta no-imprimir"><h2>Registro de la OT <span class="chip oscuro" style="vertical-align:middle">Solo Administrador</span></h2>
            <div class="nota" style="margin-bottom:10px">Todo lo que pasó en la OT, en orden: estados, pausas con su motivo y duración, tramos de trabajo de cada mecánico, repuestos y pedidos.</div>
            <div id="o-registro"></div></section>` : ''}
        </div>
        <div class="secundaria">
          <section class="tarjeta"><h2>Datos de la OT</h2>
            <div class="datos" style="margin-bottom:14px">
              <div class="dato"><div class="et">Cliente</div><div class="va">${esc(ot.cliente ? ot.cliente.nombre : '')}</div></div>
              <div class="dato"><div class="et">Dominio</div><div class="va">${esc(u.dominio)}</div></div>
              <div class="dato"><div class="et">INT</div><div class="va">${esc(u.interno || '—')}</div></div>
              <div class="dato"><div class="et">Chasis</div><div class="va">${esc(u.chasis || '—')}</div></div>
              <div class="dato"><div class="et">Marca y modelo</div><div class="va">${esc([u.marca && u.marca.nombre, u.modelo && u.modelo.nombre].filter(Boolean).join(' ') || '—')}</div></div>
              ${puede ? '' : `<div class="dato"><div class="et">Ingreso</div><div class="va">${fecha(ot.fecha_ingreso)}${ot.hora_ingreso ? ' ' + esc(ot.hora_ingreso.slice(0, 5)) : ''}</div></div>`}
              <div class="dato"><div class="et">Iniciación</div><div class="va">${ot.fecha_inicio ? fecha(ot.fecha_inicio) + (ot.hora_inicio ? ' ' + esc(ot.hora_inicio.slice(0, 5)) : '') : '<span class="nota">Todavía no arrancó</span>'}</div></div>
              ${ot.solicitante ? `<div class="dato"><div class="et">Pedida por</div><div class="va">${esc(ot.solicitante.nombre)}</div></div>` : ''}
              ${puede && window.Cuentas ? Cuentas.datoPagoOT(ot, cargoCC) : ''}
            </div>
            <form id="f-datos">
              ${puede ? `<div class="fila-campos">
                <div class="campo"><label for="o-fing" class="obligatorio">Fecha de ingreso</label><input id="o-fing" type="date" value="${esc(ot.fecha_ingreso || '')}" max="${hoyISO()}"></div>
                <div class="campo"><label for="o-hing">Hora de ingreso</label><input id="o-hing" type="time" value="${esc((ot.hora_ingreso || '').slice(0, 5))}"></div>
              </div>` : ''}
              <div class="fila-campos">
                <div class="campo"><label for="o-km">KM</label><input id="o-km" inputmode="numeric" value="${esc(ot.km)}" ${puede ? '' : 'disabled'}></div>
                <div class="campo"><label for="o-fac">N° factura</label><input id="o-fac" value="${esc(ot.nro_factura || '')}" ${puede ? '' : 'disabled'}></div>
              </div>
              <div class="fila-campos">
                <div class="campo"><label for="o-fsal">Fecha de finalización</label><input id="o-fsal" type="date" value="${esc(ot.fecha_salida || '')}" ${puede ? '' : 'disabled'}></div>
                <div class="campo"><label for="o-hsal">Hora de finalización</label><input id="o-hsal" type="time" value="${esc((ot.hora_salida || '').slice(0, 5))}" ${puede ? '' : 'disabled'}></div>
              </div>
              <div class="fila-campos">
                <div class="campo"><label for="o-pres">Presupuesto</label><input id="o-pres" value="${esc(ot.presupuesto || '')}" ${puede ? '' : 'disabled'}></div>
                <div class="campo"><label for="o-otc">OT del cliente</label><input id="o-otc" value="${esc(ot.ot_cliente || '')}" ${puede ? '' : 'disabled'}></div>
              </div>
              <div class="campo"><label for="o-obs">Observaciones</label><textarea id="o-obs" ${puede ? '' : 'disabled'}>${esc(ot.observaciones || '')}</textarea></div>
              ${puede ? '<button class="btn btn-primario" type="submit" style="width:100%">Guardar datos</button>' : ''}
            </form>
          </section>
        </div>
      </div>`;

    if (registro) {
      const cont = document.getElementById('o-registro');
      pintarRegistro(cont, registro);
      on(cont, 'click', '[data-filtro-reg]', (ev, b) => { filtroReg = b.dataset.filtroReg; pintarRegistro(cont, registro); });
    }
    // Entrega de repuestos: Depósito o Administrador.
    const entregar = async ids => {
      try { const n = await Api.rpc('entregar_repuestos', { p_ids: ids }); toast(n === 1 ? 'Repuesto entregado' : `${n} repuestos entregados`); navegar(); }
      catch (e) { toast(errMsg(e), 'error'); }
    };
    on(main, 'click', '[data-entregar]', (ev, b) => entregar([Number(b.dataset.entregar)]));
    on(main, 'click', '[data-ped]', async (ev, b) => {
      const p = pedidos.find(x => String(x.id) === b.dataset.id);
      if (p && await App.accionPedido(b.dataset.ped, p)) navegar();
    });
    on(main, 'click', '[data-entregar-todos]', () => entregar(pendientesEntrega.map(r => r.id)));

    if (!puede) return;
    const recargar = () => navegar();
    // Casillas: qué precios salen en la OT impresa (se guardan en la OT; se pueden cambiar aunque esté facturada).
    on(main, 'change', '[data-mostrar]', async (ev, cb) => {
      const campo = cb.dataset.mostrar;
      try {
        await Api.update('ordenes_trabajo', { id: 'eq.' + id }, { [campo]: cb.checked });
        imp[campo] = cb.checked;
        const n = document.getElementById('o-nota-export');
        if (n) n.textContent = textoExport(imp);
        toast((campo === 'mostrar_mano_obra' ? 'Mano de obra' : 'Precios de repuestos') + (cb.checked ? ': salen en la OT impresa' : ': no salen en la OT impresa'));
      } catch (e) { toast(errMsg(e), 'error'); cb.checked = !cb.checked; }
    });
    on(main, 'click', '[data-precio-rep]', async (ev, b) => {
      const r = reps.find(x => String(x.id) === b.dataset.precioRep);
      if (!r) return;
      const x = imps.repsImp.get(r.id) || {};
      const desc = r.repuesto ? r.repuesto.descripcion : r.codigo;
      const propuesto = x.propuesto != null
        ? `${pesos(x.propuesto)} (${x.origen_propuesto === 'LISTA' ? 'lista de precios' : 'último costo + ' + num(imp.recargo_repuestos) + ' %'})` : '';
      const manual = x.origen === 'A MANO' || x.origen === 'AL FACTURAR';
      const v = await modal({ titulo: 'Precio de ' + desc, textoOk: 'Guardar',
        html: `<p class="nota">${esc(r.codigo)} · cantidad ${num(r.cantidad)}${x.costo != null ? ' · último costo de compra ' + pesos(x.costo) + ' sin IVA' : ''}</p>
          ${propuesto ? `<p class="nota">Precio propuesto: <b>${esc(propuesto)}</b>.${manual ? ' Dejá el precio vacío para volver a usarlo.' : ''}</p>` : ''}`,
        campos: [
          { id: 'precio', label: 'Precio unitario sin IVA', valor: precioTexto(x.precio), inputmode: 'decimal', obligatorio: !propuesto || !manual },
          { id: 'lista', label: '¿Guardarlo también en la lista de precios?', tipo: 'select', valor: 'NO',
            opciones: [['NO', 'No, solo en esta OT'], ['SI', 'Sí, que lo usen también las próximas OT']] }] });
      if (!v) return;
      const p = parsePrecio(v.precio);
      if (p !== null && !(p >= 0)) return toast('El precio no es válido', 'error');
      if (v.lista === 'SI' && !(p > 0)) return toast('Para guardarlo en la lista de precios escribí un precio mayor a cero', 'error');
      try {
        await Api.rpc('fijar_precio_repuesto_ot', { p_id: r.id, p_precio: p, p_a_lista: v.lista === 'SI' });
        toast(p === null ? 'Volvió al precio propuesto' : v.lista === 'SI' ? 'Precio guardado en la OT y en la lista de precios' : 'Precio guardado');
        recargar();
      } catch (e) { toast(errMsg(e), 'error'); }
    });
    document.getElementById('o-estado').addEventListener('change', async ev => {
      const nuevo = ev.target.value;
      const facturada = e => ['FACTURADA', 'CERRADA'].includes(e);
      // Facturar: se elige contado o cuenta corriente (si es cuenta corriente, se genera el cargo).
      if (nuevo === 'FACTURADA' && !facturada(ot.estado) && window.Cuentas) {
        const r = await Cuentas.facturarOT(ot);
        if (r === null) { ev.target.value = ot.estado; return; }
        if (r !== 'sin-paso31') { recargar(); return; }
      }
      // Volver a un estado anterior a facturada anula el cargo en cuenta corriente.
      if (facturada(ot.estado) && !facturada(nuevo) && cargoCC) {
        const ok = await confirmar(`${nroOT(ot.numero)} tiene un cargo en cuenta corriente de ${Cuentas.pesos(cargoCC.monto_debe)}. ` +
          `Si la pasás a ${nuevo}, ese cargo se anula y lo que se haya pagado queda a favor del cliente. Cuando la vuelvas a facturar se carga de nuevo.`,
          { titulo: 'Se anula el cargo en cuenta corriente', textoOk: 'Cambiar estado', peligro: true });
        if (!ok) { ev.target.value = ot.estado; return; }
      }
      try {
        // La fecha y hora de finalización las pone la base al pasar a FINALIZADA.
        await Api.update('ordenes_trabajo', { id: 'eq.' + id }, { estado: nuevo });
        toast('Estado: ' + nuevo); recargar();
      } catch (e) { toast(errMsg(e), 'error'); ev.target.value = ot.estado; }
    });
    on(main, 'click', '[data-accion=reanudar]', async () => {
      const ok = await confirmar('¿Reanudar la OT? Los mecánicos vuelven a poder iniciar sus tareas.', { titulo: 'Reanudar OT', textoOk: 'Reanudar' });
      if (!ok) return;
      try { await Api.rpc('reanudar_ot', { p_ot_id: Number(id) }); toast('OT reanudada'); recargar(); }
      catch (e) { toast(errMsg(e), 'error'); }
    });
    if (document.getElementById('o-fing')) abrirCalendario(document.getElementById('o-fing'));
    document.getElementById('f-datos').addEventListener('submit', async ev => {
      ev.preventDefault();
      const km = parseInt(String(document.getElementById('o-km').value).replace(/\D/g, ''), 10);
      if (isNaN(km)) return toast('El KM no es válido', 'error');
      const v = x => document.getElementById(x).value.trim() || null;
      const cambios = { km, nro_factura: v('o-fac'), fecha_salida: v('o-fsal'), hora_salida: v('o-hsal'),
                        presupuesto: v('o-pres'), ot_cliente: v('o-otc'), observaciones: v('o-obs') };
      if (document.getElementById('o-fing')) {
        const fi = v('o-fing');
        const errFecha = errorFechaIngreso(fi);
        if (errFecha) return toast(errFecha, 'error');
        if (cambios.fecha_salida && cambios.fecha_salida < fi) return toast('La fecha de finalización no puede ser anterior a la de ingreso', 'error');
        cambios.fecha_ingreso = fi; cambios.hora_ingreso = v('o-hing');
      }
      try {
        await Api.update('ordenes_trabajo', { id: 'eq.' + id }, cambios);
        toast('Datos guardados'); recargar();
      } catch (e) { toast(errMsg(e), 'error'); }
    });
    on(main, 'click', '[data-asignar-pt], [data-rechazar-pt]', async (ev, b) => {
      const aprobar = 'asignarPt' in b.dataset;
      const p = pedTareas.find(x => String(x.id) === (aprobar ? b.dataset.asignarPt : b.dataset.rechazarPt)) || {};
      if (await resolverPedidoTarea(p.id, aprobar, p.mecanico ? p.mecanico.nombre : '', p.descripcion)) recargar();
    });
    on(main, 'change', '[data-asignar]', async (ev, sel) => {
      if (!sel.value) return;
      try { await Api.insert('asignaciones', { tarea_id: Number(sel.dataset.asignar), mecanico_id: sel.value }); toast('Mecánico asignado'); recargar(); }
      catch (e) { toast(errMsg(e), 'error'); sel.value = ''; }
    });
    on(main, 'click', '[data-tarea-acc]', async (ev, b) => {
      const acc = b.dataset.tareaAcc, tId = Number(b.dataset.t);
      const t = tareas.find(x => x.id === tId) || {};
      const a = (t.asignaciones || []).find(x => x.mecanico_id === b.dataset.mec) || {};
      const quien = conNumero(a.usuario);
      let comentario = null;
      if (acc === 'PAUSAR') {
        const v = await modal({ titulo: 'Pausar tarea de ' + quien, textoOk: 'Pausar', html: `<p class="nota">${esc(t.renglon + '. ' + t.descripcion)}</p>`,
          campos: [{ id: 'c', label: '¿Por qué se pausa?', tipo: 'textarea', obligatorio: true }] });
        if (!v) return;
        comentario = v.c.trim();
      } else if (acc === 'TERMINAR') {
        if (!(await confirmar(`¿Dar por terminada la parte de ${quien} en "${t.descripcion}"?`, { titulo: 'Terminar tarea', textoOk: 'Terminar' }))) return;
      }
      try {
        await Api.rpc('tarea_oficina', { p_tarea_id: tId, p_mecanico_id: b.dataset.mec, p_accion: acc, p_comentario: comentario });
        toast(acc === 'INICIAR' ? 'Tarea iniciada: corre el cronómetro de ' + quien : acc === 'PAUSAR' ? 'Tarea pausada' : 'Tarea terminada');
        recargar();
      } catch (e) { toast(errMsg(e), 'error'); }
    });
    on(main, 'click', '[data-desasignar]', async (ev, b) => {
      const ok = await confirmar('¿Quitar a este mecánico de la tarea? Su tiempo registrado queda guardado.', { textoOk: 'Quitar' });
      if (!ok) return;
      try { await Api.remove('asignaciones', { tarea_id: 'eq.' + b.dataset.desasignar, mecanico_id: 'eq.' + b.dataset.mec }); recargar(); }
      catch (e) { toast(errMsg(e), 'error'); }
    });
    on(main, 'click', '[data-editar-tarea]', async (ev, b) => {
      const t = tareas.find(x => String(x.id) === b.dataset.editarTarea);
      const v = await modal({ titulo: 'Editar tarea', textoOk: 'Guardar', campos: [
        { id: 'desc', label: 'Tarea', valor: t.descripcion, obligatorio: true },
        { id: 'cant', label: 'Cantidad (ej. 2 si es por lado)', valor: String(t.cantidad).replace('.', ','), inputmode: 'decimal', obligatorio: true },
        { id: 'horas', label: 'Horas por unidad', valor: String(t.horas).replace('.', ','), inputmode: 'decimal', obligatorio: true,
          ayuda: imps && imps.fijos.has(t.id) ? `Este servicio tiene precio fijo (${pesos(imps.fijos.get(t.id))} c/u): las horas no cambian el importe, solo el control del taller.` : '' }] });
      if (!v) return;
      const h = parseNum(v.horas), c = parseNum(v.cant);
      if (!(h >= 0)) return toast('Las horas no son válidas', 'error');
      if (!(c > 0)) return toast('La cantidad tiene que ser mayor a cero', 'error');
      try { await Api.update('tareas_ot', { id: 'eq.' + t.id }, { descripcion: v.desc.trim(), horas: h, cantidad: c }); toast('Tarea actualizada'); recargar(); }
      catch (e) { toast(errMsg(e), 'error'); }
    });
    on(main, 'click', '[data-quitar-tarea]', async (ev, b) => {
      const ok = await confirmar('¿Quitar esta tarea de la OT? Se borran también sus tiempos registrados. Los repuestos quedan en la OT.',
        { titulo: 'Quitar tarea', textoOk: 'Quitar', peligro: true });
      if (!ok) return;
      try {
        await Api.remove('tareas_ot', { id: 'eq.' + b.dataset.quitarTarea });
        try { await renumerarTareas(tareas.filter(x => String(x.id) !== b.dataset.quitarTarea)); } catch (e) { /* se corrige al volver a abrir la OT */ }
        toast('Tarea quitada'); recargar();
      }
      catch (e) { toast(errMsg(e), 'error'); }
    });
    on(main, 'click', '[data-mover]', async (ev, b) => {
      const i = tareas.findIndex(x => String(x.id) === b.dataset.mover);
      const j = i + Number(b.dataset.dir);
      if (i < 0 || j < 0 || j >= tareas.length) return;
      main.querySelectorAll('[data-mover]').forEach(x => { x.disabled = true; });
      const lista = tareas.slice();
      [lista[i], lista[j]] = [lista[j], lista[i]];
      try { await renumerarTareas(lista); }
      catch (e) { toast(errMsg(e), 'error'); }
      recargar();
    });
    on(main, 'click', '[data-quitar-rep]', async (ev, b) => {
      const ok = await confirmar('¿Quitar este repuesto de la OT? El stock vuelve.', { titulo: 'Quitar repuesto', textoOk: 'Quitar', peligro: true });
      if (!ok) return;
      try { await Api.remove('repuestos_ot', { id: 'eq.' + b.dataset.quitarRep }); toast('Repuesto quitado: el stock volvió'); recargar(); }
      catch (e) { toast(errMsg(e), 'error'); }
    });
    on(main, 'click', '[data-aprobar]', async (ev, b) => { if (await aprobar(sols[Number(b.dataset.aprobar)], mecs)) recargar(); });
    on(main, 'click', '[data-rechazar]', async (ev, b) => { if (await rechazar(sols[Number(b.dataset.rechazar)])) recargar(); });
    if (document.getElementById('f-agregar-tarea')) document.getElementById('f-agregar-tarea').addEventListener('submit', async ev => {
      ev.preventDefault();
      const texto = document.getElementById('o-tarea').value.trim();
      const cant = parseNum(document.getElementById('o-tarea-cant').value);
      if (!texto) return;
      if (!(cant > 0)) return toast('La cantidad tiene que ser mayor a cero', 'error');
      const x = buscarEnTempario(temp, texto);
      let fila;
      if (x) fila = { ot_id: Number(id), tempario_id: x.id, cantidad: cant };
      else { const m = await pedirTareaAMano(texto); if (!m) return; fila = { ot_id: Number(id), descripcion: m.descripcion, horas: m.horas, cantidad: cant }; }
      try { await Api.insert('tareas_ot', fila); toast('Tarea agregada'); recargar(); }
      catch (e) { toast(errMsg(e), 'error'); }
    });
    let repElegido = null;
    if (document.getElementById('o-rep-cod')) autocompletarRepuesto(document.getElementById('o-rep-cod'), {
      alElegir: r => { repElegido = r; document.getElementById('o-rep-cant').focus(); },
      alEscribir: () => { repElegido = null; } });
    if (document.getElementById('f-agregar-rep')) document.getElementById('f-agregar-rep').addEventListener('submit', async ev => {
      ev.preventDefault();
      const cod = document.getElementById('o-rep-cod').value.trim(), cant = parseNum(document.getElementById('o-rep-cant').value);
      if (!cod) return;
      if (!(cant > 0)) return toast('Indicá una cantidad mayor a cero', 'error');
      try {
        const r = (await Api.rpc('consultar_stock', { p_codigo: repElegido ? repElegido.codigo : cod }))[0];
        if (!r) return toast('No existe un repuesto con ese código: elegilo de la lista', 'error');
        if (cant > Number(r.disponible)) return faltaEnOT(r, cant, Number(r.disponible));
        try { await Api.insert('repuestos_ot', { ot_id: Number(id), codigo: r.codigo, cantidad: cant }); }
        catch (e) { if (esFaltaDeStock(e)) return faltaEnOT(r, cant, 0); throw e; }
        toast('Repuesto agregado'); recargar();
      } catch (e) { toast(errMsg(e), 'error'); }
    });
    async function faltaEnOT(r, cant, disp) {
      const d = await decidirFaltante({ descripcion: r.descripcion, codigo: r.codigo, cantidad: cant, disponible: disp });
      if (!d) return;
      try {
        if (d.cargar > 0) await Api.insert('repuestos_ot', { ot_id: Number(id), codigo: r.codigo, cantidad: d.cargar });
        await pedirADeposito(id, r.codigo, d.pedir, null, d.nota);
        toast(d.cargar > 0 ? `Se cargaron ${num(d.cargar)} y se pidieron ${num(d.pedir)} a Depósito` : `Pedido a Depósito: ${r.descripcion} × ${num(d.pedir)}`);
        recargar();
      } catch (e) { toast(errMsg(e), 'error'); }
    }
    const borrar = main.querySelector('[data-accion=borrar-ot]');
    if (borrar) borrar.addEventListener('click', async () => {
      const v = await modal({ titulo: 'Eliminar OT', textoOk: 'Eliminar', peligro: true,
        html: `<p>Se borra la ${esc(nroOT(ot.numero))} con sus tareas, tiempos y repuestos. El stock de los repuestos vuelve. No se puede deshacer.</p>`,
        campos: [{ id: 'conf', label: `Escribí ${ot.numero} para confirmar`, inputmode: 'numeric', obligatorio: true }] });
      if (!v) return;
      if (v.conf.trim() !== String(ot.numero)) return toast('El número no coincide: no se eliminó', 'error');
      try { await Api.remove('ordenes_trabajo', { id: 'eq.' + id }); toast('OT eliminada'); ir('#/ots'); }
      catch (e) { toast(errMsg(e), 'error'); }
    });
  }, ['OFICINA', 'ADMINISTRADOR', 'DEPOSITO']);

  // ---------------- Impresión / PDF: siempre en una sola hoja A4 ----------------
  function ajustarHoja() {
    const hoja = document.getElementById('hoja'), cont = document.getElementById('hoja-contenido');
    if (!hoja || !cont) return;
    const es = getComputedStyle(hoja);
    // Margen de seguridad: la hoja impresa mide medio milímetro menos que en pantalla.
    const disponible = (hoja.clientHeight - parseFloat(es.paddingTop) - parseFloat(es.paddingBottom)) * 0.985;
    const alto = z => { cont.style.zoom = String(z); return cont.getBoundingClientRect().height; };
    if (alto(1) <= disponible) { cont.style.zoom = '1'; return; }
    // Busca el mayor tamaño de letra que entra en la hoja.
    let bajo = 0.35, alto1 = 1;
    for (let i = 0; i < 12; i++) {
      const medio = (bajo + alto1) / 2;
      if (alto(medio) <= disponible) bajo = medio; else alto1 = medio;
    }
    cont.style.zoom = String(Math.floor(bajo * 1000) / 1000);
  }

  // Números de los mecánicos de una tarea ("3 / 5"); si alguno no tiene número, va su nombre.
  const nrosMecanicos = t => [...new Set((t.asignaciones || []).map(a => a.usuario ? (a.usuario.numero ? String(a.usuario.numero) : a.usuario.nombre) : '').filter(Boolean))].join(' / ');

  ruta(/^#\/imprimir\/(\d+)$/, async (main, id) => {
    const [{ ot, tareas, reps }, imp] = await Promise.all([cargarOT(id), cargarImportes(id)]);
    if (!ot) { main.innerHTML = '<div class="tarjeta">No se encontró la OT.</div>'; return; }
    const u = ot.unidad || {};
    const total = tareas.reduce((a, t) => a + Number(t.horas_total || 0), 0);
    // Precios: salen según las casillas de la OT.
    const hayImp = !!(imp && !imp.error);
    const imps = hayImp ? calcularImportes(tareas, reps, imp) : null;
    const conMO = hayImp && imp.mostrar_mano_obra && imps.vh != null;
    const conRep = hayImp && imp.mostrar_precios_repuestos;
    const tt = hayImp ? totalesImportes(imps, conMO, conRep) : null;
    const tituloAnterior = document.title;
    document.title = nroOT(ot.numero) + ' - ' + (u.dominio || '');
    st.limpiar.push(() => { document.title = tituloAnterior; window.removeEventListener('beforeprint', ajustarHoja); });
    main.innerHTML = `
      <div class="acciones no-imprimir" style="margin-bottom:12px">
        <a class="btn" href="#/ot/${ot.id}">${ICONOS.atras} Volver a la OT</a>
        <button class="btn btn-primario" onclick="window.print()">Imprimir / Guardar PDF</button>
        <span class="nota">Siempre sale en una sola hoja A4. Para PDF, elegí "Guardar como PDF" en la impresora.</span>
      </div>
      ${hayImp && esOficina() ? `<div class="acciones no-imprimir" style="margin-bottom:12px;align-items:center">
        <label class="check"><input type="checkbox" data-mostrar="mostrar_mano_obra" ${imp.mostrar_mano_obra ? 'checked' : ''}> Mostrar mano de obra</label>
        <label class="check"><input type="checkbox" data-mostrar="mostrar_precios_repuestos" ${imp.mostrar_precios_repuestos ? 'checked' : ''}> Mostrar precios de repuestos</label>
        ${imp.mostrar_mano_obra && imps.vh == null ? '<span class="nota" style="color:var(--rojo)">Falta el valor hora (Tempario): la mano de obra no sale.</span>' : ''}
        ${conRep && imps.sinPrecio ? `<span class="nota" style="color:var(--rojo)">${imps.sinPrecio === 1 ? 'Hay 1 repuesto sin precio' : `Hay ${imps.sinPrecio} repuestos sin precio`}: ponéselo en la OT.</span>` : ''}
      </div>` : ''}
      <div class="hoja-marco"><div class="hoja" id="hoja"><div class="hoja-contenido" id="hoja-contenido">
        <h1>ORDEN DE REPARACIÓN DE VEHÍCULO</h1>
        <div class="empresa">${esc(cfg.empresa)}</div>
        <table><tr><th>N° OT</th><td><b>${esc(nroOT(ot.numero))}</b></td><th>Presupuesto</th><td>${esc(ot.presupuesto || '')}</td><th>OT cliente</th><td>${esc(ot.ot_cliente || '')}</td></tr>
          <tr><th>Fecha ingreso</th><td>${fecha(ot.fecha_ingreso)}</td><th>Hora ingreso</th><td>${esc((ot.hora_ingreso || '').slice(0, 5))}</td><th>N° FAC</th><td>${esc(ot.nro_factura || '')}</td></tr>
          <tr><th>Fecha iniciación</th><td>${fecha(ot.fecha_inicio)}</td><th>Hora iniciación</th><td>${esc((ot.hora_inicio || '').slice(0, 5))}</td><th>Estado</th><td>${esc(ot.estado)}</td></tr>
          <tr><th>Fecha finalización</th><td>${fecha(ot.fecha_salida)}</td><th>Hora finalización</th><td>${esc((ot.hora_salida || '').slice(0, 5))}</td><td colspan="2"></td></tr></table>
        <div class="seccion">DATOS DEL VEHÍCULO</div>
        <table><tr><th>Cliente</th><th>Marca</th><th>Modelo</th><th>Dominio</th><th>INT</th><th>Chasis</th><th>KM</th><th>Tipo</th></tr>
          <tr><td>${esc(ot.cliente ? ot.cliente.nombre : '')}</td><td>${esc(u.marca ? u.marca.nombre : '')}</td><td>${esc(u.modelo ? u.modelo.nombre : '')}</td>
          <td>${esc(u.dominio)}</td><td>${esc(u.interno || '')}</td><td>${esc(u.chasis || '')}</td><td>${num(ot.km, 0)}</td><td>${esc(ot.tipo)}</td></tr></table>
        <div class="seccion">TRABAJO Y SERVICIO</div>
        <table><tr><th style="width:6%">#</th><th>Descripción</th><th style="width:11%">MECÁNICO N°</th><th style="width:10%">CANT.</th><th style="width:${conMO ? 9 : 12}%">HS</th>${conMO ? '<th style="width:15%">IMPORTE</th>' : ''}</tr>
          ${tareas.map(t => `<tr><td>${t.renglon}</td><td>${esc(t.descripcion)}${t.butacas.length ? `<div style="font-size:.85em">Butacas: ${esc(resumenButacas(t.butacas))}</div>` : ''}</td><td style="text-align:center">${esc(nrosMecanicos(t))}</td><td style="text-align:right">${num(t.cantidad)}</td><td style="text-align:right">${num(t.horas_total)}</td>${conMO ? `<td style="text-align:right;white-space:nowrap">${pesos(imps.tareasImp.get(t.id))}</td>` : ''}</tr>`).join('') || `<tr><td colspan="${conMO ? 6 : 5}">—</td></tr>`}
          <tr><th colspan="4" style="text-align:right">TOTAL HS${conMO ? ` · VALOR HORA ${pesos(imps.vh)} SIN IVA` : ''}</th><th style="text-align:right">${num(total)}</th>${conMO ? `<th style="text-align:right;white-space:nowrap">${pesos(imps.mo)}</th>` : ''}</tr></table>
        <div class="seccion">REPUESTOS</div>
        <table><tr><th style="width:${conRep ? 18 : 24}%">Código</th><th>Repuesto</th><th style="width:${conRep ? 9 : 12}%">Cantidad</th>${conRep ? '<th style="width:14%">PRECIO UNIT.</th><th style="width:15%">SUBTOTAL</th>' : ''}</tr>
          ${reps.map(r => { const x = conRep ? imps.repsImp.get(r.id) : null;
            return `<tr><td>${esc(r.codigo)}</td><td>${esc(r.repuesto ? r.repuesto.descripcion : '')}</td><td style="text-align:right">${num(r.cantidad)}</td>${conRep
              ? `<td style="text-align:right;white-space:nowrap">${x.precio == null ? '—' : pesos(x.precio)}</td><td style="text-align:right;white-space:nowrap">${x.subtotal == null ? '—' : pesos(x.subtotal)}</td>` : ''}</tr>`; }).join('') || `<tr><td colspan="${conRep ? 5 : 3}">—</td></tr>`}
          ${conRep && reps.length ? `<tr><th colspan="4" style="text-align:right">TOTAL REPUESTOS</th><th style="text-align:right;white-space:nowrap">${pesos(imps.rep)}</th></tr>` : ''}</table>
        ${conMO || conRep ? `<table class="ot-totales">
          ${conMO ? `<tr><th>Mano de obra</th><td>${pesos(imps.mo)}</td></tr>` : ''}
          ${conRep ? `<tr><th>Repuestos</th><td>${pesos(imps.rep)}</td></tr>` : ''}
          <tr><th>Subtotal sin IVA</th><td>${pesos(tt.neto)}</td></tr>
          <tr><th>IVA ${IVA_OT} %</th><td>${pesos(tt.iva)}</td></tr>
          <tr><th>TOTAL</th><td><b>${pesos(tt.total)}</b></td></tr></table>` : ''}
        ${ot.observaciones ? `<div class="seccion">OBSERVACIONES</div><div class="caja" style="min-height:0">${esc(ot.observaciones)}</div>` : ''}
        <div class="firmas">
          <div><div class="seccion">CHECK INGRESO · INSPECCIÓN VISUAL</div><div style="font-size:9pt">G: Golpe / R: Rayado / F: Faltante</div><div class="caja"></div></div>
          <div><div class="seccion">ENTREGA</div>
            <div>Firma:</div><div class="linea-firma"></div><div>Aclaración:</div><div class="linea-firma"></div>
            <div>DNI:</div><div class="linea-firma"></div>
            <div class="retiro"><div><div>Fecha de retiro:</div><div class="linea-firma"></div></div><div><div>Hora de retiro:</div><div class="linea-firma"></div></div></div></div>
        </div>
      </div></div></div>`;
    ajustarHoja();
    if (document.fonts && document.fonts.ready) document.fonts.ready.then(ajustarHoja);
    window.addEventListener('beforeprint', ajustarHoja);
    on(main, 'change', '[data-mostrar]', async (ev, cb) => {
      try { await Api.update('ordenes_trabajo', { id: 'eq.' + id }, { [cb.dataset.mostrar]: cb.checked }); navegar(); }
      catch (e) { toast(errMsg(e), 'error'); cb.checked = !cb.checked; }
    });
  }, ['OFICINA', 'ADMINISTRADOR', 'DEPOSITO']);
})();
