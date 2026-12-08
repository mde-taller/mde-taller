// MDE · Taller — clientes y unidades (Oficina y Administrador).
(() => {
  const { esc, errMsg, toast, modal, confirmar, esAdmin, TIPOS, ruta, on, navegar } = App;

  // ---------------- Clientes y unidades ----------------
  let clienteSel = null;
  async function elegirMarcaModelo(actualMarca, actualModelo) {
    const [modelos, marcas] = await Promise.all([
      Api.select('modelos', { select: 'id,nombre,marca:marcas(id,nombre)', order: 'nombre' }),
      Api.select('marcas', { select: 'id,nombre', order: 'nombre' })]);
    // Cada marca aparece primero "sin modelo", seguida de sus modelos.
    const opciones = [['', '(sin cargar)']];
    for (const ma of marcas) {
      opciones.push(['m:' + ma.id, ma.nombre + ' · (sin modelo)']);
      for (const mo of modelos.filter(x => x.marca.id === ma.id).sort((a, b) => a.nombre.localeCompare(b.nombre))) {
        opciones.push([mo.id, ma.nombre + ' · ' + mo.nombre]);
      }
    }
    opciones.push(['otro', 'Otra marca o modelo…']);
    return { modelos, opciones };
  }
  async function resolverMarcaModelo(valor, modelos) {
    if (!valor) return { marca_id: null, modelo_id: null };
    if (String(valor).startsWith('m:')) return { marca_id: Number(String(valor).slice(2)), modelo_id: null };
    if (valor !== 'otro') { const m = modelos.find(x => String(x.id) === String(valor)); return { marca_id: m.marca.id, modelo_id: m.id }; }
    const v = await modal({ titulo: 'Nueva marca o modelo', textoOk: 'Agregar',
      campos: [{ id: 'marca', label: 'Marca', obligatorio: true }, { id: 'modelo', label: 'Modelo', obligatorio: true }] });
    if (!v) return null;
    const marcaTxt = v.marca.trim().toUpperCase(), modeloTxt = v.modelo.trim().toUpperCase();
    let marca = (await Api.select('marcas', { select: 'id,nombre' })).find(x => x.nombre.toUpperCase() === marcaTxt);
    if (!marca) marca = (await Api.insert('marcas', { nombre: marcaTxt }))[0];
    let modelo = (await Api.select('modelos', { select: 'id,nombre', marca_id: 'eq.' + marca.id })).find(x => x.nombre.toUpperCase() === modeloTxt);
    if (!modelo) modelo = (await Api.insert('modelos', { marca_id: marca.id, nombre: modeloTxt }))[0];
    return { marca_id: marca.id, modelo_id: modelo.id };
  }
  async function formUnidad(u, clienteId) {
    const { modelos, opciones } = await elegirMarcaModelo();
    const v = await modal({ titulo: u ? 'Editar unidad ' + u.dominio : 'Nueva unidad', textoOk: 'Guardar', campos: [
      { id: 'dominio', label: 'Dominio', valor: u ? u.dominio : '', obligatorio: true },
      { id: 'interno', label: 'INT (interno)', valor: u ? u.interno : '' },
      { id: 'chasis', label: 'Chasis', valor: u ? u.chasis : '' },
      { id: 'mm', label: 'Marca y modelo', tipo: 'select', opciones,
        valor: u && u.modelo_id ? u.modelo_id : u && u.marca_id ? 'm:' + u.marca_id : '' },
      { id: 'tipo', label: 'Tipo de unidad', tipo: 'select', opciones: [['', '(sin cargar)']].concat(TIPOS), valor: u ? u.tipo || '' : '' }] });
    if (!v) return false;
    const mm = await resolverMarcaModelo(v.mm, modelos);
    if (!mm) return false;
    const fila = { dominio: v.dominio.trim().toUpperCase(), interno: v.interno.trim() || null, chasis: v.chasis.trim().toUpperCase() || null,
                   marca_id: mm.marca_id, modelo_id: mm.modelo_id, tipo: v.tipo || null };
    try {
      if (u) await Api.update('unidades', { id: 'eq.' + u.id }, fila);
      else await Api.insert('unidades', Object.assign({ cliente_id: clienteId }, fila));
      toast(u ? 'Unidad guardada' : 'Unidad agregada'); return true;
    } catch (e) { toast(errMsg(e), 'error'); return false; }
  }
  // modo: 'p30' = la base tiene "paga a 60 días" (paso 30); 'p28' = recargo por cliente (paso 28); null = ninguno.
  // Solo el Administrador lo cambia. r60: % de recargo a 60 días (configuración).
  const textoPct = n => String(Number(n || 0)).replace('.', ',');
  async function formCliente(c, modo, r60) {
    const recargo = modo === 'p28' && esAdmin();
    const pago60 = modo === 'p30' && esAdmin();
    const v = await modal({ titulo: c ? 'Editar cliente' : 'Nuevo cliente', textoOk: 'Guardar', campos: [
      { id: 'nombre', label: 'Cliente', valor: c ? c.nombre : '', obligatorio: true },
      { id: 'cuit', label: 'CUIT', valor: c ? c.cuit : '' }, { id: 'telefono', label: 'Teléfono', valor: c ? c.telefono : '' },
      { id: 'email', label: 'Email', valor: c ? c.email : '' }, { id: 'direccion', label: 'Dirección', valor: c ? c.direccion : '' },
      { id: 'contacto', label: 'Contacto', valor: c ? c.contacto : '' }].concat(recargo ? [
      { id: 'recargo', label: 'Recargo en la hora de mano de obra (%)', valor: c && Number(c.recargo_mano_obra) ? String(Number(c.recargo_mano_obra)).replace('.', ',') : '',
        inputmode: 'decimal', ayuda: 'Se suma al valor hora en las OT de este cliente. Vacío = sin recargo. Ej.: 20' }] : [])
      .concat(pago60 ? [
      { id: 'pago', label: 'Forma de pago', tipo: 'select', valor: c && c.paga_60_dias ? 'SI' : 'NO',
        opciones: [['NO', 'Normal'], ['SI', `Paga a 60 días (+${textoPct(r60)} % en la mano de obra)`]],
        ayuda: 'A los que pagan a 60 días se les suma el % de recargo en el valor hora y en los servicios con precio fijo. El % se cambia en Tempario.' }] : []) });
    if (!v) return null;
    const fila = { nombre: v.nombre.trim().toUpperCase() };
    for (const k of ['cuit', 'telefono', 'email', 'direccion', 'contacto']) fila[k] = v[k].trim() || null;
    if (recargo) {
      const r = v.recargo.trim() === '' ? 0 : Number(v.recargo.trim().replace(',', '.'));
      if (!(r >= 0 && r <= 500)) { toast('El recargo tiene que ser un número entre 0 y 500', 'error'); return null; }
      fila.recargo_mano_obra = r;
    }
    if (pago60) fila.paga_60_dias = v.pago === 'SI';
    try {
      const r = c ? await Api.update('clientes', { id: 'eq.' + c.id }, fila) : await Api.insert('clientes', fila);
      toast('Cliente guardado'); return r[0];
    } catch (e) { toast(errMsg(e), 'error'); return null; }
  }

  let solo60 = false;
  ruta(/^#\/clientes$/, async main => {
    const SEL_CLI = 'id,nombre,cuit,telefono,email,direccion,contacto';
    let modo = 'p30';
    const [todos, todas, cfg60] = await Promise.all([
      Api.select('clientes', { select: SEL_CLI + ',recargo_mano_obra,paga_60_dias', order: 'nombre' })
        .catch(() => { modo = 'p28'; return Api.select('clientes', { select: SEL_CLI + ',recargo_mano_obra', order: 'nombre' }); })
        .catch(() => { modo = null; return Api.select('clientes', { select: SEL_CLI, order: 'nombre' }); }),
      Api.select('unidades', { select: 'cliente_id' }),
      Api.select('configuracion', { select: 'valor', clave: 'eq.recargo_60_dias' }).catch(() => [])
    ]);
    const r60 = cfg60[0] && cfg60[0].valor != null && String(cfg60[0].valor).trim() !== '' ? Number(String(cfg60[0].valor).replace(',', '.')) : 0;
    const con60 = modo === 'p30';
    const n60 = con60 ? todos.filter(x => x.paga_60_dias).length : 0;
    if (!con60 || !n60) solo60 = false;
    const clientes = solo60 ? todos.filter(x => x.paga_60_dias) : todos;
    const cantidad = {};
    for (const u of todas) cantidad[u.cliente_id] = (cantidad[u.cliente_id] || 0) + 1;
    if ((!clienteSel || !clientes.some(x => x.id === clienteSel)) && clientes[0]) clienteSel = clientes[0].id;
    const c = clientes.find(x => x.id === clienteSel);
    const [unidades, otsCliente, ccCli] = c ? await Promise.all([
      Api.select('unidades', { select: 'id,dominio,interno,chasis,tipo,marca_id,modelo_id,marca:marcas(nombre),modelo:modelos(nombre)',
                               cliente_id: 'eq.' + c.id, order: 'dominio' }),
      Api.select('ordenes_trabajo', { select: 'id,unidad_id', cliente_id: 'eq.' + c.id }),
      // Condiciones de cuenta corriente (paso 31 de la base; si no está, no se muestran).
      Api.select('clientes', { select: 'limite_credito,dias_plazo_pago,cuenta_corriente_habilitada', id: 'eq.' + c.id }).then(r => r[0] || null).catch(() => null)])
      : [[], [], null];
    const otsPorUnidad = {};
    for (const o of otsCliente) otsPorUnidad[o.unidad_id] = (otsPorUnidad[o.unidad_id] || 0) + 1;
    const puedeBorrar = esAdmin();
    main.innerHTML = `
      <div class="encabezado"><div><h1>Clientes y unidades</h1></div>
        <div class="acciones"><button class="btn btn-primario" data-accion="nuevo-cliente">Nuevo cliente</button></div></div>
      <div class="dos-col">
        <div class="secundaria">
          ${con60 ? `<div class="pestanas" style="margin-bottom:8px"><button class="pestana ${solo60 ? '' : 'activa'}" data-solo60="0">Todos (${todos.length})</button>
            <button class="pestana ${solo60 ? 'activa' : ''}" data-solo60="1">Pagan a 60 días (${n60})</button></div>` : ''}
          <div class="tabla-caja"><table><thead><tr><th>Cliente</th><th class="num">Unidades</th></tr></thead><tbody>
          ${clientes.map(x => `<tr class="clic ${x.id === clienteSel ? 'bien' : ''}" data-cliente="${x.id}"><td><b>${esc(x.nombre)}</b>${con60 && x.paga_60_dias ? ' <span class="chip">60 días</span>' : ''}</td>
            <td class="num">${cantidad[x.id] || 0}</td></tr>`).join('') || '<tr><td colspan="2" class="vacio">Sin clientes.</td></tr>'}
        </tbody></table></div></div>
        <div class="principal">${c ? `
          <section class="tarjeta">
            <div class="encabezado" style="margin-bottom:8px"><h2>${esc(c.nombre)}</h2>
              <div class="acciones">${ccCli ? `<a class="btn btn-chico" href="#/cuenta/${c.id}">Cuenta corriente</a>` : ''}
                <button class="btn btn-chico" data-accion="editar-cliente">Editar</button>
                ${puedeBorrar ? '<button class="btn btn-chico btn-peligro" data-accion="borrar-cliente">Eliminar</button>' : ''}</div></div>
            <div class="datos">
              <div class="dato"><div class="et">CUIT</div><div class="va">${esc(c.cuit || '—')}</div></div>
              <div class="dato"><div class="et">Teléfono</div><div class="va">${esc(c.telefono || '—')}</div></div>
              <div class="dato"><div class="et">Email</div><div class="va">${esc(c.email || '—')}</div></div>
              <div class="dato"><div class="et">Contacto</div><div class="va">${esc(c.contacto || '—')}</div></div>
              <div class="dato"><div class="et">Dirección</div><div class="va">${esc(c.direccion || '—')}</div></div>
              ${con60 ? `<div class="dato"><div class="et">Forma de pago</div><div class="va">${c.paga_60_dias ? `A 60 días (+${esc(textoPct(r60))} % en la mano de obra)` : 'Normal'}</div></div>` : ''}
              ${ccCli ? `<div class="dato"><div class="et">Cuenta corriente</div><div class="va">${ccCli.cuenta_corriente_habilitada ? '' : '<span class="chip rojo">Bloqueada</span> '}${ccCli.limite_credito == null ? 'Sin límite' : 'Límite ' + esc(Cuentas.pesos(ccCli.limite_credito))} · plazo ${esc(ccCli.dias_plazo_pago)} días</div></div>` : ''}
              ${modo === 'p28' && esAdmin() ? `<div class="dato"><div class="et">Recargo en la hora de mano de obra</div><div class="va">${Number(c.recargo_mano_obra) ? '+' + esc(String(Number(c.recargo_mano_obra)).replace('.', ',')) + ' %' : 'Sin recargo'}</div></div>` : ''}
            </div>
          </section>
          <div class="encabezado" style="margin-bottom:10px"><h2>Unidades (${unidades.length})</h2>
            <button class="btn" data-accion="nueva-unidad">Nueva unidad</button></div>
          <div class="tabla-caja"><table><thead><tr><th>Dominio</th><th>INT</th><th>Chasis</th><th>Marca y modelo</th><th>Tipo</th><th></th></tr></thead><tbody>
            ${unidades.map((u, i) => `<tr><td><b>${esc(u.dominio)}</b></td><td>${esc(u.interno || '')}</td><td>${esc(u.chasis || '')}</td>
              <td>${esc([u.marca && u.marca.nombre, u.modelo && u.modelo.nombre].filter(Boolean).join(' ') || '—')}</td><td>${esc(u.tipo || '—')}</td>
              <td style="white-space:nowrap"><button class="btn-texto" data-editar-unidad="${i}">Editar</button>${puedeBorrar ? `<button class="btn-texto" data-borrar-unidad="${i}">Eliminar</button>` : ''}</td></tr>`).join('') || '<tr><td colspan="6" class="vacio">Sin unidades cargadas.</td></tr>'}
          </tbody></table></div>` : '<div class="tarjeta vacio">Elegí un cliente.</div>'}
        </div>
      </div>`;
    on(main, 'click', '[data-cliente]', (ev, tr) => { clienteSel = Number(tr.dataset.cliente); navegar(); });
    on(main, 'click', '[data-solo60]', (ev, b) => {
      solo60 = b.dataset.solo60 === '1';
      if (solo60 && !todos.some(x => x.id === clienteSel && x.paga_60_dias)) { const pri = todos.find(x => x.paga_60_dias); clienteSel = pri ? pri.id : null; }
      navegar();
    });
    on(main, 'click', '[data-accion=nuevo-cliente]', async () => { const n = await formCliente(null, modo, r60); if (n) { clienteSel = n.id; if (!n.paga_60_dias) solo60 = false; navegar(); } });
    on(main, 'click', '[data-accion=editar-cliente]', async () => { if (await formCliente(c, modo, r60)) navegar(); });
    on(main, 'click', '[data-accion=nueva-unidad]', async () => { if (await formUnidad(null, c.id)) navegar(); });
    on(main, 'click', '[data-editar-unidad]', async (ev, b) => { if (await formUnidad(unidades[Number(b.dataset.editarUnidad)])) navegar(); });
    // Eliminar (solo Administrador): no se puede si tiene órdenes de trabajo.
    on(main, 'click', '[data-borrar-unidad]', async (ev, b) => {
      const u = unidades[Number(b.dataset.borrarUnidad)];
      const n = otsPorUnidad[u.id] || 0;
      if (n) return toast(`La unidad ${u.dominio} tiene ${n} OT cargada${n === 1 ? '' : 's'}: no se puede eliminar.`, 'error');
      const ok = await confirmar(`¿Eliminar la unidad ${u.dominio}${u.interno ? ' (INT ' + u.interno + ')' : ''}? No se puede deshacer.`,
        { titulo: 'Eliminar unidad', textoOk: 'Eliminar', peligro: true });
      if (!ok) return;
      try {
        const r = await Api.remove('unidades', { id: 'eq.' + u.id });
        if (!r.length) throw new Error('No tenés permiso para hacer esto.');
        toast('Unidad eliminada'); navegar();
      } catch (e) { toast(errMsg(e), 'error'); }
    });
    on(main, 'click', '[data-accion=borrar-cliente]', async () => {
      if (otsCliente.length) return toast(`${c.nombre} tiene ${otsCliente.length} OT cargada${otsCliente.length === 1 ? '' : 's'}: no se puede eliminar.`, 'error');
      const ok = await confirmar(`¿Eliminar el cliente ${c.nombre}${unidades.length ? ` y sus ${unidades.length} unidades` : ''}? No se puede deshacer.`,
        { titulo: 'Eliminar cliente', textoOk: 'Eliminar', peligro: true });
      if (!ok) return;
      try {
        if (unidades.length) await Api.remove('unidades', { cliente_id: 'eq.' + c.id });
        const r = await Api.remove('clientes', { id: 'eq.' + c.id });
        if (!r.length) throw new Error('No tenés permiso para hacer esto.');
        clienteSel = null;
        toast('Cliente eliminado'); navegar();
      } catch (e) { toast(errMsg(e), 'error'); }
    });
  }, ['OFICINA', 'ADMINISTRADOR']);
})();
