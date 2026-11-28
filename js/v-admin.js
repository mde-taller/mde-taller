// MDE · Taller — administración: tempario, usuarios y reportes.
(() => {
  const { st, cfg, esc, num, parseNum, nroOT, fecha, hoyISO, errMsg, toast, modal, confirmar, TIPOS, ROLES, duracionTexto, ruta, on, navegar } = App;

  // ---------------- Tempario ----------------
  let fTipo = '', fCat = '', fTexto = '', fSoloFijo = false, vistaTemp = 'lista';
  let loteT = [], loteTRevisado = false, defTipo = 'PESADA', defCat = '';
  const normTipo = t => {
    const x = String(t || '').trim().toUpperCase().replace('Ú', 'U');
    return x === 'MINIBUS' ? 'MINIBÚS' : (x === 'LIVIANA' || x === 'PESADA') ? x : '';
  };
  const filaVacia = () => ({ tipo: '', categoria: '', tarea: '', horas: '', precio: '' });

  // Valor hora y % de recargo de repuestos (paso 28 de la base). null si la base todavía no lo tiene.
  // Paso 30: % de recargo para los clientes que pagan a 60 días y precio fijo de los servicios.
  async function preciosConfig() {
    try {
      const cfgs = await Api.select('configuracion', { select: 'clave,valor', clave: 'in.(valor_hora_mano_obra,recargo_repuestos,recargo_60_dias)' });
      const v = k => { const f = cfgs.find(c => c.clave === k); return f && f.valor != null && String(f.valor).trim() !== '' ? Number(String(f.valor).replace(',', '.')) : null; };
      let paso30 = true, clientes, fijos = [];
      try {
        [clientes, fijos] = await Promise.all([
          Api.select('clientes', { select: 'nombre', paga_60_dias: 'is.true', order: 'nombre' }),
          Api.select('precios_tempario', { select: 'tempario_id,precio' })]);
      } catch (e) {
        paso30 = false;
        clientes = await Api.select('clientes', { select: 'nombre,recargo_mano_obra', recargo_mano_obra: 'gt.0', order: 'nombre' });
      }
      return { vh: v('valor_hora_mano_obra'), rec: v('recargo_repuestos'), r60: v('recargo_60_dias'), paso30, clientes,
               fijos: new Map(fijos.map(f => [f.tempario_id, Number(f.precio)])) };
    } catch (e) { return null; }
  }
  const dinero = n => n == null || isNaN(n) ? '' : Number(n).toLocaleString('es-AR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const parseDinero = s => {
    s = String(s == null ? '' : s).replace(/\$/g, '').replace(/\s+/g, '');
    if (!s) return null;
    if (s.includes(',')) return Number(s.replace(/\./g, '').replace(',', '.'));
    if (/^\d{1,3}(\.\d{3})+$/.test(s)) return Number(s.replace(/\./g, ''));
    return Number(s);
  };

  ruta(/^#\/tempario$/, async main => {
    const [temp, cats, pc] = await Promise.all([
      Api.select('tempario', { select: 'id,tipo,tarea,horas,activo,categoria_id,categoria:categorias_tempario(nombre)', order: 'tarea' }),
      Api.select('categorias_tempario', { select: 'id,nombre', order: 'nombre' }),
      preciosConfig()
    ]);
    if (!defCat && cats[0]) defCat = cats[0].nombre;
    const conFijo = !!(pc && pc.paso30);
    const fijoTexto = id => conFijo && pc.fijos.has(id) ? dinero(pc.fijos.get(id)) : '';
    const conRecargo = (n, r) => n == null || r == null ? null : Math.round(n * (1 + r / 100) * 100) / 100;
    const pctTexto = n => n == null ? '' : String(n).replace('.', ',');
    main.innerHTML = `
      <div class="encabezado"><div><h1>Tempario</h1><div class="sub">${temp.length} tareas · lo que se carga acá queda disponible al instante para las OT</div></div></div>
      <section class="tarjeta" style="margin-bottom:16px"><h2>Precios de la OT</h2>
        ${pc ? `<form id="f-precios" class="fila-campos" style="align-items:flex-end">
          <div class="campo"><label for="p-vh">Valor hora de mano de obra (sin IVA)</label><input id="p-vh" inputmode="decimal" value="${esc(dinero(pc.vh))}" placeholder="Ej.: 180.000"></div>
          ${conFijo ? `<div class="campo"><label for="p-r60">% de recargo para clientes que pagan a 60 días</label><input id="p-r60" inputmode="decimal" value="${esc(pctTexto(pc.r60))}" placeholder="Ej.: 20"></div>` : ''}
          <div class="campo"><label for="p-rec">% de recargo sobre el último costo de compra</label><input id="p-rec" inputmode="decimal" value="${pc.rec == null ? '' : esc(String(pc.rec).replace('.', ','))}" placeholder="Ej.: 30"></div>
          <div class="campo" style="flex:0 0 auto"><button class="btn btn-primario" type="submit">Guardar</button></div></form>
        ${conFijo ? `<div class="nota">Mano de obra = horas de tempario × valor hora. Los servicios con <b>precio fijo</b> (columna de la tabla) se cobran cantidad × precio fijo, sin importar las horas.</div>
        <div class="nota">${pc.clientes.length ? `Clientes que pagan a 60 días (+${esc(pctTexto(pc.r60 || 0))} % en el valor hora y en los precios fijos${pc.vh != null ? ': hora $ ' + esc(dinero(conRecargo(pc.vh, pc.r60 || 0))) : ''}): ${pc.clientes.map(c => esc(c.nombre)).join(' · ')}. Se marcan en Clientes.`
          : 'Ningún cliente está marcado como "paga a 60 días" (se marca en Clientes).'}</div>`
        : `<div class="nota">Mano de obra = horas de tempario × valor hora.
          ${pc.clientes.length ? 'Clientes con recargo en la hora: ' + pc.clientes.map(c => `${esc(c.nombre)} +${num(c.recargo_mano_obra)} %${pc.vh != null ? ' ($ ' + esc(dinero(conRecargo(pc.vh, Number(c.recargo_mano_obra)))) + ')' : ''}`).join(' · ') + ' (se cambia en Clientes).' : 'Ningún cliente tiene recargo en la hora (se pone en Clientes).'}</div>
        <div class="nota">Para poner precio fijo a un servicio y marcar los clientes que pagan a 60 días falta correr en Supabase el paso 30 de la base de datos (<b>base-de-datos/30_precio_fijo_60_dias.sql</b>).</div>`}
        <div class="nota">El precio de un repuesto en la OT sale de la lista de precios (Stock); si no tiene, del último costo de compra más este %. En cada OT se puede cambiar a mano.</div>`
        : '<div class="nota">Para cargar el valor hora y los precios falta correr en Supabase el paso 28 de la base de datos (<b>base-de-datos/28_precios_ot.sql</b>).</div>'}
      </section>
      <div class="pestanas"><button class="pestana ${vistaTemp === 'lista' ? 'activa' : ''}" data-v="lista">Ver y editar</button>
        <button class="pestana ${vistaTemp === 'lote' ? 'activa' : ''}" data-v="lote">Agregar servicios (varios a la vez)</button></div>
      <div id="t-cont"></div>`;
    on(main, 'click', '[data-v]', (ev, b) => { vistaTemp = b.dataset.v; navegar(); });
    if (pc) document.getElementById('f-precios').addEventListener('submit', async ev => {
      ev.preventDefault();
      const vh = parseDinero(document.getElementById('p-vh').value);
      const rec = parseDinero(document.getElementById('p-rec').value);
      const r60 = conFijo ? parseDinero(document.getElementById('p-r60').value) : null;
      if (vh !== null && !(vh > 0)) return toast('El valor hora tiene que ser un número mayor a cero', 'error');
      if (rec !== null && !(rec >= 0 && rec <= 1000)) return toast('El % de recargo no es válido', 'error');
      if (r60 !== null && !(r60 >= 0 && r60 <= 500)) return toast('El % de recargo a 60 días tiene que ser un número entre 0 y 500', 'error');
      const texto = n => n === null ? null : String(Math.round(n * 100) / 100);
      try {
        await Promise.all([
          Api.update('configuracion', { clave: 'eq.valor_hora_mano_obra' }, { valor: texto(vh) }),
          Api.update('configuracion', { clave: 'eq.recargo_repuestos' }, { valor: texto(rec) })]
          .concat(conFijo ? [Api.update('configuracion', { clave: 'eq.recargo_60_dias' }, { valor: texto(r60) })] : []));
        toast('Precios guardados'); navegar();
      } catch (e) { toast(errMsg(e), 'error'); }
    });
    const cont = document.getElementById('t-cont');

    if (vistaTemp === 'lista') {
      cont.innerHTML = `
        <div class="fila-campos">
          <div class="campo"><label for="t-tipo">Tipo</label><select id="t-tipo"><option value="">Todos</option>${TIPOS.map(t => `<option ${t === fTipo ? 'selected' : ''}>${t}</option>`).join('')}</select></div>
          <div class="campo"><label for="t-cat">Categoría</label><select id="t-cat"><option value="">Todas</option>${cats.map(c => `<option value="${c.id}" ${String(c.id) === fCat ? 'selected' : ''}>${esc(c.nombre)}</option>`).join('')}</select></div>
          <div class="campo"><label for="t-texto">Buscar</label><input id="t-texto" type="search" value="${esc(fTexto)}" placeholder="Nombre de la tarea"></div>
        </div>
        ${conFijo ? `<label class="check" style="margin:0 0 10px"><input type="checkbox" id="t-solofijo" ${fSoloFijo ? 'checked' : ''}> Ver solo los servicios con precio fijo (${pc.fijos.size})</label>` : ''}
        <div class="tabla-caja"><table><thead><tr><th>Tipo</th><th>Categoría</th><th>Tarea</th><th class="num">Horas</th>${conFijo ? '<th class="num">Precio fijo (sin IVA)</th>' : ''}<th>Activa</th><th></th></tr></thead><tbody id="t-body"></tbody></table></div>
        <div class="nota" style="margin-top:6px">Una tarea inactiva no aparece al armar OT nuevas, pero queda en las OT anteriores.</div>
        ${conFijo ? '<div class="nota">Precio fijo: vacío = se cobra por horas × valor hora. Con precio, la OT cobra cantidad × precio fijo (más el recargo si el cliente paga a 60 días). Las horas igual cuentan para el control del taller.</div>' : ''}`;
      const pintar = () => {
        const q = fTexto.trim().toUpperCase();
        const lista = temp.filter(t => (!fTipo || t.tipo === fTipo) && (!fCat || String(t.categoria_id) === fCat) && (!q || t.tarea.toUpperCase().includes(q))
          && (!conFijo || !fSoloFijo || pc.fijos.has(t.id)));
        document.getElementById('t-body').innerHTML = lista.map(t => `<tr${t.activo ? '' : ' style="opacity:.55"'}><td>${esc(t.tipo)}</td>
          <td>${esc(t.categoria ? t.categoria.nombre : '')}</td><td>${esc(t.tarea)}</td>
          <td class="num"><input data-horas="${t.id}" value="${String(t.horas).replace('.', ',')}" inputmode="decimal" style="max-width:90px;text-align:right" aria-label="Horas de ${esc(t.tarea)}"></td>
          ${conFijo ? `<td class="num"><input data-precio="${t.id}" value="${esc(fijoTexto(t.id))}" inputmode="decimal" placeholder="Por horas" style="max-width:130px;text-align:right" aria-label="Precio fijo de ${esc(t.tarea)}"></td>` : ''}
          <td><label class="check"><input type="checkbox" data-activo="${t.id}" ${t.activo ? 'checked' : ''}> <span class="oculto">Activa</span></label></td>
          <td><button class="btn-texto" data-editar="${t.id}">Editar</button></td></tr>`).join('') || `<tr><td colspan="${conFijo ? 7 : 6}" class="vacio">Sin resultados.</td></tr>`;
      };
      pintar();
      document.getElementById('t-tipo').addEventListener('change', ev => { fTipo = ev.target.value; pintar(); });
      document.getElementById('t-cat').addEventListener('change', ev => { fCat = ev.target.value; pintar(); });
      document.getElementById('t-texto').addEventListener('input', ev => { fTexto = ev.target.value; pintar(); });
      if (conFijo) document.getElementById('t-solofijo').addEventListener('change', ev => { fSoloFijo = ev.target.checked; pintar(); });
      // Precio fijo: se guarda al salir del casillero. Vacío = vuelve a cobrarse por horas.
      const guardarFijo = async (t, precio) => {
        await Api.rpc('fijar_precio_tempario', { p_tempario_id: t.id, p_precio: precio === null ? null : Math.round(precio * 100) / 100 });
        if (precio === null) pc.fijos.delete(t.id); else pc.fijos.set(t.id, Math.round(precio * 100) / 100);
      };
      on(cont, 'change', '[data-precio]', async (ev, inp) => {
        const t = temp.find(x => String(x.id) === inp.dataset.precio);
        const p = parseDinero(inp.value);
        if (p !== null && !(p > 0)) { toast('El precio fijo tiene que ser un número mayor a cero (o vacío para cobrar por horas)', 'error'); inp.value = fijoTexto(t.id); return; }
        try {
          await guardarFijo(t, p); inp.value = fijoTexto(t.id);
          toast(p === null ? 'Se cobra por horas: ' + t.tarea : `Precio fijo $ ${dinero(p)}: ${t.tarea}`);
        } catch (e) { toast(errMsg(e), 'error'); inp.value = fijoTexto(t.id); }
      });
      on(cont, 'change', '[data-horas]', async (ev, inp) => {
        const h = parseNum(inp.value), t = temp.find(x => String(x.id) === inp.dataset.horas);
        if (!(h > 0)) { toast('Las horas tienen que ser mayores a cero', 'error'); inp.value = String(t.horas).replace('.', ','); return; }
        try { await Api.update('tempario', { id: 'eq.' + t.id }, { horas: h }); t.horas = h; toast('Horas actualizadas: ' + t.tarea); }
        catch (e) { toast(errMsg(e), 'error'); }
      });
      on(cont, 'change', '[data-activo]', async (ev, cb) => {
        const t = temp.find(x => String(x.id) === cb.dataset.activo);
        try { await Api.update('tempario', { id: 'eq.' + t.id }, { activo: cb.checked }); t.activo = cb.checked; pintar(); }
        catch (e) { toast(errMsg(e), 'error'); cb.checked = !cb.checked; }
      });
      on(cont, 'click', '[data-editar]', async (ev, b) => {
        const t = temp.find(x => String(x.id) === b.dataset.editar);
        const v = await modal({ titulo: 'Editar tarea', textoOk: 'Guardar', campos: [
          { id: 'tipo', label: 'Tipo', tipo: 'select', opciones: TIPOS, valor: t.tipo },
          { id: 'cat', label: 'Categoría', tipo: 'select', opciones: cats.map(c => [c.id, c.nombre]), valor: t.categoria_id },
          { id: 'tarea', label: 'Tarea', valor: t.tarea, obligatorio: true },
          { id: 'horas', label: 'Horas', valor: String(t.horas).replace('.', ','), inputmode: 'decimal', obligatorio: true }]
          .concat(conFijo ? [{ id: 'precio', label: 'Precio fijo (sin IVA)', valor: fijoTexto(t.id), inputmode: 'decimal',
            ayuda: 'Vacío = se cobra por horas × valor hora. Con precio, la OT cobra cantidad × este precio.' }] : []) });
        if (!v) return;
        const h = parseNum(v.horas);
        if (!(h > 0)) return toast('Las horas tienen que ser mayores a cero', 'error');
        const p = conFijo ? parseDinero(v.precio) : null;
        if (conFijo && p !== null && !(p > 0)) return toast('El precio fijo tiene que ser un número mayor a cero (o vacío para cobrar por horas)', 'error');
        try {
          await Api.update('tempario', { id: 'eq.' + t.id }, { tipo: v.tipo, categoria_id: Number(v.cat), tarea: v.tarea.trim(), horas: h });
          const antes = conFijo && pc.fijos.has(t.id) ? pc.fijos.get(t.id) : null;
          if (conFijo && (p === null ? antes !== null : antes !== Math.round(p * 100) / 100)) await guardarFijo(t, p);
          toast('Tarea guardada'); navegar();
        } catch (e) { toast(errMsg(e), 'error'); }
      });
      return;
    }

    // ---- Carga por lote ----
    if (!loteT.length) loteT = [filaVacia()];
    const catNombres = cats.map(c => c.nombre);
    const existentes = new Set(temp.map(t => `${t.tipo}|${(t.categoria ? t.categoria.nombre : '').toUpperCase()}|${t.tarea.trim().toUpperCase()}`));
    const pintarLote = () => {
      const ok = loteTRevisado && loteT.every(f => f.estado === 'ok');
      cont.innerHTML = `
        <section class="tarjeta"><h2>Agregar servicios al tempario</h2>
          <p class="nota">Completá la tabla o pegá filas desde Excel con las columnas: tipo, categoría, tarea, horas${conFijo ? ' y, si tiene, precio fijo' : ''}. Si pegás solo tarea y horas, se usan el tipo y la categoría de abajo.</p>
          <div class="fila-campos">
            <div class="campo"><label for="d-tipo">Tipo por defecto</label><select id="d-tipo">${TIPOS.map(t => `<option ${t === defTipo ? 'selected' : ''}>${t}</option>`).join('')}</select></div>
            <div class="campo"><label for="d-cat">Categoría por defecto</label><input id="d-cat" list="dl-cats" value="${esc(defCat)}" autocomplete="off"></div>
          </div>
          <datalist id="dl-cats">${catNombres.map(c => `<option value="${esc(c)}"></option>`).join('')}</datalist>
          <div class="tabla-caja"><table><thead><tr><th>#</th><th>Tipo</th><th>Categoría</th><th>Tarea</th><th class="num">Horas</th>${conFijo ? '<th class="num">Precio fijo (opcional)</th>' : ''}<th>Revisión</th><th></th></tr></thead><tbody>
            ${loteT.map((f, i) => `<tr class="${f.estado === 'ok' ? 'bien' : f.estado ? 'mal' : ''}"><td>${i + 1}</td>
              <td><select data-f="${i}" data-k="tipo" aria-label="Tipo fila ${i + 1}"><option value="">(por defecto)</option>${TIPOS.map(t => `<option ${t === f.tipo ? 'selected' : ''}>${t}</option>`).join('')}</select></td>
              <td><input data-f="${i}" data-k="categoria" list="dl-cats" value="${esc(f.categoria)}" placeholder="(por defecto)" autocomplete="off" aria-label="Categoría fila ${i + 1}"></td>
              <td><input data-f="${i}" data-k="tarea" value="${esc(f.tarea)}" autocomplete="off" style="min-width:220px" aria-label="Tarea fila ${i + 1}"></td>
              <td><input data-f="${i}" data-k="horas" value="${esc(f.horas)}" inputmode="decimal" style="max-width:80px;text-align:right" autocomplete="off" aria-label="Horas fila ${i + 1}"></td>
              ${conFijo ? `<td><input data-f="${i}" data-k="precio" value="${esc(f.precio || '')}" inputmode="decimal" placeholder="Por horas" style="max-width:120px;text-align:right" autocomplete="off" aria-label="Precio fijo fila ${i + 1}"></td>` : ''}
              <td>${f.estado === 'ok' ? '<span class="chip verde">OK</span>' : f.estado ? `<span style="color:var(--rojo);font-weight:600">${esc(f.estado)}</span>` : ''}</td>
              <td><button class="btn-texto" data-quitar="${i}">Quitar</button></td></tr>`).join('')}
          </tbody></table></div>
          <div class="acciones" style="margin-top:10px"><button class="btn" data-accion="fila">+ Agregar fila</button>
            <button class="btn" data-accion="vaciar">Vaciar tabla</button></div>
          <details style="margin-top:14px"><summary style="cursor:pointer;font-weight:600">Pegar desde Excel</summary>
            <textarea id="t-pegar" style="margin-top:8px" placeholder="PESADA	MOTOR	Cambio de bomba de agua	4"></textarea>
            <button class="btn" data-accion="pegar" style="margin-top:8px">Pasar a la tabla</button></details>
          <div class="acciones" style="margin-top:16px;justify-content:flex-end">
            <button class="btn" data-accion="revisar">Revisar</button>
            <button class="btn btn-primario" data-accion="guardar" ${ok ? '' : 'disabled'}>Guardar ${loteT.length} servicio${loteT.length === 1 ? '' : 's'}</button></div>
          ${loteTRevisado && !ok ? '<div class="error-box">Hay filas con problemas (en rojo). Corregilas y volvé a revisar.</div>' : ''}
        </section>`;
    };
    pintarLote();
    on(cont, 'input', '[data-f]', (ev, el) => { loteT[Number(el.dataset.f)][el.dataset.k] = el.value; loteTRevisado = false; });
    on(cont, 'change', 'select[data-f]', (ev, el) => { loteT[Number(el.dataset.f)][el.dataset.k] = el.value; loteTRevisado = false; });
    on(cont, 'change', '#d-tipo', (ev, el) => { defTipo = el.value; loteTRevisado = false; });
    on(cont, 'input', '#d-cat', (ev, el) => { defCat = el.value; loteTRevisado = false; });
    on(cont, 'click', '[data-accion=fila]', () => { loteT.push(filaVacia()); loteTRevisado = false; pintarLote(); });
    on(cont, 'click', '[data-accion=vaciar]', () => { loteT = [filaVacia()]; loteTRevisado = false; pintarLote(); });
    on(cont, 'click', '[data-quitar]', (ev, b) => { loteT.splice(Number(b.dataset.quitar), 1); if (!loteT.length) loteT.push(filaVacia()); loteTRevisado = false; pintarLote(); });
    on(cont, 'click', '[data-accion=pegar]', () => {
      const filas = String(document.getElementById('t-pegar').value || '').split(/\r?\n/).map(l => l.split(/\t|;/).map(x => x.trim())).filter(c => c.some(Boolean));
      const nuevas = [];
      for (const c of filas) {
        if (c.length >= 4 && !isNaN(parseNum(c[3]))) nuevas.push({ tipo: normTipo(c[0]), categoria: c[1], tarea: c[2], horas: c[3], precio: conFijo && c.length >= 5 ? c[4] : '' });
        else if (c.length >= 2 && !isNaN(parseNum(c[c.length - 1]))) nuevas.push({ tipo: '', categoria: '', tarea: c[0], horas: c[c.length - 1], precio: '' });
      }
      if (!nuevas.length) return toast('No se encontraron filas válidas para pegar', 'error');
      loteT = loteT.filter(f => f.tarea || f.horas).concat(nuevas);
      loteTRevisado = false; pintarLote(); toast(`${nuevas.length} filas agregadas`);
    });
    on(cont, 'click', '[data-accion=revisar]', () => {
      loteT = loteT.filter(f => String(f.tarea).trim() || String(f.horas).trim());
      if (!loteT.length) loteT = [filaVacia()];
      const vistos = new Set();
      for (const f of loteT) {
        const tipo = normTipo(f.tipo) || defTipo;
        const cat = String(f.categoria || defCat || '').trim().toUpperCase();
        const tarea = String(f.tarea || '').trim();
        const h = parseNum(f.horas);
        const p = conFijo ? parseDinero(f.precio) : null;
        const clave = `${tipo}|${cat}|${tarea.toUpperCase()}`;
        f.tipoFinal = tipo; f.catFinal = cat; f.tareaFinal = tarea; f.horasFinal = h; f.precioFinal = p;
        if (!tarea) f.estado = 'Falta la tarea';
        else if (!cat) f.estado = 'Falta la categoría';
        else if (!(h > 0)) f.estado = 'Horas inválidas';
        else if (p !== null && !(p > 0)) f.estado = 'Precio fijo inválido';
        else if (existentes.has(clave)) f.estado = 'Ya existe en el tempario';
        else if (vistos.has(clave)) f.estado = 'Repetida en la tabla';
        else f.estado = 'ok';
        vistos.add(clave);
      }
      loteTRevisado = true; pintarLote();
    });
    on(cont, 'click', '[data-accion=guardar]', async (ev, b) => {
      b.disabled = true;
      try {
        const porNombre = new Map(cats.map(c => [c.nombre.toUpperCase(), c.id]));
        const faltan = [...new Set(loteT.map(f => f.catFinal).filter(c => !porNombre.has(c)))];
        if (faltan.length) {
          const nuevas = await Api.insert('categorias_tempario', faltan.map(n => ({ nombre: n })));
          for (const c of nuevas) porNombre.set(c.nombre.toUpperCase(), c.id);
        }
        const creadas = await Api.insert('tempario', loteT.map(f => ({ tipo: f.tipoFinal, categoria_id: porNombre.get(f.catFinal), tarea: f.tareaFinal,
                                                                        horas: f.horasFinal, creado_por: st.usuarioId })));
        // Precios fijos de las filas que lo tienen.
        const conPrecio = loteT.filter(f => f.precioFinal != null);
        let sinPrecio = 0;
        for (const f of conPrecio) {
          const t = creadas.find(x => x.tipo === f.tipoFinal && x.categoria_id === porNombre.get(f.catFinal) && x.tarea.trim().toUpperCase() === f.tareaFinal.toUpperCase());
          try { if (!t) throw new Error(); await Api.rpc('fijar_precio_tempario', { p_tempario_id: t.id, p_precio: Math.round(f.precioFinal * 100) / 100 }); }
          catch (e) { sinPrecio++; }
        }
        toast(`${loteT.length} servicios agregados al tempario` + (sinPrecio ? ` (${sinPrecio} sin el precio fijo: ponéselo en la lista)` : ''), sinPrecio ? 'error' : undefined);
        loteT = [filaVacia()]; loteTRevisado = false; vistaTemp = 'lista'; navegar();
      } catch (e) { toast(errMsg(e), 'error'); b.disabled = false; }
    });
  }, ['ADMINISTRADOR']);

  // ---------------- Usuarios ----------------
  const usuarioDe = u => u.email ? (u.email.endsWith('@' + cfg.dominioUsuarios) ? u.email.split('@')[0] : u.email) : '';
  async function sinFuncion(e) {
    if (e && (e.status === 404 || e.status === 0)) {
      await modal({ titulo: 'Falta activar la creación de usuarios', soloCerrar: true, textoOk: 'Entendido',
        html: `<p>Mientras tanto, creá el usuario en Supabase: <b>Authentication → Users → Add user</b>. Usá como email
          <b>usuario@${esc(cfg.dominioUsuarios)}</b> (por ejemplo juan@${esc(cfg.dominioUsuarios)}), una contraseña y marcá <b>Auto Confirm</b>.</p>
          <p>Después volvé acá: el usuario aparece en la lista para asignarle los roles.</p>` });
      return true;
    }
    return false;
  }

  ruta(/^#\/usuarios$/, async main => {
    const usuarios = await Api.select('usuarios', { select: 'id,nombre,email,activo,responsable_id,numero_mecanico,roles:usuario_roles(rol)', eliminado: 'is.false', order: 'nombre' }).catch(() =>
      Api.select('usuarios', { select: 'id,nombre,activo,responsable_id,numero_mecanico,roles:usuario_roles(rol)', order: 'nombre' }));
    main.innerHTML = `
      <div class="encabezado"><div><h1>Usuarios</h1><div class="sub">Marcá los roles de cada persona. Un usuario puede tener más de un rol.</div></div>
        <div class="acciones"><button class="btn btn-primario" data-accion="nuevo">Nuevo usuario</button></div></div>
      <div class="tabla-caja"><table><thead><tr><th>Nombre</th><th>Usuario</th><th>N° mecánico</th>${ROLES.map(([, t]) => `<th>${t}</th>`).join('')}<th>Activo</th><th>Ayudante de</th><th></th></tr></thead><tbody>
        ${usuarios.map(u => {
          const roles = (u.roles || []).map(r => r.rol);
          const yo = u.id === st.usuarioId;
          return `<tr><td><b>${esc(u.nombre)}</b>${yo ? ' <span class="nota">(vos)</span>' : ''}</td><td>${esc(usuarioDe(u))}</td>
            <td>${u.responsable_id ? `<span class="nota">El de su responsable${(() => { const r = usuarios.find(x => x.id === u.responsable_id); return r && r.numero_mecanico ? ' (N° ' + r.numero_mecanico + ')' : ''; })()}</span>`
              : roles.includes('MECANICO') ? `<input data-numero="${u.id}" value="${u.numero_mecanico || ''}" inputmode="numeric" style="max-width:70px;text-align:right" aria-label="Número de mecánico de ${esc(u.nombre)}">`
              : '<span class="nota">—</span>'}</td>
            ${ROLES.map(([r, t]) => `<td><label class="check"><input type="checkbox" data-u="${u.id}" data-rol="${r}" ${roles.includes(r) ? 'checked' : ''}
              ${yo && r === 'ADMINISTRADOR' ? 'disabled' : ''} aria-label="${t} para ${esc(u.nombre)}"></label></td>`).join('')}
            <td><label class="check"><input type="checkbox" data-activo="${u.id}" ${u.activo ? 'checked' : ''} ${yo ? 'disabled' : ''} aria-label="Activo"></label></td>
            <td><select data-responsable="${u.id}" aria-label="${esc(u.nombre)} es ayudante de" style="min-width:150px">
              <option value="">—</option>${usuarios.filter(x => x.id !== u.id && !x.responsable_id).map(x => `<option value="${x.id}" ${x.id === u.responsable_id ? 'selected' : ''}>${esc(x.nombre)} · ${esc(usuarioDe(x))}</option>`).join('')}
            </select></td>
            <td style="white-space:nowrap"><button class="btn-texto" data-renombrar="${u.id}">Nombre</button>
              <button class="btn-texto" data-clave="${u.id}">Contraseña</button>
              ${yo ? '' : `<button class="btn-texto" data-eliminar="${u.id}" style="color:var(--rojo)">Eliminar</button>`}</td></tr>`;
        }).join('') || '<tr><td colspan="10" class="vacio">Sin usuarios.</td></tr>'}
      </tbody></table></div>
      <div class="nota" style="margin-top:8px">Un usuario sin roles no puede entrar. Desactivar a alguien le quita el acceso por un tiempo. <b>Eliminar</b> lo borra para siempre; lo que hizo en las OT queda guardado con su nombre.</div>
      <div class="nota" style="margin-top:4px"><b>Ayudante de:</b> lo que hace un ayudante figura a nombre de su responsable en todas las pantallas, avisos e informes. Solo vos, en el registro de cada OT, ves que lo hizo el ayudante.</div>
      <div class="nota" style="margin-top:4px"><b>N° mecánico:</b> aparece en cada tarea de la OT (pantalla, hoja impresa y app del mecánico). No se puede repetir. Se habilita al marcar el rol Mecánico. El ayudante usa el número de su responsable.</div>`;

    on(main, 'change', '[data-rol]', async (ev, cb) => {
      try {
        if (cb.checked) await Api.insert('usuario_roles', { usuario_id: cb.dataset.u, rol: cb.dataset.rol });
        else await Api.remove('usuario_roles', { usuario_id: 'eq.' + cb.dataset.u, rol: 'eq.' + cb.dataset.rol });
        toast('Roles actualizados');
        if (cb.dataset.rol === 'MECANICO') navegar();
      } catch (e) { toast(errMsg(e), 'error'); cb.checked = !cb.checked; }
    });
    on(main, 'change', '[data-numero]', async (ev, inp) => {
      const u = usuarios.find(x => x.id === inp.dataset.numero);
      const txt = inp.value.trim();
      const n = txt === '' ? null : Number(txt);
      if (n !== null && !(Number.isInteger(n) && n > 0)) { toast('El número tiene que ser un entero mayor a cero', 'error'); inp.value = u.numero_mecanico || ''; return; }
      const otro = n !== null && usuarios.find(x => x.id !== u.id && x.numero_mecanico === n);
      if (otro) { toast(`El N° ${n} ya lo tiene ${otro.nombre}`, 'error'); inp.value = u.numero_mecanico || ''; return; }
      try {
        await Api.update('usuarios', { id: 'eq.' + u.id }, { numero_mecanico: n });
        u.numero_mecanico = n; toast(n ? `${u.nombre}: mecánico N° ${n}` : `${u.nombre}: sin número`);
      } catch (e) { toast(errMsg(e), 'error'); inp.value = u.numero_mecanico || ''; }
    });
    on(main, 'change', '[data-responsable]', async (ev, sel) => {
      try {
        await Api.update('usuarios', { id: 'eq.' + sel.dataset.responsable }, { responsable_id: sel.value || null });
        toast(sel.value ? 'Guardado: queda como ayudante' : 'Ya no es ayudante'); navegar();
      } catch (e) { toast(errMsg(e), 'error'); navegar(); }
    });
    on(main, 'change', '[data-activo]', async (ev, cb) => {
      try { await Api.update('usuarios', { id: 'eq.' + cb.dataset.activo }, { activo: cb.checked }); toast(cb.checked ? 'Usuario activado' : 'Usuario desactivado'); }
      catch (e) { toast(errMsg(e), 'error'); cb.checked = !cb.checked; }
    });
    on(main, 'click', '[data-renombrar]', async (ev, b) => {
      const u = usuarios.find(x => x.id === b.dataset.renombrar);
      const v = await modal({ titulo: 'Cambiar nombre', textoOk: 'Guardar', campos: [{ id: 'n', label: 'Nombre y apellido', valor: u.nombre, obligatorio: true }] });
      if (!v) return;
      try { await Api.update('usuarios', { id: 'eq.' + u.id }, { nombre: v.n.trim() }); toast('Nombre actualizado'); navegar(); }
      catch (e) { toast(errMsg(e), 'error'); }
    });
    on(main, 'click', '[data-eliminar]', async (ev, b) => {
      const u = usuarios.find(x => x.id === b.dataset.eliminar);
      const ok = await confirmar(`¿Eliminar a ${u.nombre}? Ya no va a poder entrar y desaparece de la lista. Lo que hizo en las OT queda guardado con su nombre. No se puede deshacer.`,
        { titulo: 'Eliminar usuario', textoOk: 'Eliminar' });
      if (!ok) return;
      try { await Api.rpc('eliminar_usuario', { p_id: u.id }); toast('Usuario eliminado: ' + u.nombre); navegar(); }
      catch (e) { toast(errMsg(e), 'error'); }
    });
    on(main, 'click', '[data-clave]', async (ev, b) => {
      const u = usuarios.find(x => x.id === b.dataset.clave);
      const v = await modal({ titulo: 'Nueva contraseña para ' + u.nombre, textoOk: 'Cambiar',
        campos: [{ id: 'p', label: 'Contraseña nueva (mínimo 6 caracteres)', tipo: 'password', autocomplete: 'new-password', obligatorio: true }] });
      if (!v) return;
      if (v.p.length < 6) return toast('La contraseña tiene que tener al menos 6 caracteres', 'error');
      try { await Api.funcion('crear-usuario', { accion: 'password', id: u.id, password: v.p }); toast('Contraseña cambiada'); }
      catch (e) { if (!(await sinFuncion(e))) toast(errMsg(e), 'error'); }
    });
    on(main, 'click', '[data-accion=nuevo]', async () => {
      const v = await modal({ titulo: 'Nuevo usuario', textoOk: 'Crear', campos: [
        { id: 'nombre', label: 'Nombre y apellido', obligatorio: true },
        { id: 'usuario', label: 'Usuario para entrar (ej. juan) o email', obligatorio: true, autocomplete: 'off' },
        { id: 'p', label: 'Contraseña (mínimo 6 caracteres)', tipo: 'password', autocomplete: 'new-password', obligatorio: true },
        { id: 'rol', label: 'Rol', tipo: 'select', opciones: [['MECANICO', 'Mecánico'], ['OFICINA', 'Oficina'], ['DEPOSITO', 'Depósito'],
          ['MECANICO,DEPOSITO', 'Mecánico y Depósito'], ['ADMINISTRADOR', 'Administrador']], valor: 'MECANICO' }] });
      if (!v) return;
      if (v.p.length < 6) return toast('La contraseña tiene que tener al menos 6 caracteres', 'error');
      const usuario = v.usuario.trim().toLowerCase().replace(/\s+/g, '');
      try {
        await Api.funcion('crear-usuario', { accion: 'crear', nombre: v.nombre.trim(), usuario, password: v.p, roles: v.rol.split(',') });
        toast(`Usuario creado: entra con "${usuario}"`); navegar();
      } catch (e) { if (!(await sinFuncion(e))) toast(errMsg(e), 'error'); }
    });
  }, ['ADMINISTRADOR']);

  // ---------------- Reportes ----------------
  let rDesde = '', rHasta = '';
  async function porPartes(ids, fn) {
    const out = [];
    for (let i = 0; i < ids.length; i += 120) out.push(...await fn(ids.slice(i, i + 120)));
    return out;
  }
  ruta(/^#\/reportes$/, async main => {
    if (!rDesde) { const h = hoyISO(); rDesde = h.slice(0, 8) + '01'; rHasta = h; }
    main.innerHTML = `
      <div class="encabezado"><div><h1>Reportes</h1><div class="sub">Por OT ingresadas en el período. Las horas reales son solo para control interno.</div></div></div>
      <form id="f-rep" class="fila-campos" style="align-items:end">
        <div class="campo"><label for="r-desde">Desde</label><input id="r-desde" type="date" value="${rDesde}"></div>
        <div class="campo"><label for="r-hasta">Hasta</label><input id="r-hasta" type="date" value="${rHasta}"></div>
        <div class="campo"><button class="btn btn-primario" type="submit">Ver</button></div>
      </form>
      <div id="r-res"><div class="vacio">Cargando…</div></div>
      <div id="r-pausas"></div>`;
    document.getElementById('f-rep').addEventListener('submit', ev => {
      ev.preventDefault(); rDesde = document.getElementById('r-desde').value; rHasta = document.getElementById('r-hasta').value; navegar(); });

    // Pausas del período (por fecha de la pausa): tiempo perdido por motivo y por mecánico.
    Api.rpc('reporte_pausas', { p_desde: rDesde, p_hasta: rHasta }).then(pausas => {
      const caja = document.getElementById('r-pausas');
      if (!caja) return;
      const sumar = (clave) => {
        const o = {};
        for (const p of pausas) { const k = p[clave] || '—'; const x = o[k] = o[k] || { n: 0, min: 0 }; x.n++; x.min += Number(p.minutos); }
        return Object.entries(o).sort((a, b) => b[1].min - a[1].min);
      };
      const fh = d => d ? new Date(d).toLocaleString('es-AR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : '';
      const tabla = (titulo, filas) => `<div><h3 style="margin:0 0 6px">${titulo}</h3><div class="tabla-caja"><table><thead><tr><th>${titulo === 'Por motivo' ? 'Motivo' : 'Mecánico'}</th><th class="num">Pausas</th><th class="num">Tiempo</th></tr></thead><tbody>
        ${filas.map(([k, x]) => `<tr><td><b>${esc(k)}</b></td><td class="num">${x.n}</td><td class="num">${duracionTexto(x.min)}</td></tr>`).join('') || '<tr><td colspan="3" class="vacio">Sin pausas.</td></tr>'}</tbody></table></div></div>`;
      caja.innerHTML = `<h2 style="margin:22px 0 10px">Pausas de OT en el período</h2>
        <div class="dos-col" style="gap:16px;margin-bottom:12px">${tabla('Por motivo', sumar('motivo'))}${tabla('Por mecánico', sumar('pauso'))}</div>
        <div class="tabla-caja"><table><thead><tr><th>OT</th><th>Motivo</th><th>Pausó</th><th>Desde</th><th>Hasta</th><th class="num">Duración</th><th>Reanudó</th></tr></thead><tbody>
          ${pausas.map(p => `<tr><td><a href="#/ot/${p.ot_id}">${esc(nroOT(p.ot_numero))}</a><div class="nota">${esc(p.dominio || '')} · ${esc(p.cliente || '')}</div></td>
            <td>${esc(p.motivo)}${p.detalle ? `<div class="nota">${esc(p.detalle)}</div>` : ''}</td><td>${esc(p.pauso || '')}</td>
            <td>${fh(p.inicio)}</td><td>${p.fin ? fh(p.fin) : '<b>sigue pausada</b>'}</td><td class="num">${duracionTexto(p.minutos)}</td><td>${esc(p.reanudo || '')}</td></tr>`).join('')
            || '<tr><td colspan="7" class="vacio">No hubo pausas en el período.</td></tr>'}
        </tbody></table></div>`;
    }).catch(e => { const caja = document.getElementById('r-pausas'); if (caja) caja.innerHTML = `<div class="error-box">${esc(errMsg(e))}</div>`; });

    const ots = await Api.select('ordenes_trabajo', {
      select: 'id,numero,estado,cliente:clientes(nombre),tareas:tareas_ot(id,horas_total,estado)',
      and: `(fecha_ingreso.gte.${rDesde},fecha_ingreso.lte.${rHasta})`, estado: 'neq.PRUEBA', order: 'numero' });
    const otIds = ots.map(o => o.id);
    const tareas = ots.flatMap(o => (o.tareas || []).map(t => Object.assign({ ot: o }, t)));
    const tareaPorId = new Map(tareas.map(t => [t.id, t]));
    const [reales, asig] = await Promise.all([
      porPartes(otIds, ids => Api.select('horas_reales', { select: 'tarea_id,mecanico_id,mecanico,horas_reales,responsable_id', ot_id: `in.(${ids.join(',')})` })),
      porPartes(tareas.map(t => t.id), ids => Api.select('asignaciones', { select: 'tarea_id,mecanico_id,terminada_en,usuario:usuarios(nombre:nombre_visible,rid:id_visible)', tarea_id: `in.(${ids.join(',')})` }))
    ]);

    const totalHoras = tareas.reduce((a, t) => a + Number(t.horas_total || 0), 0);
    const porEstado = {};
    for (const o of ots) porEstado[o.estado] = (porEstado[o.estado] || 0) + 1;

    const clientes = {};
    for (const o of ots) {
      const k = o.cliente ? o.cliente.nombre : '—';
      const c = clientes[k] = clientes[k] || { ots: 0, horas: 0, tareas: 0, hechas: 0 };
      c.ots++; for (const t of o.tareas || []) { c.horas += Number(t.horas_total || 0); c.tareas++; if (t.estado === 'HECHA') c.hechas++; }
    }
    const mecs = {};
    // Los ayudantes cuentan para su responsable; una tarea con los dos asignados cuenta una vez.
    const vistas = new Set();
    for (const a of asig) {
      const k = (a.usuario && a.usuario.rid) || a.mecanico_id;
      const m = mecs[k] = mecs[k] || { nombre: a.usuario ? a.usuario.nombre : '', asignadas: 0, terminadas: 0, horasTemp: 0, horasReal: 0 };
      if (vistas.has(k + '|' + a.tarea_id)) { if (a.terminada_en && !m['t' + a.tarea_id]) { m.terminadas++; m['t' + a.tarea_id] = 1; } continue; }
      vistas.add(k + '|' + a.tarea_id);
      m.asignadas++; if (a.terminada_en) { m.terminadas++; m['t' + a.tarea_id] = 1; }
      const t = tareaPorId.get(a.tarea_id); if (t) m.horasTemp += Number(t.horas_total || 0);
    }
    for (const r of reales) {
      const k = r.responsable_id || r.mecanico_id;
      const m = mecs[k] = mecs[k] || { nombre: r.mecanico, asignadas: 0, terminadas: 0, horasTemp: 0, horasReal: 0 };
      m.horasReal += Number(r.horas_reales || 0);
    }
    const pct = (a, b) => b > 0 ? Math.round(a / b * 100) + '%' : '—';

    document.getElementById('r-res').innerHTML = `
      <section class="tarjeta"><h2>Período</h2><div class="datos">
        <div class="dato"><div class="et">OT ingresadas</div><div class="va">${ots.length}</div></div>
        <div class="dato"><div class="et">Horas de tempario</div><div class="va">${num(totalHoras)} h</div></div>
        <div class="dato"><div class="et">Tareas hechas</div><div class="va">${tareas.filter(t => t.estado === 'HECHA').length} de ${tareas.length}</div></div>
        ${Object.entries(porEstado).map(([e, n]) => `<div class="dato"><div class="et">${esc(e)}</div><div class="va">${n}</div></div>`).join('')}
      </div></section>
      <h2 style="margin:18px 0 10px">Por mecánico</h2>
      <div class="tabla-caja"><table><thead><tr><th>Mecánico</th><th class="num">Tareas asignadas</th><th class="num">Terminadas</th>
        <th class="num">Horas tempario</th><th class="num">Horas reales</th><th class="num">Real / tempario</th></tr></thead><tbody>
        ${Object.values(mecs).sort((a, b) => a.nombre.localeCompare(b.nombre)).map(m => `<tr><td><b>${esc(m.nombre)}</b></td><td class="num">${m.asignadas}</td>
          <td class="num">${m.terminadas}</td><td class="num">${num(m.horasTemp)}</td><td class="num">${num(m.horasReal)}</td><td class="num">${pct(m.horasReal, m.horasTemp)}</td></tr>`).join('')
          || '<tr><td colspan="6" class="vacio">Sin datos en el período.</td></tr>'}</tbody></table></div>
      <div class="nota" style="margin-top:6px">En tareas compartidas, las horas de tempario cuentan para los dos mecánicos. Menos de 100% = más rápido que el tempario.</div>
      <h2 style="margin:18px 0 10px">Por cliente</h2>
      <div class="tabla-caja"><table><thead><tr><th>Cliente</th><th class="num">OT</th><th class="num">Tareas</th><th class="num">Hechas</th><th class="num">Horas tempario</th></tr></thead><tbody>
        ${Object.entries(clientes).sort((a, b) => b[1].horas - a[1].horas).map(([n, c]) => `<tr><td><b>${esc(n)}</b></td><td class="num">${c.ots}</td>
          <td class="num">${c.tareas}</td><td class="num">${c.hechas}</td><td class="num">${num(c.horas)}</td></tr>`).join('')
          || '<tr><td colspan="5" class="vacio">Sin datos en el período.</td></tr>'}</tbody></table></div>`;
  }, ['ADMINISTRADOR']);
})();
