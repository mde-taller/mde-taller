// MDE · Taller — Cuentas corrientes de clientes (Oficina y Administrador).
//   #/cuentas                    listado de deudores con indicadores
//   #/cuenta/:cliente            estado de cuenta (libro mayor), pagos, ajustes, imputaciones
//   #/cuenta-resumen/:cliente    resumen para el cliente: PDF, Excel y WhatsApp
// Se apoya en los pasos 31 y 32 de la base (31_cuentas_corrientes.sql y 32_vencimiento_y_fecha_ingreso.sql).
window.Cuentas = (() => {
  const { esc, num, fecha, hoyISO, esAdmin, errMsg, toast, ruta, on, navegar, ir, nroOT, cfg, st, ICONOS, abrirCalendario } = App;

  // ---------------- Utilidades ----------------
  const pesos = n => '$ ' + Number(n || 0).toLocaleString('es-AR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const cent = x => Math.round(Number(x || 0) * 100);
  const r2 = x => Math.round(Number(x || 0) * 100) / 100;
  // Importe escrito a mano: "12.500,50", "12500,5", "12.500" (punto de miles) o "12500.5".
  const parseImporte = s => {
    s = String(s == null ? '' : s).replace(/\$/g, '').replace(/\s+/g, '');
    if (!s) return null;
    if (s.includes(',')) return Number(s.replace(/\./g, '').replace(',', '.'));
    if (/^\d{1,3}(\.\d{3})+$/.test(s)) return Number(s.replace(/\./g, ''));
    return Number(s);
  };
  const importeTexto = n => n == null || isNaN(n) ? '' : Number(n).toLocaleString('es-AR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const sumarDias = (iso, dias) => { const d = new Date(iso + 'T00:00:00'); d.setDate(d.getDate() + Number(dias || 0)); return d.toLocaleDateString('sv-SE'); };
  const diasEntre = (desde, hasta) => Math.round((new Date(hasta + 'T00:00:00') - new Date(desde + 'T00:00:00')) / 86400000);
  const fechaCorta = d => d ? new Date(d.length === 10 ? d + 'T00:00:00' : d).toLocaleDateString('es-AR', { day: '2-digit', month: '2-digit' }) : '';

  const falta31 = e => /cc_resumen|cc_estado_cuenta|cc_total_ot|facturar_ot|movimientos_cuenta_corriente|schema cache|Could not find the function/i.test(errMsg(e));
  const AVISO_PASO31 = `<div class="aviso-box">Para usar Cuentas corrientes falta correr en Supabase el paso 31 de la base de datos
    (<b>base-de-datos/31_cuentas_corrientes.sql</b>).</div>`;

  const MEDIOS = [['TRANSFERENCIA', 'Transferencia'], ['EFECTIVO', 'Efectivo'], ['CHEQUE', 'Cheque'], ['TARJETA', 'Tarjeta'], ['OTRO', 'Otro']];
  const textoMedio = m => (MEDIOS.find(x => x[0] === m) || [m, m || ''])[1];
  const TIPOS = { CARGO: 'Cargo', PAGO: 'Pago', NOTA_CREDITO: 'Nota de crédito', AJUSTE: 'Ajuste' };

  // Lo que le falta cubrir a un cargo / lo que le queda sin aplicar a un pago o crédito.
  const pendiente = m => m.anulado || !(Number(m.debe) > 0) ? 0 : r2(Number(m.debe) - Number(m.saldado));
  const libre = m => m.anulado || !(Number(m.haber) > 0) ? 0 : r2(Number(m.haber) - Number(m.saldado));
  // Nombre corto de un movimiento: "OT-001496" o "Pago 05/12 · TRF 555".
  const nombreCorto = m => m.ot_numero ? nroOT(m.ot_numero)
    : `${TIPOS[m.tipo] || m.tipo} ${fechaCorta(m.fecha)}${m.referencia ? ' · ' + m.referencia : ''}`;

  // Concepto sin "OT-xxxx" ni "Patente ..." (ya están en sus columnas).
  const conceptoSinOT = m => !m.ot_id ? m.concepto
    : String(m.concepto).split(' · ').filter(p => p !== nroOT(m.ot_numero) && !/^Patente /.test(p)).join(' · ') || m.concepto;

  // Color y texto del estado. Verde: saldado · Amarillo: pendiente o parcial · Rojo: vencido.
  function estadoMov(m, hoy) {
    if (m.anulado) return { chip: 'oscuro', texto: 'Anulado', fila: 'cc-anulado' };
    if (Number(m.debe) > 0) {
      const p = pendiente(m);
      if (m.estado === 'SALDADO' || p <= 0) return { chip: 'verde', texto: 'Saldado', fila: 'cc-verde' };
      if (m.estado === 'VENCIDO') {
        const d = m.vencimiento ? diasEntre(m.vencimiento, hoy) : 0;
        return { chip: 'rojo', texto: 'Vencido', fila: 'cc-rojo', sub: `${d === 1 ? 'Hace 1 día' : `Hace ${d} días`}${Number(m.saldado) > 0 ? ' · falta ' + pesos(p) : ''}` };
      }
      if (m.estado === 'PARCIAL') return { chip: 'ambar', texto: 'Parcial', fila: 'cc-amarillo', sub: `Falta ${pesos(p)}` };
      return { chip: 'ambar', texto: 'Pendiente', fila: 'cc-amarillo', sub: m.vencimiento ? `Vence en ${diasEntre(hoy, m.vencimiento)} días` : '' };
    }
    const l = libre(m);
    if (l <= 0) return { chip: 'verde', texto: 'Aplicado', fila: 'cc-verde' };
    return { chip: 'celeste', texto: 'A favor', fila: 'cc-favor', sub: `Sin imputar ${pesos(l)}` };
  }

  // Detalle de un error de límite de crédito (viene en details como JSON).
  function datosLimite(e) {
    if (!e || e.hint !== 'LIMITE_CREDITO') return null;
    try { return JSON.parse(e.details); } catch (x) { return {}; }
  }
  const textoLimite = x => `Saldo actual ${pesos(x.saldo)} + este cargo ${pesos(x.cargo)} = ${pesos(Number(x.saldo) + Number(x.cargo))}. ` +
    `El límite es ${pesos(x.limite)}: se pasa por ${pesos(x.exceso)}.`;

  // ---------------- Ventana propia (queda abierta hasta que la acción sale bien) ----------------
  // alAceptar(raiz, mostrarError) → valor para cerrar; false / undefined = queda abierta.
  function dialogo({ titulo, cuerpo, textoOk = 'Guardar', textoCancelar = 'Cancelar', peligro, ancho, alAbrir, alAceptar }) {
    return new Promise(resolve => {
      const fondo = document.createElement('div');
      fondo.className = 'modal-fondo';
      fondo.innerHTML = `<div class="modal${ancho ? ' modal-ancho' : ''}" role="dialog" aria-modal="true" aria-labelledby="d-titulo">
        <h2 id="d-titulo">${esc(titulo)}</h2>${cuerpo}
        <div class="error-box oculto" data-d="error" role="alert"></div>
        <div class="acciones"><button type="button" class="btn" data-d="no">${esc(textoCancelar)}</button>
          <button type="button" class="btn ${peligro ? 'btn-peligro' : 'btn-primario'}" data-d="si">${esc(textoOk)}</button></div></div>`;
      document.body.appendChild(fondo);
      const err = fondo.querySelector('[data-d=error]');
      const btnSi = fondo.querySelector('[data-d=si]');
      const mostrarError = m => { err.textContent = m || ''; err.classList.toggle('oculto', !m); if (m) err.scrollIntoView({ block: 'nearest' }); };
      let ocupado = false, cerrado = false;
      const cerrar = v => { if (cerrado) return; cerrado = true; fondo.remove(); document.removeEventListener('keydown', tecla, true); resolve(v); };
      const aceptar = async () => {
        if (ocupado) return;
        ocupado = true; btnSi.disabled = true; mostrarError('');
        try {
          const r = await alAceptar(fondo, mostrarError);
          if (r !== undefined && r !== false) cerrar(r);
        } catch (e) { mostrarError(errMsg(e)); }
        finally { ocupado = false; btnSi.disabled = false; }
      };
      function tecla(ev) {
        if (!fondo.isConnected) return;
        if (ev.key === 'Escape') { ev.stopPropagation(); cerrar(null); }
        else if (ev.key === 'Enter' && fondo.contains(ev.target) && !['TEXTAREA', 'BUTTON'].includes(ev.target.tagName) && ev.target.type !== 'checkbox') {
          ev.preventDefault(); ev.stopPropagation(); aceptar();
        }
      }
      document.addEventListener('keydown', tecla, true);
      fondo.addEventListener('click', ev => {
        if (ev.target === fondo) return cerrar(null);
        const b = ev.target.closest('[data-d]');
        if (!b || b.tagName !== 'BUTTON') return;
        if (b.dataset.d === 'no') cerrar(null); else if (b.dataset.d === 'si') aceptar();
      });
      const api = { fondo, btnSi, mostrarError, cerrar };
      if (alAbrir) alAbrir(fondo, api);
      const primero = fondo.querySelector('input:not([type=checkbox]):not([disabled]), select, textarea');
      (primero || btnSi).focus();
    });
  }
  const valor = (raiz, sel) => { const el = raiz.querySelector(sel); return el ? el.value : ''; };

  // ---------------- Fecha de vencimiento elegida con calendario ----------------
  // Arranca en fecha + plazo del cliente; si se cambia a mano, queda la fecha exacta que se eligió.
  const htmlVencimiento = id => `<div class="campo"><label for="${id}" class="obligatorio">Fecha de vencimiento</label>
      <input id="${id}" type="date">
      <div class="nota" id="${id}-nota"></div>
      <button type="button" class="btn-texto oculto" id="${id}-plazo" style="align-self:flex-start;text-align:left;padding:0"></button></div>`;
  // desde(): fecha desde la que corre el plazo · plazo(): días del cliente · elegido: fecha ya elegida antes.
  function activarVencimiento(raiz, id, { desde, plazo, hoy, elegido, alCambiar }) {
    const inp = raiz.querySelector('#' + id), nota = raiz.querySelector('#' + id + '-nota'), btn = raiz.querySelector('#' + id + '-plazo');
    let aMano = !!elegido;
    const delPlazo = () => sumarDias(desde(), plazo());
    const dias = n => n === 1 ? '1 día' : n + ' días';
    const pintar = () => {
      const v = inp.value, p = delPlazo();
      nota.style.color = '';
      if (!v) nota.textContent = 'Elegí la fecha en el calendario.';
      else if (v < hoy) { nota.style.color = 'var(--rojo)'; nota.textContent = 'Esa fecha ya pasó: la deuda queda vencida desde que la cargás.'; }
      else {
        const n = diasEntre(desde(), v);
        nota.textContent = v === p ? `Es el plazo del cliente: ${dias(plazo())}.` : n >= 0 ? `A ${dias(n)} de plazo.` : '';
      }
      btn.classList.toggle('oculto', v === p);
      btn.textContent = `Usar el plazo del cliente: ${dias(plazo())} (${fecha(p)})`;
    };
    const poner = v => { inp.value = v; pintar(); if (alCambiar) alCambiar(); };
    inp.addEventListener('input', () => { aMano = true; pintar(); if (alCambiar) alCambiar(); });
    btn.addEventListener('click', () => { aMano = false; poner(delPlazo()); });
    abrirCalendario(inp);
    poner(elegido || delPlazo());
    return {
      valor: () => inp.value,
      // Cambió la fecha de base: si no se eligió una a mano, se recalcula con el plazo.
      recalcular: () => { if (aMano) pintar(); else poner(delPlazo()); },
      reiniciar: v => { aMano = !!v; poner(v || delPlazo()); },
      error: () => {
        if (!inp.value) return 'Elegí la fecha de vencimiento.';
        return Math.abs(diasEntre(hoy, inp.value)) > 1825 ? 'Revisá el año de la fecha de vencimiento.' : '';
      }
    };
  }

  // ---------------- Imputación de un pago o crédito ----------------
  // cargos: [{id, etiqueta, pendiente, vencido}] en orden de antigüedad.
  function htmlImputacion(cargos, conCuenta = true) {
    return `<div class="campo"><label for="i-modo">¿A qué deuda se aplica?</label>
        <select id="i-modo">
          <option value="auto">Automático: a los cargos más viejos</option>
          ${cargos.length ? '<option value="elegir">Elegir a qué cargos</option>' : ''}
          ${conCuenta ? '<option value="cuenta">Dejarlo a cuenta (sin imputar)</option>' : ''}
        </select></div>
      <div id="i-lista" class="cc-imp-lista oculto">${cargos.map(c => `
        <label class="cc-imp-fila">
          <input type="checkbox" data-imp="${c.id}" aria-label="Imputar a ${esc(c.etiqueta)}">
          <span><b>${esc(c.etiqueta)}</b>${c.vencido ? ' <span class="chip rojo">Vencido</span>' : ''}
            <span class="nota" style="display:block">${esc(c.detalle || '')} · Debe ${pesos(c.pendiente)}</span></span>
          <input class="cc-imp-monto" data-monto="${c.id}" inputmode="decimal" placeholder="0,00" aria-label="Importe para ${esc(c.etiqueta)}">
        </label>`).join('')}</div>
      <div id="i-res" class="cc-imp-res nota"></div>`;
  }
  // Devuelve { leer(): null | [] | [{id, monto}], validar(): texto de error | '' }.
  function activarImputacion(raiz, cargos, montoTotal, preseleccion) {
    const modo = raiz.querySelector('#i-modo'), lista = raiz.querySelector('#i-lista'), res = raiz.querySelector('#i-res');
    const elegidos = () => cargos.map(c => {
      const cb = raiz.querySelector(`[data-imp="${c.id}"]`), inp = raiz.querySelector(`[data-monto="${c.id}"]`);
      return { c, marcado: cb && cb.checked, monto: inp ? parseImporte(inp.value) : null };
    });
    const refrescar = () => {
      const total = montoTotal();
      lista.classList.toggle('oculto', modo.value !== 'elegir');
      if (!(total > 0)) { res.textContent = 'Escribí el importe para ver a qué deuda se aplica.'; return; }
      if (modo.value === 'cuenta') { res.innerHTML = `Queda <b>${pesos(total)}</b> a favor del cliente. Se aplica solo al próximo cargo.`; return; }
      if (modo.value === 'auto') {
        let resto = cent(total); const partes = [];
        for (const c of cargos) {
          if (resto <= 0) break;
          const x = Math.min(resto, cent(c.pendiente));
          partes.push(`${esc(c.etiqueta)}: ${pesos(x / 100)}${x < cent(c.pendiente) ? ' (parcial)' : ''}`);
          resto -= x;
        }
        res.innerHTML = (partes.length ? 'Cubre: ' + partes.join(' · ') : 'No hay cargos pendientes.') +
          (resto > 0 ? ` · Queda <b>${pesos(resto / 100)}</b> a favor del cliente.` : '');
        return;
      }
      const usado = elegidos().filter(x => x.marcado && x.monto > 0).reduce((a, x) => a + cent(x.monto), 0);
      const sobra = cent(total) - usado;
      res.innerHTML = `Imputado ${pesos(usado / 100)} de ${pesos(total)}` +
        (sobra > 0 ? ` · Queda <b>${pesos(sobra / 100)}</b> a favor del cliente.` : sobra < 0 ? ` · <b style="color:var(--rojo)">Te pasaste por ${pesos(-sobra / 100)}</b>` : '');
    };
    lista.addEventListener('change', ev => {
      const cb = ev.target.closest('[data-imp]');
      if (!cb) return;
      const inp = raiz.querySelector(`[data-monto="${cb.dataset.imp}"]`);
      if (cb.checked && !parseImporte(inp.value)) {
        const c = cargos.find(x => String(x.id) === cb.dataset.imp);
        const usado = elegidos().filter(x => x.marcado && x.c.id !== c.id && x.monto > 0).reduce((a, x) => a + cent(x.monto), 0);
        const disp = Math.max(0, cent(montoTotal()) - usado);
        inp.value = importeTexto(Math.min(cent(c.pendiente), disp || cent(c.pendiente)) / 100);
      }
      if (!cb.checked) inp.value = '';
      refrescar();
    });
    lista.addEventListener('input', ev => {
      const inp = ev.target.closest('[data-monto]');
      if (inp) { const cb = raiz.querySelector(`[data-imp="${inp.dataset.monto}"]`); if (cb) cb.checked = !!parseImporte(inp.value); }
      refrescar();
    });
    modo.addEventListener('change', refrescar);
    if (preseleccion && preseleccion.length) {
      modo.value = 'elegir';
      for (const p of preseleccion) {
        const cb = raiz.querySelector(`[data-imp="${p.id}"]`), inp = raiz.querySelector(`[data-monto="${p.id}"]`);
        if (cb) { cb.checked = true; inp.value = importeTexto(p.monto); }
      }
    }
    refrescar();
    return {
      refrescar,
      leer: () => modo.value === 'auto' ? null : modo.value === 'cuenta' ? []
        : elegidos().filter(x => x.marcado && x.monto > 0).map(x => ({ id: x.c.id, monto: r2(x.monto) })),
      validar: () => {
        if (modo.value !== 'elegir') return '';
        const sel = elegidos().filter(x => x.marcado);
        if (!sel.length) return 'Marcá al menos un cargo, o elegí la imputación automática.';
        for (const x of sel) {
          if (!(x.monto > 0)) return `Escribí el importe para ${x.c.etiqueta}.`;
          if (cent(x.monto) > cent(x.c.pendiente)) return `${x.c.etiqueta} debe ${pesos(x.c.pendiente)}: no se le puede imputar ${pesos(x.monto)}.`;
        }
        const usado = sel.reduce((a, x) => a + cent(x.monto), 0);
        if (usado > cent(montoTotal())) return `Lo imputado (${pesos(usado / 100)}) supera el importe (${pesos(montoTotal())}).`;
        return '';
      }
    };
  }
  // Cargos pendientes de una cuenta, para imputar. extra: lo que ya tiene imputado un pago que se va a rehacer.
  function cargosPendientes(movs, hoy, extra) {
    return movs.filter(m => !m.anulado && Number(m.debe) > 0)
      .map(m => ({ m, p: r2(pendiente(m) + ((extra && extra.get(m.id)) || 0)) }))
      .filter(x => x.p > 0)
      .map(({ m, p }) => ({ id: m.id, etiqueta: nombreCorto(m), pendiente: p, vencido: m.vencimiento && m.vencimiento < hoy && p > 0,
                            detalle: [fecha(m.fecha), m.dominio, m.vencimiento ? 'vence ' + fecha(m.vencimiento) : ''].filter(Boolean).join(' · ') }));
  }

  // ---------------- Acciones sobre una cuenta ----------------
  async function registrarPago(d, preseleccion) {
    const hoy = d.hoy;
    const cargos = cargosPendientes(d.movimientos, hoy);
    const deuda = cargos.reduce((a, c) => a + cent(c.pendiente), 0) / 100;
    const sugerido = preseleccion ? preseleccion.reduce((a, p) => a + cent(p.monto), 0) / 100 : null;
    let imp;
    const r = await dialogo({
      titulo: 'Registrar pago · ' + d.cliente.nombre, textoOk: 'Registrar pago', ancho: true,
      cuerpo: `<p class="nota" style="margin-top:0">Deuda pendiente: <b>${pesos(deuda)}</b>${cargos.some(c => c.vencido) ? ' · hay cargos vencidos' : ''}.</p>
        <div class="fila-campos">
          <div class="campo"><label for="p-monto" class="obligatorio">Importe</label><input id="p-monto" inputmode="decimal" autocomplete="off" value="${esc(importeTexto(sugerido))}" placeholder="0,00"></div>
          <div class="campo"><label for="p-fecha" class="obligatorio">Fecha del pago</label><input id="p-fecha" type="date" value="${esc(hoy)}" max="${esc(hoy)}"></div>
        </div>
        <div class="fila-campos">
          <div class="campo"><label for="p-medio" class="obligatorio">Medio de pago</label>
            <select id="p-medio">${MEDIOS.map(([v, t]) => `<option value="${v}">${esc(t)}</option>`).join('')}</select></div>
          <div class="campo"><label for="p-ref">N° de recibo, cheque u operación</label><input id="p-ref" autocomplete="off"></div>
        </div>
        <div class="fila-campos">
          <div class="campo"><label for="p-veh">Vehículo (opcional)</label>
            <select id="p-veh"><option value="">Sin vehículo</option>${d.unidades.map(u => `<option value="${u.id}">${esc(u.dominio)}${u.interno ? ' · INT ' + esc(u.interno) : ''}</option>`).join('')}</select></div>
          <div class="campo"><label for="p-obs">Observaciones</label><input id="p-obs" autocomplete="off"></div>
        </div>
        ${htmlImputacion(cargos)}`,
      alAbrir: raiz => {
        imp = activarImputacion(raiz, cargos, () => parseImporte(valor(raiz, '#p-monto')), preseleccion);
        raiz.querySelector('#p-monto').addEventListener('input', imp.refrescar);
        if (deuda > 0 && !preseleccion) {
          const b = document.createElement('button');
          b.type = 'button'; b.className = 'btn-texto'; b.textContent = 'Toda la deuda (' + pesos(deuda) + ')';
          b.style.alignSelf = 'flex-start';
          b.addEventListener('click', () => { raiz.querySelector('#p-monto').value = importeTexto(deuda); imp.refrescar(); });
          raiz.querySelector('#p-monto').closest('.campo').appendChild(b);
        }
      },
      alAceptar: async (raiz, mostrarError) => {
        const monto = parseImporte(valor(raiz, '#p-monto'));
        if (!(monto > 0)) return mostrarError('Escribí el importe del pago.'), false;
        const f = valor(raiz, '#p-fecha');
        if (!f) return mostrarError('Elegí la fecha del pago.'), false;
        if (f > hoy) return mostrarError('La fecha del pago no puede ser posterior a hoy.'), false;
        const e = imp.validar();
        if (e) return mostrarError(e), false;
        const args = { p_cliente_id: d.cliente.id, p_monto: r2(monto), p_medio: valor(raiz, '#p-medio'), p_fecha: f,
                       p_referencia: valor(raiz, '#p-ref').trim() || null, p_vehiculo_id: Number(valor(raiz, '#p-veh')) || null,
                       p_observaciones: valor(raiz, '#p-obs').trim() || null };
        const lista = imp.leer();
        if (lista !== null) args.p_imputaciones = lista;
        return await Api.rpc('cc_registrar_pago', args);
      }
    });
    if (!r) return false;
    toast(`Pago registrado${Number(r.imputado) > 0 ? ': imputado ' + pesos(r.imputado) : ''}${Number(r.a_favor) > 0 ? ' · ' + pesos(r.a_favor) + ' a favor' : ''}`);
    return true;
  }

  async function registrarAjuste(d) {
    const hoy = d.hoy;
    const cargos = cargosPendientes(d.movimientos, hoy);
    let imp, venc;
    const TIPOS_AJ = [['NC', 'Nota de crédito (baja la deuda)'], ['HABER', 'Ajuste a favor del cliente (baja la deuda)'],
                      ['DEBE', 'Ajuste a cargo del cliente (sube la deuda) · ej. saldo inicial']];
    const r = await dialogo({
      titulo: 'Ajuste manual · ' + d.cliente.nombre, textoOk: 'Guardar ajuste', ancho: true,
      cuerpo: `<div class="campo"><label for="a-tipo" class="obligatorio">Tipo</label>
          <select id="a-tipo">${TIPOS_AJ.map(([v, t]) => `<option value="${v}">${esc(t)}</option>`).join('')}</select></div>
        <div class="fila-campos">
          <div class="campo"><label for="a-monto" class="obligatorio">Importe</label><input id="a-monto" inputmode="decimal" autocomplete="off" placeholder="0,00"></div>
          <div class="campo"><label for="a-fecha" class="obligatorio">Fecha</label><input id="a-fecha" type="date" value="${esc(hoy)}" max="${esc(hoy)}"></div>
        </div>
        <div class="campo"><label for="a-concepto" class="obligatorio">Concepto</label><input id="a-concepto" autocomplete="off" placeholder="Ej.: Descuento acordado en OT-001496"></div>
        <div class="fila-campos">
          <div class="campo"><label for="a-ref">Comprobante</label><input id="a-ref" autocomplete="off" placeholder="N° de NC o de factura"></div>
          <div class="campo"><label for="a-veh">Vehículo (opcional)</label>
            <select id="a-veh"><option value="">Sin vehículo</option>${d.unidades.map(u => `<option value="${u.id}">${esc(u.dominio)}</option>`).join('')}</select></div>
        </div>
        <div id="a-debe" class="oculto">${htmlVencimiento('a-venc')}
          <div class="nota" style="margin-bottom:10px">Suma deuda. Si el cliente tiene saldo a favor, se usa para cubrirla.</div></div>
        <div id="a-imp">${htmlImputacion(cargos)}</div>`,
      alAbrir: raiz => {
        imp = activarImputacion(raiz, cargos, () => parseImporte(valor(raiz, '#a-monto')));
        const tipo = raiz.querySelector('#a-tipo');
        venc = activarVencimiento(raiz, 'a-venc', { desde: () => valor(raiz, '#a-fecha') || hoy, plazo: () => d.cliente.dias_plazo_pago, hoy });
        const cambiar = () => {
          const debe = tipo.value === 'DEBE';
          raiz.querySelector('#a-imp').classList.toggle('oculto', debe);
          raiz.querySelector('#a-concepto').placeholder = debe ? 'Ej.: Saldo inicial al 30/11/2026' : tipo.value === 'NC' ? 'Ej.: NC por descuento en OT-001496' : 'Ej.: Redondeo';
          raiz.querySelector('#a-debe').classList.toggle('oculto', !debe);
          venc.recalcular();
        };
        tipo.addEventListener('change', cambiar);
        raiz.querySelector('#a-fecha').addEventListener('change', cambiar);
        raiz.querySelector('#a-monto').addEventListener('input', imp.refrescar);
        cambiar();
      },
      alAceptar: async (raiz, mostrarError) => {
        const tipo = valor(raiz, '#a-tipo');
        const monto = parseImporte(valor(raiz, '#a-monto'));
        if (!(monto > 0)) return mostrarError('Escribí el importe.'), false;
        const concepto = valor(raiz, '#a-concepto').trim();
        if (!concepto) return mostrarError('Escribí el concepto del ajuste.'), false;
        const f = valor(raiz, '#a-fecha');
        if (!f || f > hoy) return mostrarError('Elegí una fecha que no sea posterior a hoy.'), false;
        const e = tipo === 'DEBE' ? venc.error() : imp.validar();
        if (e) return mostrarError(e), false;
        const args = { p_cliente_id: d.cliente.id, p_tipo: tipo === 'NC' ? 'NOTA_CREDITO' : 'AJUSTE', p_sentido: tipo === 'DEBE' ? 'DEBE' : 'HABER',
                       p_monto: r2(monto), p_concepto: concepto, p_fecha: f, p_referencia: valor(raiz, '#a-ref').trim() || null,
                       p_vehiculo_id: Number(valor(raiz, '#a-veh')) || null };
        if (tipo === 'DEBE') args.p_vencimiento = venc.valor();
        else { const lista = imp.leer(); if (lista !== null) args.p_imputaciones = lista; }
        return await Api.rpc('cc_registrar_ajuste', args);
      }
    });
    if (!r) return false;
    toast('Ajuste guardado');
    return true;
  }

  // Imputar lo que le queda a un pago (o rehacer cómo está imputado).
  async function imputar(d, m, rehacer) {
    const hoy = d.hoy;
    const ya = new Map();
    if (rehacer) for (const i of m.imputaciones) ya.set(i.otro_id, r2((ya.get(i.otro_id) || 0) + Number(i.monto)));
    const cargos = cargosPendientes(d.movimientos, hoy, ya);
    const disponible = rehacer ? Number(m.haber) : libre(m);
    if (!cargos.length) { toast('No hay cargos pendientes para imputar', 'error'); return false; }
    let imp;
    const r = await dialogo({
      titulo: (rehacer ? 'Rehacer imputación · ' : 'Imputar · ') + nombreCorto(m), textoOk: 'Imputar', ancho: true,
      cuerpo: `<p class="nota" style="margin-top:0">${esc(m.concepto)} · ${rehacer ? `total ${pesos(m.haber)}` : `sin imputar ${pesos(disponible)}`}.
          ${rehacer ? 'Se borra cómo estaba imputado y se imputa de nuevo.' : ''}</p>${htmlImputacion(cargos, false)}`,
      alAbrir: raiz => { imp = activarImputacion(raiz, cargos, () => disponible); },
      alAceptar: async (raiz, mostrarError) => {
        const e = imp.validar();
        if (e) return mostrarError(e), false;
        const args = { p_haber_id: m.id, p_rehacer: !!rehacer };
        const lista = imp.leer();
        if (lista !== null) args.p_imputaciones = lista;
        return await Api.rpc('cc_imputar_saldo', args);
      }
    });
    if (!r) return false;
    toast(`Imputado ${pesos(r.imputado)}${Number(r.a_favor) > 0 ? ' · quedan ' + pesos(r.a_favor) + ' a favor' : ''}`);
    return true;
  }

  async function anular(m) {
    const explica = Number(m.debe) > 0
      ? (m.ot_id ? 'Los pagos que lo cubrían quedan a favor del cliente (y se aplican a otros cargos pendientes). La OT queda facturada sin cargo: se puede volver a cargar.'
                 : 'Los pagos que lo cubrían quedan a favor del cliente (y se aplican a otros cargos pendientes).')
      : 'Los cargos que cubría vuelven a quedar pendientes.';
    const r = await dialogo({
      titulo: 'Anular ' + (TIPOS[m.tipo] || '').toLowerCase(), textoOk: 'Anular', peligro: true,
      cuerpo: `<p style="margin-top:0"><b>${esc(m.concepto)}</b><br>${pesos(Number(m.debe) || Number(m.haber))} · ${fecha(m.fecha)}</p>
        <p class="nota">Queda en el estado de cuenta tachado y deja de sumar. ${esc(explica)}</p>
        <div class="campo"><label for="an-motivo" class="obligatorio">¿Por qué se anula?</label><textarea id="an-motivo"></textarea></div>`,
      alAceptar: async (raiz, mostrarError) => {
        const motivo = valor(raiz, '#an-motivo').trim();
        if (!motivo) return mostrarError('Escribí por qué se anula.'), false;
        return await Api.rpc('cc_anular_movimiento', { p_id: m.id, p_motivo: motivo });
      }
    });
    if (!r) return false;
    toast('Movimiento anulado');
    return true;
  }

  async function condiciones(d) {
    const c = d.cliente;
    const r = await dialogo({
      titulo: 'Condiciones de cuenta corriente', textoOk: 'Guardar',
      cuerpo: `<p class="nota" style="margin-top:0"><b>${esc(c.nombre)}</b>${c.paga_60_dias ? ' · paga a 60 días' : ''}</p>
        <div class="campo"><label for="c-lim">Límite de crédito (con IVA)</label><input id="c-lim" inputmode="decimal" autocomplete="off" value="${esc(importeTexto(c.limite_credito))}" placeholder="Sin límite">
          <div class="nota">Deuda máxima permitida. Vacío = sin límite. Si un cargo nuevo lo supera, lo tiene que autorizar el Administrador.</div></div>
        <div class="campo"><label for="c-dias" class="obligatorio">Días de plazo de pago</label><input id="c-dias" type="number" min="0" max="365" inputmode="numeric" value="${esc(c.dias_plazo_pago)}">
          <div class="nota">Es el vencimiento que se propone en los cargos nuevos (se puede cambiar en cada factura). Los que ya están cargados mantienen el suyo.</div></div>
        <div class="campo"><label for="c-hab">Cuenta corriente</label>
          <select id="c-hab"><option value="SI" ${c.habilitada ? 'selected' : ''}>Habilitada: se le puede facturar a cuenta corriente</option>
            <option value="NO" ${c.habilitada ? '' : 'selected'}>Bloqueada: no admite cargos nuevos (solo contado)</option></select></div>`,
      alAceptar: async (raiz, mostrarError) => {
        const limTxt = valor(raiz, '#c-lim').trim();
        const lim = limTxt ? parseImporte(limTxt) : null;
        if (limTxt && !(lim >= 0)) return mostrarError('El límite no es un importe válido.'), false;
        const dias = Number(valor(raiz, '#c-dias'));
        if (!Number.isInteger(dias) || dias < 0 || dias > 365) return mostrarError('Los días de plazo tienen que ser un número entre 0 y 365.'), false;
        await Api.rpc('cc_condiciones_cliente', { p_cliente_id: c.id, p_limite: lim == null ? null : r2(lim), p_dias: dias, p_habilitada: valor(raiz, '#c-hab') === 'SI' });
        return true;
      }
    });
    if (!r) return false;
    toast('Condiciones guardadas');
    return true;
  }

  // Detalle de los importes de una OT (para facturar o cargar).
  function htmlTotales(t) {
    return `<div class="oc-totales" style="margin:0 0 12px auto">
        <div><span>Mano de obra</span><b>${pesos(t.mano_obra)}</b></div>
        <div><span>Repuestos</span><b>${pesos(t.repuestos)}</b></div>
        <div><span>Subtotal sin IVA</span><b>${pesos(t.neto)}</b></div>
        <div><span>IVA 21 %</span><b>${pesos(t.iva)}</b></div>
        <div class="total"><span>Total de la OT</span><b>${pesos(t.total)}</b></div></div>
      ${Number(t.sin_precio) ? `<div class="aviso-box">Hay ${t.sin_precio === 1 ? '1 repuesto' : t.sin_precio + ' repuestos'} sin precio: el total no ${t.sin_precio === 1 ? 'lo' : 'los'} incluye. Ponéle precio en la OT o corregí el importe a cargar.</div>` : ''}
      ${t.sin_valor_hora ? '<div class="aviso-box">Falta el valor hora de mano de obra: el total no incluye las tareas por hora.</div>' : ''}`;
  }
  // Situación de la cuenta del cliente frente a un cargo nuevo.
  function htmlSituacion(cli, monto, hoy, vence) {
    const saldo = Number(cli.saldo), lim = cli.limite_credito == null ? null : Number(cli.limite_credito);
    const despues = r2(saldo + (Number(monto) || 0));
    const excede = lim != null && despues > lim;
    return `<div class="datos cc-situacion">
        <div class="dato"><div class="et">Saldo actual</div><div class="va">${pesos(saldo)}</div></div>
        <div class="dato"><div class="et">Límite de crédito</div><div class="va">${lim == null ? 'Sin límite' : pesos(lim)}</div></div>
        <div class="dato"><div class="et">Saldo con este cargo</div><div class="va" ${excede ? 'style="color:var(--rojo)"' : ''}>${pesos(despues)}</div></div>
        <div class="dato"><div class="et">Vence</div><div class="va" ${vence && vence < hoy ? 'style="color:var(--rojo)"' : ''}>${vence ? fecha(vence) : '—'}</div></div>
      </div>
      ${Number(cli.vencido) > 0 ? `<div class="nota" style="color:var(--rojo);margin-top:6px">Tiene ${pesos(cli.vencido)} vencidos.</div>` : ''}
      ${excede ? `<div class="aviso-box" style="margin:10px 0 0">Supera el límite de crédito por <b>${pesos(despues - lim)}</b>.
        ${esAdmin() ? 'Al confirmar, lo autorizás vos.' : 'Se factura igual y se le pide al Administrador que autorice el cargo.'}</div>` : ''}`;
  }
  const excedeLimite = (cli, monto) => cli.limite_credito != null && r2(Number(cli.saldo) + Number(monto || 0)) > Number(cli.limite_credito);

  // ---------------- Facturar una OT (lo llama la pantalla de la OT) ----------------
  // Devuelve: null = se canceló · 'sin-paso31' = la base no tiene cuentas corrientes · objeto = facturada.
  async function facturarOT(ot) {
    let t;
    try { t = await Api.rpc('cc_total_ot', { p_ot_id: Number(ot.id) }); }
    catch (e) { if (falta31(e)) return 'sin-paso31'; toast(errMsg(e), 'error'); return null; }
    const cli = t.cliente, hoy = hoyISO();
    let forzarLimite = false, venc;
    const r = await dialogo({
      titulo: 'Facturar ' + nroOT(ot.numero), textoOk: 'Facturar', ancho: true,
      cuerpo: `<p class="nota" style="margin-top:0">${esc(cli.nombre)}${ot.unidad ? ' · ' + esc(ot.unidad.dominio) : ''}. Al facturar se fijan los precios de la OT y ya no se pueden cambiar tareas ni repuestos.</p>
        ${htmlTotales(t)}
        <div class="fila-campos">
          <div class="campo"><label for="f-cond" class="obligatorio">Condición de pago</label>
            <select id="f-cond">
              <option value="CUENTA CORRIENTE" ${cli.habilitada ? 'selected' : 'disabled'}>Cuenta corriente${cli.habilitada ? '' : ' (bloqueada)'}</option>
              <option value="CONTADO" ${cli.habilitada ? '' : 'selected'}>Contado</option></select></div>
          <div class="campo"><label for="f-fac">N° de factura</label><input id="f-fac" autocomplete="off" value="${esc(ot.nro_factura || '')}"></div>
        </div>
        <div id="f-cc">
          <div class="fila-campos"><div class="campo"><label for="f-monto" class="obligatorio">Importe a cargar en la cuenta corriente</label>
            <input id="f-monto" inputmode="decimal" autocomplete="off" value="${esc(importeTexto(t.total))}">
            <div class="nota">Por defecto, el total de la OT con IVA. Cambialo si la factura salió por otro importe.</div></div>
          ${htmlVencimiento('f-venc')}</div>
          <div id="f-sit"></div>
        </div>
        ${cli.habilitada ? '' : '<div class="aviso-box">La cuenta corriente de este cliente está bloqueada: solo se puede facturar de contado.</div>'}`,
      alAbrir: (raiz, api) => {
        const cond = raiz.querySelector('#f-cond'), monto = raiz.querySelector('#f-monto');
        const pintar = () => {
          const cc = cond.value === 'CUENTA CORRIENTE';
          raiz.querySelector('#f-cc').classList.toggle('oculto', !cc);
          const m = parseImporte(monto.value);
          raiz.querySelector('#f-sit').innerHTML = htmlSituacion(cli, m, hoy, valor(raiz, '#f-venc'));
          const excede = cc && (forzarLimite || excedeLimite(cli, m));
          api.btnSi.textContent = !cc ? 'Facturar de contado' : !excede ? 'Facturar y cargar' : esAdmin() ? 'Autorizar y facturar' : 'Facturar y pedir autorización';
        };
        cond.addEventListener('change', pintar);
        monto.addEventListener('input', pintar);
        venc = activarVencimiento(raiz, 'f-venc', { desde: () => hoy, plazo: () => cli.dias_plazo_pago, hoy, alCambiar: pintar });
      },
      alAceptar: async (raiz, mostrarError) => {
        const cond = valor(raiz, '#f-cond');
        const args = { p_ot_id: Number(ot.id), p_condicion: cond, p_factura: valor(raiz, '#f-fac').trim() || null };
        if (cond === 'CUENTA CORRIENTE') {
          const m = parseImporte(valor(raiz, '#f-monto'));
          if (!(m > 0)) return mostrarError('Escribí el importe a cargar.'), false;
          const ev = venc.error();
          if (ev) return mostrarError(ev), false;
          args.p_vencimiento = venc.valor();
          // Si es el total calculado y no falta ningún precio, lo calcula la base; si no, va el importe escrito.
          if (cent(m) !== cent(t.total) || Number(t.sin_precio) || t.sin_valor_hora) args.p_monto = r2(m);
          if (forzarLimite || excedeLimite(cli, m)) {
            if (esAdmin()) args.p_autorizar = true; else args.p_pedir_autorizacion = true;
          }
        }
        try { return await Api.rpc('facturar_ot', args); }
        catch (e) {
          const x = datosLimite(e);
          if (!x) throw e;
          // El saldo cambió mientras tanto: se avisa y el próximo clic autoriza (o pide autorización).
          forzarLimite = true;
          cli.saldo = x.saldo;
          raiz.querySelector('#f-cond').dispatchEvent(new Event('change'));
          mostrarError(textoLimite(x) + (esAdmin() ? ' Tocá "Autorizar y facturar" para cargarlo igual.' : ' Tocá "Facturar y pedir autorización".'));
          return false;
        }
      }
    });
    if (!r) return null;
    if (r.condicion === 'CONTADO') toast('OT facturada de contado');
    else if (r.pendiente_autorizacion) toast('OT facturada. Le pedimos al Administrador que autorice el cargo en cuenta corriente.');
    else toast(`OT facturada y cargada en cuenta corriente: ${pesos(r.monto)}, vence el ${fecha(r.vencimiento)}`);
    return r;
  }

  // Cargar en la cuenta corriente una OT ya facturada.
  async function cargarOT(d, otId) {
    const lista = d.ots_sin_cargar;
    if (!lista.length) { toast('No hay OT facturadas sin cargar', 'error'); return false; }
    let t = null, autorizar = false, venc = null;
    const r = await dialogo({
      titulo: 'Cargar OT en la cuenta corriente', textoOk: 'Cargar', ancho: true,
      cuerpo: `<div class="campo"><label for="co-ot" class="obligatorio">OT facturada</label>
          <select id="co-ot">${lista.map(o => `<option value="${o.id}" ${String(o.id) === String(otId) ? 'selected' : ''}>${esc(nroOT(o.numero))} · ${esc(o.dominio)} · ${esc(o.estado)}${o.fecha_salida ? ' · ' + fecha(o.fecha_salida) : ''}${o.condicion === 'CUENTA CORRIENTE' ? ' · espera autorización' : ''}</option>`).join('')}</select></div>
        <div id="co-det" class="nota">Calculando…</div>
        <div class="fila-campos">
          <div class="campo"><label for="co-monto" class="obligatorio">Importe a cargar</label><input id="co-monto" inputmode="decimal" autocomplete="off"></div>
          <div class="campo"><label for="co-fac">N° de factura</label><input id="co-fac" autocomplete="off"></div>
        </div>
        ${htmlVencimiento('co-venc')}
        <div id="co-sit"></div>`,
      alAbrir: (raiz, api) => {
        const sel = raiz.querySelector('#co-ot'), monto = raiz.querySelector('#co-monto');
        const situacion = () => {
          if (!t) return;
          const m = parseImporte(monto.value);
          raiz.querySelector('#co-sit').innerHTML = htmlSituacion(t.cliente, m, d.hoy, valor(raiz, '#co-venc'));
          const excede = autorizar || excedeLimite(t.cliente, m);
          api.btnSi.textContent = excede && esAdmin() ? 'Autorizar y cargar' : 'Cargar';
        };
        const cargar = async () => {
          t = null; autorizar = false; api.mostrarError('');
          raiz.querySelector('#co-det').innerHTML = 'Calculando…';
          const o = lista.find(x => String(x.id) === sel.value);
          raiz.querySelector('#co-fac').value = (o && o.nro_factura) || '';
          try {
            t = await Api.rpc('cc_total_ot', { p_ot_id: Number(sel.value) });
            raiz.querySelector('#co-det').innerHTML = htmlTotales(t);
            monto.value = importeTexto(t.total);
            // Si al facturarla se eligió un vencimiento y quedó esperando autorización, se propone ese.
            venc.reiniciar(t.vencimiento_pedido);
          } catch (e) { raiz.querySelector('#co-det').innerHTML = `<div class="error-box">${esc(errMsg(e))}</div>`; }
        };
        venc = activarVencimiento(raiz, 'co-venc', { desde: () => d.hoy, plazo: () => d.cliente.dias_plazo_pago, hoy: d.hoy, alCambiar: situacion });
        sel.addEventListener('change', cargar);
        monto.addEventListener('input', situacion);
        cargar();
      },
      alAceptar: async (raiz, mostrarError) => {
        if (!t) return mostrarError('Esperá a que se calcule el total de la OT.'), false;
        const m = parseImporte(valor(raiz, '#co-monto'));
        if (!(m > 0)) return mostrarError('Escribí el importe a cargar.'), false;
        const ev = venc.error();
        if (ev) return mostrarError(ev), false;
        const args = { p_ot_id: Number(valor(raiz, '#co-ot')), p_factura: valor(raiz, '#co-fac').trim() || null, p_vencimiento: venc.valor() };
        if (cent(m) !== cent(t.total) || Number(t.sin_precio) || t.sin_valor_hora) args.p_monto = r2(m);
        if (esAdmin() && (autorizar || excedeLimite(t.cliente, m))) args.p_autorizar = true;
        try { return await Api.rpc('cc_cargar_ot', args); }
        catch (e) {
          const x = datosLimite(e);
          if (!x) throw e;
          if (!esAdmin()) return mostrarError(textoLimite(x) + ' Lo tiene que autorizar el Administrador.'), false;
          autorizar = true;
          raiz.querySelector('#co-monto').dispatchEvent(new Event('input'));
          return mostrarError(textoLimite(x) + ' Tocá "Autorizar y cargar" para cargarlo igual.'), false;
        }
      }
    });
    if (!r) return false;
    toast(`OT cargada: ${pesos(r.monto)}, vence el ${fecha(r.vencimiento)}${Number(r.cubierto) > 0 ? ' · se usó ' + pesos(r.cubierto) + ' de saldo a favor' : ''}`);
    return true;
  }

  // ---------------- Para la pantalla de la OT ----------------
  async function cargoDeOT(otId) {
    try {
      const r = await Api.select('movimientos_cuenta_corriente', {
        select: 'id,cliente_id,monto_debe,monto_saldado,estado_pago,fecha_vencimiento',
        orden_reparacion_id: 'eq.' + otId, tipo_movimiento: 'eq.CARGO', anulado: 'is.false' });
      return r[0] || null;
    } catch (e) { return undefined; }   // la base todavía no tiene el paso 31
  }
  // Texto para "Datos de la OT": condición de pago y estado del cargo.
  function datoPagoOT(ot, cargo) {
    if (cargo === undefined) return '';
    const link = `<a href="#/cuenta/${ot.cliente_id}" class="nota">Ver cuenta corriente</a>`;
    if (cargo) {
      const m = { debe: cargo.monto_debe, saldado: cargo.monto_saldado, estado: cargo.estado_pago, vencimiento: cargo.fecha_vencimiento };
      const e = estadoMov(m, hoyISO());
      return `<div class="dato"><div class="et">Condición de pago</div><div class="va">Cuenta corriente · ${pesos(cargo.monto_debe)}
        <span class="chip ${e.chip}">${esc(e.texto)}</span><div class="nota">Vence el ${fecha(cargo.fecha_vencimiento)}${e.sub ? ' · ' + esc(e.sub) : ''}</div>${link}</div></div>`;
    }
    if (ot.condicion_pago === 'CUENTA CORRIENTE' && ['FACTURADA', 'CERRADA'].includes(ot.estado)) {
      return `<div class="dato"><div class="et">Condición de pago</div><div class="va">Cuenta corriente
        <div class="nota" style="color:var(--rojo)">Falta cargarla: espera autorización del Administrador</div>${link}</div></div>`;
    }
    if (ot.condicion_pago === 'CONTADO') return '<div class="dato"><div class="et">Condición de pago</div><div class="va">Contado</div></div>';
    return '';
  }

  // ---------------- Vista: listado de deudores ----------------
  const filtro = { texto: '', patente: '', estado: 'deuda', orden: 'saldo' };
  const normal = s => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase();
  ruta(/^#\/cuentas$/, async main => {
    let r;
    try { r = await Api.rpc('cc_resumen'); }
    catch (e) { if (falta31(e)) { main.innerHTML = `<div class="encabezado"><h1>Cuentas corrientes</h1></div>${AVISO_PASO31}`; return; } throw e; }
    const clientes = r.clientes;
    const conDeuda = clientes.filter(c => Number(c.saldo) > 0).length;
    const conVencido = clientes.filter(c => Number(c.vencido) > 0).length;
    main.innerHTML = `
      <div class="encabezado"><div><h1>Cuentas corrientes</h1><div class="sub">Al ${fecha(r.hoy)}</div></div></div>
      ${r.pendientes.length ? `<div class="aviso-box">${r.pendientes.length === 1 ? 'Hay 1 OT facturada' : `Hay ${r.pendientes.length} OT facturadas`} a cuenta corriente sin cargar: ${esAdmin() ? 'esperan tu autorización porque superan el límite de crédito' : 'esperan la autorización del Administrador'}.
        <div style="margin-top:6px">${r.pendientes.map(p => `<a href="#/cuenta/${p.cliente_id}" style="margin-right:12px">${esc(nroOT(p.numero))} · ${esc(p.cliente)} · ${esc(p.dominio)}</a>`).join('')}</div></div>` : ''}
      <div class="kpis cc-kpis">
        <div class="kpi"><div class="kpi-et">Total a cobrar en la calle</div><div class="kpi-va">${pesos(r.total_a_cobrar)}</div><div class="kpi-sub">Suma de los saldos deudores</div></div>
        <div class="kpi ${Number(r.deuda_vencida) > 0 ? 'rojo' : ''}"><div class="kpi-et">Deuda vencida</div><div class="kpi-va">${pesos(r.deuda_vencida)}</div>
          <div class="kpi-sub">${Number(r.total_a_cobrar) > 0 ? Math.round(Number(r.deuda_vencida) / Number(r.total_a_cobrar) * 100) + ' % de lo que hay para cobrar' : 'Sin deuda'}</div></div>
        <div class="kpi"><div class="kpi-et">Clientes con saldo deudor</div><div class="kpi-va">${r.clientes_con_deuda}</div>
          <div class="kpi-sub">${r.clientes_con_vencido ? `${r.clientes_con_vencido} con deuda vencida` : 'Ninguno con deuda vencida'}</div></div>
      </div>
      <section class="tarjeta">
        <div class="cc-filtros">
          <div class="campo"><label for="cc-f-texto">Cliente</label><input id="cc-f-texto" type="search" autocomplete="off" placeholder="Nombre del cliente" value="${esc(filtro.texto)}"></div>
          <div class="campo"><label for="cc-f-pat">Patente</label><input id="cc-f-pat" type="search" autocomplete="off" placeholder="Ej.: AG707AK" value="${esc(filtro.patente)}"></div>
          <div class="campo"><label for="cc-f-orden">Ordenar por</label><select id="cc-f-orden">
            ${[['saldo', 'Mayor saldo'], ['vencido', 'Más deuda vencida'], ['nombre', 'Nombre']].map(([v, t]) => `<option value="${v}" ${filtro.orden === v ? 'selected' : ''}>${t}</option>`).join('')}</select></div>
        </div>
        <div class="pestanas" role="tablist">
          ${[['todos', `Todos (${clientes.length})`], ['deuda', `Con deuda (${conDeuda})`], ['vencidos', `Vencidos (${conVencido})`]]
            .map(([v, t]) => `<button class="pestana ${filtro.estado === v ? 'activa' : ''}" role="tab" aria-selected="${filtro.estado === v}" data-estado="${v}">${t}</button>`).join('')}
        </div>
        <div id="cc-lista"></div>
      </section>`;
    const pintar = () => {
      const t = normal(filtro.texto).trim(), p = normal(filtro.patente).replace(/[^A-Z0-9]/g, '');
      let lista = clientes.filter(c =>
        (filtro.estado === 'todos' || (filtro.estado === 'deuda' ? Number(c.saldo) > 0 : Number(c.vencido) > 0)) &&
        (!t || normal(c.nombre).includes(t)) &&
        (!p || c.dominios.some(d => normal(d).replace(/[^A-Z0-9]/g, '').includes(p))));
      lista = lista.slice().sort(filtro.orden === 'nombre' ? (a, b) => a.nombre.localeCompare(b.nombre)
        : filtro.orden === 'vencido' ? (a, b) => Number(b.vencido) - Number(a.vencido) || Number(b.saldo) - Number(a.saldo)
        : (a, b) => Number(b.saldo) - Number(a.saldo) || a.nombre.localeCompare(b.nombre));
      const sumaSaldo = lista.reduce((a, c) => a + cent(c.saldo), 0) / 100, sumaVenc = lista.reduce((a, c) => a + cent(c.vencido), 0) / 100;
      document.getElementById('cc-lista').innerHTML = `<div class="tabla-caja"><table class="cc-tabla"><thead><tr>
          <th>Cliente</th><th>Vehículos asociados</th><th class="num">Límite de crédito</th><th class="num">Deuda vencida</th><th class="num">Saldo total actual</th><th></th></tr></thead><tbody>
        ${lista.map(c => {
          const saldo = Number(c.saldo), venc = Number(c.vencido), lim = c.limite_credito == null ? null : Number(c.limite_credito);
          const fila = venc > 0 ? 'cc-rojo' : saldo > 0 ? 'cc-amarillo' : Number(c.movimientos) ? 'cc-verde' : '';
          const doms = p ? c.dominios.filter(d => normal(d).replace(/[^A-Z0-9]/g, '').includes(p)) : c.dominios;
          return `<tr class="clic ${fila}" data-cliente="${c.id}">
            <td><b>${esc(c.nombre)}</b>
              <div>${c.paga_60_dias ? '<span class="chip">60 días</span> ' : ''}${c.habilitada ? '' : '<span class="chip rojo">Bloqueada</span> '}<span class="nota">Plazo ${c.dias_plazo_pago} días</span></div></td>
            <td class="cc-dominios">${doms.slice(0, 3).map(d => `<span class="chip">${esc(d)}</span>`).join('')}${doms.length > 3 ? ` <span class="nota">+${doms.length - 3} más</span>` : ''}${!c.dominios.length ? '<span class="nota">Sin unidades</span>' : ''}</td>
            <td class="cc-num">${lim == null ? '<span class="nota">Sin límite</span>' : pesos(lim)}${lim != null && saldo > lim ? '<div class="nota" style="color:var(--rojo)">Excedido</div>' : ''}</td>
            <td class="cc-num">${venc > 0 ? `<b style="color:var(--rojo)">${pesos(venc)}</b><div class="nota">Desde ${fecha(c.vencido_desde)}</div>` : '<span class="nota">—</span>'}</td>
            <td class="cc-num">${saldo < 0 ? `<b class="cc-favor-txt">${pesos(-saldo)}</b><div class="nota">a favor</div>` : `<b>${pesos(saldo)}</b>`}
              ${c.proximo_vencimiento ? `<div class="nota">Próx. vto. ${fecha(c.proximo_vencimiento)}</div>` : ''}</td>
            <td><a class="btn btn-chico" href="#/cuenta/${c.id}">Ver cuenta</a></td></tr>`;
        }).join('') || '<tr><td colspan="6" class="vacio">No hay clientes con ese filtro.</td></tr>'}</tbody>
        ${lista.length > 1 ? `<tfoot><tr><td colspan="3">${lista.length} clientes</td><td class="cc-num">${pesos(sumaVenc)}</td><td class="cc-num">${pesos(sumaSaldo)}</td><td></td></tr></tfoot>` : ''}
        </table></div>
        <div class="cc-leyenda"><span><i class="cc-k" style="background:var(--rojo)"></i>Con deuda vencida</span>
          <span><i class="cc-k" style="background:#E0A852"></i>Con deuda a vencer</span><span><i class="cc-k" style="background:var(--verde)"></i>Al día</span></div>`;
    };
    pintar();
    document.getElementById('cc-f-texto').addEventListener('input', ev => { filtro.texto = ev.target.value; pintar(); });
    document.getElementById('cc-f-pat').addEventListener('input', ev => { filtro.patente = ev.target.value; pintar(); });
    document.getElementById('cc-f-orden').addEventListener('change', ev => { filtro.orden = ev.target.value; pintar(); });
    on(main, 'click', '[data-estado]', (ev, b) => {
      filtro.estado = b.dataset.estado;
      main.querySelectorAll('[data-estado]').forEach(x => { x.classList.toggle('activa', x === b); x.setAttribute('aria-selected', String(x === b)); });
      pintar();
    });
    on(main, 'click', 'tr[data-cliente]', (ev, tr) => { if (!ev.target.closest('a, button')) ir('#/cuenta/' + tr.dataset.cliente); });
  }, ['OFICINA', 'ADMINISTRADOR']);

  // ---------------- Vista: estado de cuenta de un cliente ----------------
  let vista = 'todos', verAnulados = false;
  async function cargarCuenta(id) {
    try { return await Api.rpc('cc_estado_cuenta', { p_cliente_id: Number(id) }); }
    catch (e) { if (falta31(e)) return null; throw e; }
  }
  function totalesCuenta(d) {
    let vencido = 0, aVencer = 0, aFavor = 0;
    for (const m of d.movimientos) {
      if (m.anulado) continue;
      const p = pendiente(m);
      if (p > 0) { if (m.estado === 'VENCIDO') vencido += cent(p); else aVencer += cent(p); }
      aFavor += cent(libre(m));
    }
    return { vencido: vencido / 100, aVencer: aVencer / 100, aFavor: aFavor / 100 };
  }

  ruta(/^#\/cuenta\/(\d+)$/, async (main, id) => {
    const d = await cargarCuenta(id);
    if (!d) { main.innerHTML = `<a class="volver" href="#/cuentas">${ICONOS.atras} Cuentas corrientes</a>${AVISO_PASO31}`; return; }
    const c = d.cliente, hoy = d.hoy, movs = d.movimientos, admin = esAdmin();
    const porId = new Map(movs.map(m => [m.id, m]));
    const tot = totalesCuenta(d);
    const saldo = Number(d.saldo), lim = c.limite_credito == null ? null : Number(c.limite_credito);
    const esperan = d.ots_sin_cargar.filter(o => o.condicion === 'CUENTA CORRIENTE');
    const nAnulados = movs.filter(m => m.anulado).length;
    const visibles = movs.filter(m => (verAnulados || !m.anulado) && (vista === 'todos' || pendiente(m) > 0 || libre(m) > 0));
    const totDebe = movs.filter(m => !m.anulado).reduce((a, m) => a + cent(m.debe), 0) / 100;
    const totHaber = movs.filter(m => !m.anulado).reduce((a, m) => a + cent(m.haber), 0) / 100;

    const detalleImp = m => {
      if (m.anulado) return `<div class="nota">Anulado${m.anulado_en ? ' el ' + fecha(m.anulado_en) : ''}${m.anulado_por ? ' por ' + esc(m.anulado_por) : ''}: ${esc(m.motivo_anulacion || '')}</div>`;
      if (!m.imputaciones.length) return '';
      const partes = m.imputaciones.map(i => {
        const o = porId.get(i.otro_id);
        const n = !o ? '#' + i.otro_id : o.ot_numero ? nroOT(o.ot_numero) : `${TIPOS[o.tipo] || o.tipo} ${fechaCorta(o.fecha)}`;
        return `${esc(n)} ${pesos(i.monto)}`;
      });
      return `<div class="nota">${Number(m.debe) > 0 ? 'Cubierto con' : 'Aplicado a'}: ${partes.join(' · ')}</div>`;
    };
    const acciones = m => {
      if (m.anulado) return '';
      const b = [];
      if (pendiente(m) > 0) b.push(`<button class="btn-texto" data-cobrar="${m.id}">Cobrar</button>`);
      if (libre(m) > 0) b.push(`<button class="btn-texto" data-imputar="${m.id}">Imputar</button>`);
      if (Number(m.haber) > 0 && m.imputaciones.length) b.push(`<button class="btn-texto" data-reimputar="${m.id}">Rehacer imputación</button>`);
      if (admin) b.push(`<button class="btn-texto" style="color:var(--rojo)" data-anular="${m.id}">Anular</button>`);
      return b.length ? `<div class="cc-acc no-imprimir">${b.join('')}</div>` : '';
    };

    main.innerHTML = `
      <a class="volver" href="#/cuentas">${ICONOS.atras} Cuentas corrientes</a>
      <div class="encabezado">
        <div><h1>${esc(c.nombre)}</h1>
          <div class="sub">${[c.cuit && 'CUIT ' + c.cuit, c.telefono && 'Tel. ' + c.telefono, `Plazo de pago ${c.dias_plazo_pago} días`].filter(Boolean).map(esc).join(' · ')}
            ${c.paga_60_dias ? ' <span class="chip">Paga a 60 días</span>' : ''}${c.habilitada ? '' : ' <span class="chip rojo">Cuenta bloqueada</span>'}</div></div>
        <div class="acciones">
          <button class="btn btn-primario" data-accion="pago">+ Registrar pago</button>
          ${admin ? '<button class="btn" data-accion="ajuste">+ Ajuste manual</button>' : ''}
          ${d.ots_sin_cargar.length ? '<button class="btn" data-accion="cargar-ot">+ Cargar OT</button>' : ''}
          <a class="btn" href="#/cuenta-resumen/${c.id}">Exportar resumen PDF / Excel</a>
          ${admin ? '<button class="btn" data-accion="condiciones">Condiciones</button>' : ''}
        </div>
      </div>
      ${c.habilitada ? '' : '<div class="aviso-box">Cuenta corriente bloqueada: no admite cargos nuevos. Las OT de este cliente se facturan de contado.</div>'}
      ${esperan.length ? `<div class="aviso-box"><b>${esperan.length === 1 ? 'Hay 1 OT facturada' : `Hay ${esperan.length} OT facturadas`} a cuenta corriente sin cargar</b>
        (${admin ? 'superan el límite de crédito: cargala para autorizarla' : 'esperan la autorización del Administrador'}):
        ${esperan.map(o => `<div style="margin-top:4px">${esc(nroOT(o.numero))} · ${esc(o.dominio)} <a href="#/ot/${o.id}" class="nota">Ver OT</a>
          <button class="btn-texto" data-cargar-ot="${o.id}">Cargar</button></div>`).join('')}</div>` : ''}
      <div class="kpis cc-kpis">
        <div class="kpi ${saldo > 0 && tot.vencido > 0 ? 'rojo' : saldo <= 0 ? 'verde' : ''}"><div class="kpi-et">Saldo actual</div>
          <div class="kpi-va">${saldo < 0 ? pesos(-saldo) : pesos(saldo)}</div><div class="kpi-sub">${saldo < 0 ? 'A favor del cliente' : saldo > 0 ? 'A cobrar' : 'Al día'}</div></div>
        <div class="kpi ${tot.vencido > 0 ? 'rojo' : ''}"><div class="kpi-et">Vencido</div><div class="kpi-va">${pesos(tot.vencido)}</div>
          <div class="kpi-sub">${movs.filter(m => !m.anulado && m.estado === 'VENCIDO').length} cargo(s)</div></div>
        <div class="kpi"><div class="kpi-et">A vencer</div><div class="kpi-va">${pesos(tot.aVencer)}</div>
          <div class="kpi-sub">${(() => { const p = movs.filter(m => pendiente(m) > 0 && m.estado !== 'VENCIDO' && m.vencimiento).map(m => m.vencimiento).sort()[0]; return p ? 'Próximo vencimiento ' + fecha(p) : 'Nada por vencer'; })()}</div></div>
        <div class="kpi"><div class="kpi-et">Límite de crédito</div><div class="kpi-va">${lim == null ? 'Sin límite' : pesos(lim)}</div>
          <div class="kpi-sub">${lim == null ? '—' : saldo > lim ? `<span style="color:var(--rojo)">Excedido por ${pesos(saldo - lim)}</span>` : 'Disponible ' + pesos(lim - Math.max(saldo, 0))}</div></div>
        ${tot.aFavor > 0 ? `<div class="kpi verde"><div class="kpi-et">Pagos sin imputar</div><div class="kpi-va">${pesos(tot.aFavor)}</div><div class="kpi-sub">Se aplican solos al próximo cargo</div></div>` : ''}
      </div>
      <section class="tarjeta">
        <div class="encabezado" style="margin-bottom:10px"><h2>Estado de cuenta</h2>
          <div class="acciones">
            <div class="pestanas" style="margin:0">
              <button class="pestana ${vista === 'todos' ? 'activa' : ''}" data-vista="todos">Todos los movimientos</button>
              <button class="pestana ${vista === 'pendientes' ? 'activa' : ''}" data-vista="pendientes">Solo pendientes</button></div>
            ${nAnulados ? `<label class="check"><input type="checkbox" id="cc-anulados" ${verAnulados ? 'checked' : ''}> Ver anulados (${nAnulados})</label>` : ''}
          </div></div>
        <div class="tabla-caja"><table class="cc-tabla cc-mayor"><thead><tr>
          <th>Fecha</th><th>Vencimiento</th><th>Vehículo</th><th>Comprobante / OT</th><th style="min-width:170px">Concepto</th>
          <th class="num">Debe</th><th class="num">Haber</th><th class="num">Saldo acumulado</th><th>Estado</th></tr></thead><tbody>
          ${visibles.map(m => {
            const e = estadoMov(m, hoy);
            const comp = m.ot_id ? `<a href="#/ot/${m.ot_id}">${esc(nroOT(m.ot_numero))}</a>${m.referencia ? `<div class="nota">${esc(m.referencia)}</div>` : ''}`
              : m.tipo === 'PAGO' ? `${esc(textoMedio(m.medio))}${m.referencia ? `<div class="nota">${esc(m.referencia)}</div>` : ''}`
              : `${esc(TIPOS[m.tipo] || m.tipo)}${m.referencia ? `<div class="nota">${esc(m.referencia)}</div>` : ''}`;
            return `<tr class="${e.fila}" title="${esc(m.creado_por ? 'Cargó ' + m.creado_por + ' el ' + fecha(m.creado_en) : '')}">
              <td class="cc-tachar" style="white-space:nowrap">${fecha(m.fecha)}</td>
              <td style="white-space:nowrap">${m.vencimiento ? fecha(m.vencimiento) : '<span class="nota">—</span>'}</td>
              <td style="white-space:nowrap">${m.dominio ? `<b>${esc(m.dominio)}</b>${m.interno ? `<div class="nota">INT ${esc(m.interno)}</div>` : ''}` : '<span class="nota">—</span>'}</td>
              <td>${comp}</td>
              <td><span class="cc-tachar">${esc(conceptoSinOT(m))}</span>${m.observaciones ? `<div class="nota">${esc(m.observaciones)}</div>` : ''}${detalleImp(m)}
</td>
              <td class="cc-num cc-tachar">${Number(m.debe) > 0 ? pesos(m.debe) : ''}</td>
              <td class="cc-num cc-tachar">${Number(m.haber) > 0 ? pesos(m.haber) : ''}</td>
              <td class="cc-num"><b ${Number(m.saldo) < 0 ? 'class="cc-favor-txt"' : ''}>${pesos(m.saldo)}</b></td>
              <td><span class="chip ${e.chip}">${esc(e.texto)}</span>${e.sub ? `<div class="nota">${esc(e.sub)}</div>` : ''}${acciones(m)}</td></tr>`;
          }).join('') || `<tr><td colspan="9" class="vacio">${movs.length ? 'No hay movimientos pendientes.' : 'Todavía no hay movimientos. Los cargos se generan solos al facturar una OT a cuenta corriente.'}</td></tr>`}
          </tbody>
          ${movs.length ? `<tfoot><tr><td colspan="5">Totales${nAnulados ? ' (sin anulados)' : ''}</td><td class="cc-num">${pesos(totDebe)}</td><td class="cc-num">${pesos(totHaber)}</td>
            <td class="cc-num">${pesos(saldo)}</td><td>${saldo < 0 ? 'A favor del cliente' : 'Saldo actual'}</td></tr></tfoot>` : ''}
        </table></div>
        <div class="cc-leyenda"><span><i class="cc-k" style="background:var(--verde)"></i>Saldado</span>
          <span><i class="cc-k" style="background:#E0A852"></i>Pendiente o parcial</span><span><i class="cc-k" style="background:var(--rojo)"></i>Vencido</span>
          <span><i class="cc-k" style="background:#DBEAFE;border:1px solid #93C5FD"></i>Pago con saldo a favor</span></div>
      </section>`;

    const recargar = ok => { if (ok) navegar(); };
    on(main, 'click', '[data-accion=pago]', async () => recargar(await registrarPago(d)));
    on(main, 'click', '[data-accion=ajuste]', async () => recargar(await registrarAjuste(d)));
    on(main, 'click', '[data-accion=condiciones]', async () => recargar(await condiciones(d)));
    on(main, 'click', '[data-accion=cargar-ot]', async () => recargar(await cargarOT(d)));
    on(main, 'click', '[data-cargar-ot]', async (ev, b) => recargar(await cargarOT(d, b.dataset.cargarOt)));
    on(main, 'click', '[data-cobrar]', async (ev, b) => {
      const m = porId.get(Number(b.dataset.cobrar));
      recargar(await registrarPago(d, [{ id: m.id, monto: pendiente(m) }]));
    });
    on(main, 'click', '[data-imputar]', async (ev, b) => recargar(await imputar(d, porId.get(Number(b.dataset.imputar)), false)));
    on(main, 'click', '[data-reimputar]', async (ev, b) => recargar(await imputar(d, porId.get(Number(b.dataset.reimputar)), true)));
    on(main, 'click', '[data-anular]', async (ev, b) => recargar(await anular(porId.get(Number(b.dataset.anular)))));
    on(main, 'click', '[data-vista]', (ev, b) => { vista = b.dataset.vista; navegar(); });
    on(main, 'change', '#cc-anulados', ev => { verAnulados = ev.target.checked; navegar(); });
  }, ['OFICINA', 'ADMINISTRADOR']);

  // ---------------- Vista: resumen para el cliente (PDF, Excel, WhatsApp) ----------------
  // Teléfono argentino → formato de WhatsApp (549 + área + número, sin 0 ni 15). Vacío si no se puede.
  function telWhatsApp(t) {
    let d = String(t || '').replace(/\D/g, '');
    if (!d) return '';
    if (d.startsWith('00')) d = d.slice(2);
    if (d.startsWith('54')) { d = d.slice(2); if (d.startsWith('9')) d = d.slice(1); }
    if (d.startsWith('0')) d = d.slice(1);
    if (d.length === 12) { for (const n of [2, 3, 4]) if (d.slice(n, n + 2) === '15') { d = d.slice(0, n) + d.slice(n + 2); break; } }
    return d.length === 10 ? '549' + d : '';
  }
  let resModo = 'pendiente', resDesde = '';
  ruta(/^#\/cuenta-resumen\/(\d+)$/, async (main, id) => {
    const [d, emp] = await Promise.all([cargarCuenta(id),
      Api.select('configuracion', { select: 'clave,valor', clave: 'in.(empresa_razon_social,empresa_cuit,empresa_direccion,empresa_telefono,empresa_email)' }).catch(() => [])]);
    if (!d) { main.innerHTML = `<a class="volver" href="#/cuentas">${ICONOS.atras} Cuentas corrientes</a>${AVISO_PASO31}`; return; }
    const e = Object.fromEntries(emp.map(x => [x.clave, x.valor || '']));
    const empresa = e.empresa_razon_social || cfg.empresa;
    const c = d.cliente, hoy = d.hoy, movs = d.movimientos.filter(m => !m.anulado);
    const tot = totalesCuenta(d), saldo = Number(d.saldo);
    // Hoja A4 con márgenes (el resto de la app imprime sin margen).
    const estilo = document.createElement('style');
    estilo.textContent = '@media print { @page { size: A4 portrait; margin: 12mm 10mm; } }';
    document.head.appendChild(estilo);
    const tituloAnterior = document.title;
    document.title = `Cuenta corriente ${c.nombre} ${fecha(hoy).replace(/\//g, '-')}`;
    st.limpiar.push(() => { estilo.remove(); document.title = tituloAnterior; });

    const pendientes = movs.filter(m => pendiente(m) > 0);
    const aFavor = movs.filter(m => libre(m) > 0);
    const datosMovs = () => {
      const desde = resDesde || '';
      const antes = desde ? movs.filter(m => fechaISO(m.fecha) < desde) : [];
      const saldoAnterior = antes.reduce((a, m) => a + cent(m.debe) - cent(m.haber), 0) / 100;
      return { desde, saldoAnterior, lista: desde ? movs.filter(m => fechaISO(m.fecha) >= desde) : movs };
    };
    const comprobante = m => m.ot_id ? nroOT(m.ot_numero) + (m.referencia ? ' · ' + m.referencia : '')
      : m.tipo === 'PAGO' ? textoMedio(m.medio) + (m.referencia ? ' · ' + m.referencia : '') : (TIPOS[m.tipo] || m.tipo) + (m.referencia ? ' · ' + m.referencia : '');
    const textoEstado = m => { const x = estadoMov(m, hoy); return x.texto + (x.chip === 'rojo' && m.vencimiento ? ` (${diasEntre(m.vencimiento, hoy)} d)` : ''); };

    // En la tabla de la hoja los importes van sin "$" para que entren en A4.
    const imp = n => Number(n || 0).toLocaleString('es-AR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    const fh = d => d ? new Date(String(d).length === 10 ? d + 'T00:00:00' : d).toLocaleDateString('es-AR', { day: '2-digit', month: '2-digit', year: '2-digit' }) : '';
    const hojaHtml = () => {
      const cab = `<div class="cc-hoja-cab">
          <div><div class="cc-hoja-razon">${esc(empresa)}</div>
            ${e.empresa_direccion ? `<div>${esc(e.empresa_direccion)}</div>` : ''}${e.empresa_cuit ? `<div>CUIT ${esc(e.empresa_cuit)}</div>` : ''}
            ${e.empresa_telefono || e.empresa_email ? `<div>${esc([e.empresa_telefono && 'Tel. ' + e.empresa_telefono, e.empresa_email].filter(Boolean).join(' · '))}</div>` : ''}</div>
          <div class="cc-hoja-titulo"><h1>RESUMEN DE CUENTA</h1><div>Emitido el ${fecha(hoy)}</div>
            <div>${resModo === 'pendiente' ? 'Comprobantes pendientes de pago' : datosMovs().desde ? 'Movimientos desde el ' + fecha(datosMovs().desde) : 'Todos los movimientos'}</div></div></div>
        <table class="cc-hoja-cliente"><tr><th>Cliente</th><td><b>${esc(c.nombre)}</b></td><th>CUIT</th><td>${esc(c.cuit || '')}</td></tr>
          <tr><th>Dirección</th><td>${esc(c.direccion || '')}</td><th>Plazo de pago</th><td>${c.dias_plazo_pago} días</td></tr></table>`;
      let cuerpo;
      if (resModo === 'pendiente') {
        cuerpo = `<table class="cc-hoja-tabla"><colgroup><col style="width:9%"><col style="width:9%"><col style="width:10%"><col style="width:13%"><col>
            <col style="width:11%"><col style="width:10%"><col style="width:11%"><col style="width:10%"></colgroup>
          <thead><tr><th>Fecha</th><th>Vence</th><th>Patente</th><th>Comprobante</th><th>Trabajo / concepto</th>
            <th class="num">Importe</th><th class="num">Pagado</th><th class="num">Saldo</th><th>Estado</th></tr></thead><tbody>
          ${pendientes.map(m => `<tr class="${estadoMov(m, hoy).chip === 'rojo' ? 'cc-hoja-vencido' : ''}"><td>${fh(m.fecha)}</td><td>${fh(m.vencimiento)}</td><td>${esc(m.dominio || '')}</td>
            <td>${esc(comprobante(m))}</td><td>${esc(conceptoCliente(m))}</td><td class="num">${imp(m.debe)}</td><td class="num">${Number(m.saldado) ? imp(m.saldado) : ''}</td>
            <td class="num"><b>${imp(pendiente(m))}</b></td><td>${esc(textoEstado(m))}</td></tr>`).join('')}
          ${aFavor.map(m => `<tr><td>${fh(m.fecha)}</td><td></td><td>${esc(m.dominio || '')}</td><td>${esc(comprobante(m))}</td><td>${esc(m.concepto)} (a cuenta)</td>
            <td class="num"></td><td class="num"></td><td class="num"><b>−${imp(libre(m))}</b></td><td>A favor</td></tr>`).join('')}
          ${!pendientes.length && !aFavor.length ? '<tr><td colspan="9">No hay comprobantes pendientes de pago.</td></tr>' : ''}
          </tbody></table>`;
      } else {
        const { desde, saldoAnterior, lista } = datosMovs();
        cuerpo = `<table class="cc-hoja-tabla"><colgroup><col style="width:9%"><col style="width:9%"><col style="width:10%"><col style="width:14%"><col>
            <col style="width:12%"><col style="width:12%"><col style="width:12%"></colgroup>
          <thead><tr><th>Fecha</th><th>Vence</th><th>Patente</th><th>Comprobante</th><th>Trabajo / concepto</th>
            <th class="num">Debe</th><th class="num">Haber</th><th class="num">Saldo</th></tr></thead><tbody>
          ${desde ? `<tr><td>${fh(desde)}</td><td></td><td></td><td></td><td><b>Saldo anterior</b></td><td class="num"></td><td class="num"></td><td class="num"><b>${imp(saldoAnterior)}</b></td></tr>` : ''}
          ${lista.map(m => `<tr><td>${fh(m.fecha)}</td><td>${fh(m.vencimiento)}</td><td>${esc(m.dominio || '')}</td><td>${esc(comprobante(m))}</td>
            <td>${esc(conceptoCliente(m))}</td><td class="num">${Number(m.debe) ? imp(m.debe) : ''}</td><td class="num">${Number(m.haber) ? imp(m.haber) : ''}</td>
            <td class="num">${imp(m.saldo)}</td></tr>`).join('') || '<tr><td colspan="8">Sin movimientos en el período.</td></tr>'}
          </tbody></table>`;
      }
      const pie = `<div class="cc-hoja-pie"><div class="cc-hoja-nota">Importes en pesos, con IVA incluido. Saldo positivo: importe a pagar.
            ${tot.vencido > 0 ? '<br><b>Hay comprobantes vencidos: por favor, regularizá el pago.</b>' : ''}</div>
          <table class="cc-hoja-tot"><tr><th>Vencido</th><td>${pesos(tot.vencido)}</td></tr><tr><th>A vencer</th><td>${pesos(tot.aVencer)}</td></tr>
            ${tot.aFavor > 0 ? `<tr><th>Pagos a cuenta</th><td>− ${pesos(tot.aFavor)}</td></tr>` : ''}
            <tr class="total"><th>${saldo < 0 ? 'SALDO A FAVOR' : 'SALDO TOTAL'}</th><td>${pesos(Math.abs(saldo))}</td></tr></table></div>`;
      return cab + cuerpo + pie;
    };
    // El concepto para el cliente: sin "OT-xxxx" ni "Patente" repetidos (ya están en sus columnas).
    const conceptoCliente = conceptoSinOT;
    function fechaISO(ts) { return new Date(ts).toLocaleDateString('sv-SE'); }

    const textoWhatsApp = () => {
      const l = [`*${empresa}*`, `Resumen de cuenta corriente · ${c.nombre}`, `Al ${fecha(hoy)}`, ''];
      if (pendientes.length) {
        l.push('Pendiente de pago:');
        for (const m of pendientes.slice(0, 25)) {
          const x = estadoMov(m, hoy);
          l.push(`• ${fecha(m.fecha)} · ${comprobante(m)}${m.dominio ? ' · ' + m.dominio : ''} · ${conceptoCliente(m)} · ${pesos(pendiente(m))}` +
                 (x.chip === 'rojo' ? ` · VENCIDO el ${fecha(m.vencimiento)}` : m.vencimiento ? ` · vence el ${fecha(m.vencimiento)}` : ''));
        }
        if (pendientes.length > 25) l.push(`• y ${pendientes.length - 25} comprobantes más (ver el resumen en PDF).`);
        l.push('');
      } else l.push('No hay comprobantes pendientes de pago.', '');
      if (tot.aFavor > 0) l.push(`Pagos a cuenta: − ${pesos(tot.aFavor)}`);
      l.push(saldo < 0 ? `*Saldo a favor: ${pesos(-saldo)}*` : `*Saldo total: ${pesos(saldo)}*`);
      if (tot.vencido > 0) l.push(`Vencido: ${pesos(tot.vencido)}`);
      return l.join('\n');
    };
    const crearExcel = () => {
      const fd = s => s ? new Date((String(s).length === 10 ? s : fechaISO(s)) + 'T00:00:00') : null;
      let columnas, filas;
      if (resModo === 'pendiente') {
        columnas = [{ titulo: 'Fecha', ancho: 11, tipo: 'fecha' }, { titulo: 'Vencimiento', ancho: 11, tipo: 'fecha' }, { titulo: 'Patente', ancho: 11 },
          { titulo: 'Comprobante', ancho: 22 }, { titulo: 'Trabajo / concepto', ancho: 44 }, { titulo: 'Importe', ancho: 14, tipo: 'numero' },
          { titulo: 'Pagado', ancho: 14, tipo: 'numero' }, { titulo: 'Saldo', ancho: 14, tipo: 'numero' }, { titulo: 'Estado', ancho: 14 }];
        filas = pendientes.map(m => [fd(m.fecha), fd(m.vencimiento), m.dominio, comprobante(m), conceptoCliente(m), Number(m.debe), Number(m.saldado) || null, pendiente(m), textoEstado(m)])
          .concat(aFavor.map(m => [fd(m.fecha), null, m.dominio, comprobante(m), m.concepto + ' (a cuenta)', null, null, -libre(m), 'A favor']));
      } else {
        const { desde, saldoAnterior, lista } = datosMovs();
        columnas = [{ titulo: 'Fecha', ancho: 11, tipo: 'fecha' }, { titulo: 'Vencimiento', ancho: 11, tipo: 'fecha' }, { titulo: 'Patente', ancho: 11 },
          { titulo: 'Comprobante', ancho: 22 }, { titulo: 'Trabajo / concepto', ancho: 44 }, { titulo: 'Debe', ancho: 14, tipo: 'numero' },
          { titulo: 'Haber', ancho: 14, tipo: 'numero' }, { titulo: 'Saldo', ancho: 14, tipo: 'numero' }, { titulo: 'Estado', ancho: 14 }];
        filas = (desde ? [[fd(desde), null, null, null, 'Saldo anterior', null, null, saldoAnterior, null]] : [])
          .concat(lista.map(m => [fd(m.fecha), fd(m.vencimiento), m.dominio, comprobante(m), conceptoCliente(m), Number(m.debe) || null, Number(m.haber) || null, Number(m.saldo), textoEstado(m)]));
      }
      return XlsxMini.crear({ hoja: 'Cuenta corriente', titulo: `${empresa} · Cuenta corriente de ${c.nombre}`,
        subtitulo: `Al ${fecha(hoy)} · ${saldo < 0 ? 'Saldo a favor ' + pesos(-saldo) : 'Saldo ' + pesos(saldo)} · Vencido ${pesos(tot.vencido)} · A vencer ${pesos(tot.aVencer)}`,
        columnas, filas });
    };
    const nombreArchivo = `Cuenta corriente ${c.nombre.replace(/[\\/:*?"<>|]/g, ' ')} ${fecha(hoy).replace(/\//g, '-')}.xlsx`;
    const tel = telWhatsApp(c.telefono);
    const puedeCompartir = (() => { try { return !!(navigator.canShare && navigator.canShare({ files: [new File([''], 'x.xlsx')] })); } catch (x) { return false; } })();

    main.innerHTML = `
      <div class="no-imprimir">
        <a class="volver" href="#/cuenta/${c.id}">${ICONOS.atras} Volver a la cuenta de ${esc(c.nombre)}</a>
        <section class="tarjeta">
          <div class="fila-campos">
            <div class="campo"><label for="r-modo">Qué incluir</label><select id="r-modo">
              <option value="pendiente" ${resModo === 'pendiente' ? 'selected' : ''}>Solo lo pendiente de pago</option>
              <option value="movimientos" ${resModo === 'movimientos' ? 'selected' : ''}>Movimientos (debe, haber y saldo)</option></select></div>
            <div class="campo ${resModo === 'movimientos' ? '' : 'oculto'}" id="r-campo-desde"><label for="r-desde">Desde (vacío = todo)</label>
              <input id="r-desde" type="date" value="${esc(resDesde)}" max="${esc(hoy)}"></div>
          </div>
          <div class="acciones">
            <button class="btn btn-primario" data-accion="imprimir">Imprimir / Guardar PDF</button>
            <button class="btn" data-accion="excel">Descargar Excel</button>
            <button class="btn btn-verde" data-accion="whatsapp">Enviar por WhatsApp</button>
            <button class="btn" data-accion="copiar">Copiar texto</button>
            ${puedeCompartir ? '<button class="btn" data-accion="compartir">Compartir Excel</button>' : ''}
          </div>
          <div class="nota" style="margin-top:8px">WhatsApp: se abre con el resumen escrito${tel ? ` para el ${esc(c.telefono)}` : ' (el cliente no tiene un teléfono válido: elegí el contacto en WhatsApp)'}. Para mandar el PDF, elegí "Guardar como PDF" al imprimir y adjuntalo en el chat.</div>
        </section>
      </div>
      <div class="hoja-marco"><div class="cc-hoja" id="cc-hoja"></div></div>`;
    const pintar = () => { document.getElementById('cc-hoja').innerHTML = hojaHtml(); };
    pintar();
    document.getElementById('r-modo').addEventListener('change', ev => {
      resModo = ev.target.value;
      document.getElementById('r-campo-desde').classList.toggle('oculto', resModo !== 'movimientos');
      pintar();
    });
    document.getElementById('r-desde').addEventListener('change', ev => { resDesde = ev.target.value || ''; pintar(); });
    on(main, 'click', '[data-accion=imprimir]', () => window.print());
    on(main, 'click', '[data-accion=excel]', () => { XlsxMini.descargar(crearExcel(), nombreArchivo); toast('Excel descargado'); });
    on(main, 'click', '[data-accion=whatsapp]', () => {
      window.open(`https://wa.me/${tel}?text=${encodeURIComponent(textoWhatsApp())}`, '_blank', 'noopener');
    });
    on(main, 'click', '[data-accion=copiar]', async () => {
      try { await navigator.clipboard.writeText(textoWhatsApp()); toast('Texto copiado: pegalo en WhatsApp o en un mail'); }
      catch (x) { toast('No se pudo copiar el texto', 'error'); }
    });
    on(main, 'click', '[data-accion=compartir]', async () => {
      try {
        const f = new File([crearExcel()], nombreArchivo, { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
        await navigator.share({ files: [f], title: `Cuenta corriente ${c.nombre}`, text: textoWhatsApp() });
      } catch (x) { if (x && x.name !== 'AbortError') toast('No se pudo compartir', 'error'); }
    });
  }, ['OFICINA', 'ADMINISTRADOR']);

  return { facturarOT, cargoDeOT, datoPagoOT, pesos, telWhatsApp };
})();
