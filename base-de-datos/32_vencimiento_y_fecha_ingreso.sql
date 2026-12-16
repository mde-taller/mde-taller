-- =====================================================================
--  MDE Electromecánica · Sistema de Órdenes de Trabajo
--  Paso 32 · Vencimiento elegido a mano y fecha de ingreso editable
--
--   - Cuentas corrientes: al facturar una OT, al cargar una OT ya facturada y
--     al hacer un ajuste que sube la deuda se puede elegir la fecha exacta de
--     vencimiento. Si no se elige, sigue siendo fecha + plazo del cliente.
--     Los cargos que ya estaban hechos no cambian.
--   - Si Oficina factura una OT que supera el límite de crédito, el vencimiento
--     elegido queda guardado en la OT y se usa cuando el Administrador la carga.
--   - Órdenes de trabajo: la fecha de ingreso se elige al crear la OT (por
--     defecto hoy, nunca futura) y después la pueden corregir Oficina y
--     Administrador (antes, solo el Administrador). Cada cambio queda en el
--     registro de la OT con la fecha anterior, la nueva y quién la cambió.
--
--  Correr después del paso 31. Se puede correr más de una vez sin problema.
-- =====================================================================
do $$
begin
  if to_regclass('public.movimientos_cuenta_corriente') is null then
    raise exception 'Primero corré el paso 31 (31_cuentas_corrientes.sql).';
  end if;
end $$;

begin;

-- ---------------------------------------------------------------------
-- 1. Vencimiento de los cargos en cuenta corriente
-- ---------------------------------------------------------------------
alter table public.ordenes_trabajo add column if not exists vencimiento_cc date;
comment on column public.ordenes_trabajo.vencimiento_cc is
  'Vencimiento elegido al facturar, mientras el cargo en cuenta corriente espera autorización. Vacío = no hay uno elegido o ya se cargó.';

-- Devuelve la misma fecha, o corta si el año está mal escrito. Se admite una fecha pasada (factura ya vencida).
create or replace function public.cc_validar_vencimiento(p_fecha date)
returns date language plpgsql stable set search_path = public as $$
begin
  if p_fecha < public.cc_hoy() - 1825 or p_fecha > public.cc_hoy() + 1825 then
    raise exception 'Revisá el año de la fecha de vencimiento (%)', to_char(p_fecha, 'DD/MM/YYYY');
  end if;
  return p_fecha;
end $$;

-- Total de la OT: ahora también devuelve el vencimiento que se eligió al facturar (si espera autorización).
create or replace function public.cc_total_ot(p_ot_id bigint)
returns jsonb language plpgsql security definer set search_path = public as $$
declare o public.ordenes_trabajo; c public.clientes; v_rec numeric; v_vh numeric; v_mo numeric; v_rep numeric;
        v_sin integer; v_sin_vh boolean; v_neto numeric; v_iva numeric; v_saldo numeric;
begin
  if not public.es_oficina_o_admin() then raise exception 'Solo Oficina o Administrador pueden ver los importes de la OT'; end if;
  select * into o from public.ordenes_trabajo where id = p_ot_id;
  if o.id is null then raise exception 'La OT no existe'; end if;
  select * into c from public.clientes where id = o.cliente_id;
  v_rec := public.recargo_cliente(o.cliente_id);
  v_vh := coalesce(o.valor_hora, public.valor_hora_cliente(o.cliente_id));
  select coalesce(sum(case when x.precio is not null then round(t.cantidad * x.precio, 2)
                           else round(t.horas_total * v_vh, 2) end), 0),
         coalesce(bool_or(x.precio is null and v_vh is null and coalesce(t.horas_total, 0) > 0), false)
    into v_mo, v_sin_vh
    from public.tareas_ot t
    left join public.precios_tarea_ot f on f.tarea_id = t.id
    left join public.precios_tempario pt on pt.tempario_id = t.tempario_id
    cross join lateral (select case when f.tarea_id is not null then f.precio
                                    when pt.precio is not null then round(pt.precio * (1 + v_rec / 100), 2) end as precio) x
   where t.ot_id = o.id;
  select coalesce(sum(round(r.cantidad * coalesce(po.precio, p.precio), 2)), 0),
         count(*) filter (where coalesce(po.precio, p.precio) is null)
    into v_rep, v_sin
    from public.repuestos_ot r
    cross join lateral public.precio_propuesto_repuesto(r.codigo) p
    left join public.precios_repuesto_ot po on po.repuesto_ot_id = r.id
   where r.ot_id = o.id;
  v_neto := v_mo + v_rep;
  v_iva := round(v_neto * 21 / 100, 2);
  v_saldo := public.cc_saldo(c.id);
  return jsonb_build_object(
    'mano_obra', v_mo, 'repuestos', v_rep, 'neto', v_neto, 'iva', v_iva, 'total', v_neto + v_iva,
    'sin_precio', v_sin, 'sin_valor_hora', v_sin_vh, 'vencimiento_pedido', o.vencimiento_cc,
    'cargo', (select jsonb_build_object('id', m.id, 'monto', m.monto_debe, 'vencimiento', m.fecha_vencimiento,
                                        'estado', m.estado_pago, 'saldado', m.monto_saldado)
                from public.movimientos_cuenta_corriente m
               where m.orden_reparacion_id = o.id and m.tipo_movimiento = 'CARGO' and not m.anulado),
    'cliente', jsonb_build_object('id', c.id, 'nombre', c.nombre, 'saldo', v_saldo, 'limite_credito', c.limite_credito,
                                  'dias_plazo_pago', c.dias_plazo_pago, 'habilitada', c.cuenta_corriente_habilitada,
                                  'vencido', (select coalesce(sum(monto_debe - monto_saldado), 0) from public.movimientos_cuenta_corriente
                                               where cliente_id = c.id and not anulado and monto_debe > 0 and estado_pago = 'VENCIDO')));
end $$;

drop function if exists public.cc_cargar_ot(bigint, numeric, text, boolean);
create or replace function public.cc_cargar_ot(p_ot_id bigint, p_monto numeric default null, p_factura text default null,
                                               p_autorizar boolean default false, p_vencimiento date default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare o public.ordenes_trabajo; c public.clientes; v_tot jsonb; v_monto numeric; v_saldo numeric; v_id bigint;
        v_hoy date := public.cc_hoy(); v_tarea text; v_n integer; v_dom text; v_obs text; v_excede boolean := false; v_venc date;
        v_fac text := nullif(trim(coalesce(p_factura, '')), '');
begin
  if not public.es_oficina_o_admin() then raise exception 'Solo Oficina o Administrador pueden cargar una OT en cuenta corriente'; end if;
  select * into o from public.ordenes_trabajo where id = p_ot_id;
  if o.id is null then raise exception 'La OT no existe'; end if;
  if o.estado::text not in ('FACTURADA', 'CERRADA') then
    raise exception 'La OT % no está facturada: primero facturala', public.numero_ot_texto(o.numero);
  end if;
  select * into c from public.clientes where id = o.cliente_id for update;
  if exists (select 1 from public.movimientos_cuenta_corriente
              where orden_reparacion_id = o.id and tipo_movimiento = 'CARGO' and not anulado) then
    raise exception 'La OT % ya está cargada en la cuenta corriente', public.numero_ot_texto(o.numero);
  end if;
  if not c.cuenta_corriente_habilitada then
    raise exception 'La cuenta corriente de % está bloqueada: no admite cargos nuevos. Cobrala de contado o pedile al Administrador que la habilite.', c.nombre;
  end if;

  -- Vencimiento: el elegido · el que se eligió al facturar (si esperaba autorización) · el plazo del cliente.
  v_venc := coalesce(public.cc_validar_vencimiento(p_vencimiento), o.vencimiento_cc, v_hoy + c.dias_plazo_pago);

  v_tot := public.cc_total_ot(o.id);
  if p_monto is null then
    if (v_tot ->> 'sin_precio')::integer > 0 then
      raise exception 'La OT tiene % repuesto(s) sin precio: ponéselo(s) en la OT o escribí el importe a cargar', v_tot ->> 'sin_precio';
    end if;
    if (v_tot ->> 'sin_valor_hora')::boolean then
      raise exception 'Falta el valor hora de mano de obra (lo fija el Administrador en Tempario) o escribí el importe a cargar';
    end if;
    v_monto := (v_tot ->> 'total')::numeric;
  else
    v_monto := round(p_monto, 2);
    if v_monto <> (v_tot ->> 'total')::numeric then
      v_obs := 'Importe escrito a mano (total de la OT: ' || public.cc_pesos((v_tot ->> 'total')::numeric) || ')';
    end if;
  end if;
  if not (v_monto > 0) then raise exception 'El importe a cargar tiene que ser mayor a cero'; end if;

  -- Límite de crédito
  v_saldo := public.cc_saldo(c.id);
  if c.limite_credito is not null and v_saldo + v_monto > c.limite_credito then
    v_excede := true;
    if not coalesce(p_autorizar, false) then
      raise exception using
        message = format('%s supera el límite de crédito de %s', public.numero_ot_texto(o.numero), c.nombre),
        detail  = jsonb_build_object('saldo', v_saldo, 'cargo', v_monto, 'limite', c.limite_credito,
                                     'exceso', v_saldo + v_monto - c.limite_credito, 'cliente', c.nombre)::text,
        hint    = 'LIMITE_CREDITO';
    elsif not public.es_admin() then
      raise exception 'Solo el Administrador puede autorizar un cargo que supera el límite de crédito';
    end if;
    v_obs := concat_ws(' · ', 'Autorizado por el Administrador: supera el límite de crédito (' || public.cc_pesos(c.limite_credito) || ')', v_obs);
  end if;

  -- Concepto: "OT-001045 · Cambio de distribución y 2 más · Patente AA123BB"
  select t.descripcion, count(*) over () into v_tarea, v_n
    from public.tareas_ot t where t.ot_id = o.id order by t.renglon nulls last, t.id limit 1;
  select dominio into v_dom from public.unidades where id = o.unidad_id;
  if v_fac is not null and o.nro_factura is distinct from v_fac then
    update public.ordenes_trabajo set nro_factura = v_fac where id = o.id;
  end if;

  insert into public.movimientos_cuenta_corriente
    (cliente_id, vehiculo_id, orden_reparacion_id, fecha_movimiento, fecha_vencimiento, tipo_movimiento, concepto,
     monto_debe, referencia_comprobante, observaciones)
  values (c.id, o.unidad_id, o.id, now(), v_venc, 'CARGO',
          concat_ws(' · ', public.numero_ot_texto(o.numero),
                    v_tarea || case when v_n > 1 then format(' y %s más', v_n - 1) else '' end,
                    'Patente ' || v_dom),
          v_monto, coalesce(v_fac, nullif(trim(o.nro_factura), '')), v_obs)
  returning id into v_id;

  update public.ordenes_trabajo set condicion_pago = 'CUENTA CORRIENTE', vencimiento_cc = null
   where id = o.id and (condicion_pago is distinct from 'CUENTA CORRIENTE' or vencimiento_cc is not null);
  insert into public.historial_ot (ot_id, tipo, detalle, usuario_id)
  values (o.id, 'CUENTA CORRIENTE', format('Cargo en cuenta corriente: %s, vence el %s%s', public.cc_pesos(v_monto),
          to_char(v_venc, 'DD/MM/YYYY'), case when v_excede then ' (autorizado sobre el límite)' else '' end), auth.uid());

  -- Si el cliente tenía saldo a favor, se usa en este cargo.
  perform public.cc_aplicar_credito(c.id);
  perform public.cc_recalcular(c.id);
  return jsonb_build_object('id', v_id, 'monto', v_monto, 'vencimiento', v_venc,
                            'saldo', public.cc_saldo(c.id), 'autorizado', v_excede,
                            'cubierto', (select monto_saldado from public.movimientos_cuenta_corriente where id = v_id));
end $$;

drop function if exists public.facturar_ot(bigint, text, numeric, text, boolean, boolean);
create or replace function public.facturar_ot(p_ot_id bigint, p_condicion text, p_monto numeric default null,
                                              p_factura text default null, p_autorizar boolean default false,
                                              p_pedir_autorizacion boolean default false, p_vencimiento date default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare o public.ordenes_trabajo; v_fac text := nullif(trim(coalesce(p_factura, '')), ''); v_cli text;
begin
  if not public.es_oficina_o_admin() then raise exception 'Solo Oficina o Administrador pueden facturar una OT'; end if;
  if p_condicion is null or p_condicion not in ('CONTADO', 'CUENTA CORRIENTE') then
    raise exception 'Elegí la condición de pago: contado o cuenta corriente';
  end if;
  select * into o from public.ordenes_trabajo where id = p_ot_id for update;
  if o.id is null then raise exception 'La OT no existe'; end if;
  if o.estado::text in ('FACTURADA', 'CERRADA') then raise exception 'La OT ya está facturada'; end if;

  update public.ordenes_trabajo
     set estado = 'FACTURADA', condicion_pago = p_condicion, nro_factura = coalesce(v_fac, nro_factura),
         vencimiento_cc = case when p_condicion = 'CUENTA CORRIENTE' then public.cc_validar_vencimiento(p_vencimiento) end
   where id = o.id;

  if p_condicion = 'CONTADO' then
    return jsonb_build_object('condicion', 'CONTADO');
  end if;

  if coalesce(p_pedir_autorizacion, false) then
    select nombre into v_cli from public.clientes where id = o.cliente_id;
    insert into public.avisos (para_rol, tipo, mensaje, ot_id)
    values ('ADMINISTRADOR', 'CUENTA CORRIENTE',
            format('%s de %s se facturó a cuenta corriente pero supera el límite de crédito: falta tu autorización para cargarla. Está en Cuentas corrientes.',
                   public.numero_ot_texto(o.numero), v_cli), o.id);
    insert into public.historial_ot (ot_id, tipo, detalle, usuario_id)
    values (o.id, 'CUENTA CORRIENTE', 'Facturada a cuenta corriente: supera el límite de crédito, espera autorización del Administrador'
            || coalesce(' · vencimiento elegido: ' || to_char(p_vencimiento, 'DD/MM/YYYY'), ''), auth.uid());
    return jsonb_build_object('condicion', 'CUENTA CORRIENTE', 'pendiente_autorizacion', true);
  end if;

  return public.cc_cargar_ot(o.id, p_monto, v_fac, p_autorizar, p_vencimiento) || jsonb_build_object('condicion', 'CUENTA CORRIENTE');
end $$;

-- Ajuste manual o nota de crédito (solo Administrador). p_vencimiento: solo si sube la deuda.
drop function if exists public.cc_registrar_ajuste(bigint, text, text, numeric, text, date, text, bigint, jsonb, text);
create or replace function public.cc_registrar_ajuste(p_cliente_id bigint, p_tipo text, p_sentido text, p_monto numeric,
                                                      p_concepto text, p_fecha date default null, p_referencia text default null,
                                                      p_vehiculo_id bigint default null, p_imputaciones jsonb default null,
                                                      p_observaciones text default null, p_vencimiento date default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare c public.clientes; v_monto numeric := round(p_monto, 2); v_id bigint; v_imp numeric := 0; v_fecha date;
begin
  if not public.es_admin() then raise exception 'Los ajustes y las notas de crédito los hace solo el Administrador'; end if;
  if p_tipo is null or p_tipo not in ('NOTA_CREDITO', 'AJUSTE') then raise exception 'Tipo de ajuste no válido'; end if;
  if p_sentido is null or p_sentido not in ('DEBE', 'HABER') then raise exception 'Elegí si el ajuste sube o baja la deuda'; end if;
  if p_tipo = 'NOTA_CREDITO' and p_sentido <> 'HABER' then raise exception 'Una nota de crédito siempre baja la deuda'; end if;
  if nullif(trim(coalesce(p_concepto, '')), '') is null then raise exception 'Escribí el concepto del ajuste'; end if;
  select * into c from public.clientes where id = p_cliente_id for update;
  if c.id is null then raise exception 'El cliente no existe'; end if;
  if not (v_monto > 0) then raise exception 'El importe tiene que ser mayor a cero'; end if;
  if p_fecha > public.cc_hoy() then raise exception 'La fecha no puede ser posterior a hoy'; end if;
  if p_vehiculo_id is not null and not exists (select 1 from public.unidades where id = p_vehiculo_id and cliente_id = c.id) then
    raise exception 'Esa unidad no es de este cliente';
  end if;
  v_fecha := coalesce(p_fecha, public.cc_hoy());

  insert into public.movimientos_cuenta_corriente
    (cliente_id, vehiculo_id, fecha_movimiento, fecha_vencimiento, tipo_movimiento, concepto, monto_debe, monto_haber,
     referencia_comprobante, observaciones)
  values (c.id, p_vehiculo_id, public.cc_momento(p_fecha),
          case when p_sentido = 'DEBE' then coalesce(public.cc_validar_vencimiento(p_vencimiento), v_fecha + c.dias_plazo_pago) end,
          p_tipo::public.cc_tipo_movimiento, trim(p_concepto),
          case when p_sentido = 'DEBE' then v_monto else 0 end, case when p_sentido = 'HABER' then v_monto else 0 end,
          nullif(trim(coalesce(p_referencia, '')), ''), nullif(trim(coalesce(p_observaciones, '')), ''))
  returning id into v_id;

  if p_sentido = 'HABER' then
    if p_imputaciones is null then v_imp := public.cc_aplicar_fifo(v_id);
    else v_imp := public.cc_imputar_lista(v_id, p_imputaciones); end if;
  else
    perform public.cc_aplicar_credito(c.id);
  end if;
  perform public.cc_recalcular(c.id);
  return jsonb_build_object('id', v_id, 'imputado', v_imp, 'saldo', public.cc_saldo(c.id));
end $$;

-- ---------------------------------------------------------------------
-- 2. Fecha de ingreso de la OT
-- ---------------------------------------------------------------------
-- crear_ot: p_fecha_ingreso vacío = hoy (hora de Argentina).
drop function if exists public.crear_ot(bigint, integer, public.tipo_unidad, jsonb, jsonb, text, text, text, time);
create or replace function public.crear_ot(
  p_unidad_id     bigint,
  p_km            integer,
  p_tipo          public.tipo_unidad,
  p_tareas        jsonb default '[]'::jsonb,
  p_repuestos     jsonb default '[]'::jsonb,
  p_observaciones text default null,
  p_presupuesto   text default null,
  p_ot_cliente    text default null,
  p_hora_ingreso  time default null,
  p_fecha_ingreso date default null
) returns bigint language plpgsql security invoker set search_path = public as $$
declare v_ot bigint; t jsonb; r jsonb; v_hoy date := public.cc_hoy();
begin
  if not public.es_oficina_o_admin() then
    raise exception 'Solo Oficina o Administrador pueden crear OT';
  end if;
  if p_unidad_id is null or p_km is null or p_tipo is null then
    raise exception 'Faltan datos obligatorios: unidad, KM y tipo de unidad';
  end if;
  if coalesce(jsonb_array_length(p_tareas), 0) + coalesce(jsonb_array_length(p_repuestos), 0) = 0 then
    raise exception 'La OT necesita al menos un trabajo o un repuesto';
  end if;

  if p_fecha_ingreso > v_hoy then raise exception 'La fecha de ingreso no puede ser posterior a hoy'; end if;
  if p_fecha_ingreso < date '2000-01-01' then raise exception 'Revisá el año de la fecha de ingreso'; end if;

  insert into public.ordenes_trabajo (unidad_id, km, tipo, observaciones, presupuesto, ot_cliente, hora_ingreso, fecha_ingreso)
  values (p_unidad_id, p_km, p_tipo, p_observaciones, p_presupuesto, p_ot_cliente, p_hora_ingreso, coalesce(p_fecha_ingreso, v_hoy))
  returning id into v_ot;

  for t in select * from jsonb_array_elements(coalesce(p_tareas, '[]'::jsonb)) loop
    insert into public.tareas_ot (ot_id, tempario_id, descripcion, horas, cantidad)
    values (v_ot, nullif(t ->> 'tempario_id', '')::bigint, t ->> 'descripcion',
            nullif(t ->> 'horas', '')::numeric, coalesce(nullif(t ->> 'cantidad', '')::numeric, 1));
  end loop;

  for r in select * from jsonb_array_elements(coalesce(p_repuestos, '[]'::jsonb)) loop
    insert into public.repuestos_ot (ot_id, codigo, cantidad)
    values (v_ot, r ->> 'codigo', (r ->> 'cantidad')::numeric);
  end loop;

  return v_ot;
end $$;

create or replace function public.antes_de_guardar_ot()
returns trigger language plpgsql security definer set search_path = public as $$
declare v_inicial integer;
begin
  if tg_op = 'INSERT' then
    if new.numero is null then
      perform pg_advisory_xact_lock(hashtext('numero_ot'));
      select nullif(valor, '')::integer into v_inicial
        from public.configuracion where clave = 'nro_ot_inicial';
      select greatest(coalesce(max(numero), 0) + 1, coalesce(v_inicial, 1))
        into new.numero from public.ordenes_trabajo;
    end if;
    select cliente_id into new.cliente_id from public.unidades where id = new.unidad_id;
    new.creado_por := coalesce(new.creado_por, auth.uid());
  else
    -- La fecha de ingreso la corrigen Oficina y Administrador, nunca a una fecha futura.
    if new.fecha_ingreso is distinct from old.fecha_ingreso then
      if not public.es_oficina_o_admin() then
        new.fecha_ingreso := old.fecha_ingreso;
      elsif new.fecha_ingreso > public.cc_hoy() then
        raise exception 'La fecha de ingreso no puede ser posterior a hoy';
      elsif new.fecha_ingreso < date '2000-01-01' then
        raise exception 'Revisá el año de la fecha de ingreso';
      end if;
    end if;
    if new.unidad_id is distinct from old.unidad_id then
      select cliente_id into new.cliente_id from public.unidades where id = new.unidad_id;
    end if;
    new.actualizado_en := now();
  end if;
  return new;
end $$;

-- ---------------------------------------------------------------------
-- 3. Permisos (los mismos que tenían)
-- ---------------------------------------------------------------------
revoke execute on function public.cc_validar_vencimiento(date), public.antes_de_guardar_ot() from public, anon;
revoke execute on function public.cc_total_ot(bigint), public.cc_cargar_ot(bigint, numeric, text, boolean, date),
  public.facturar_ot(bigint, text, numeric, text, boolean, boolean, date),
  public.cc_registrar_ajuste(bigint, text, text, numeric, text, date, text, bigint, jsonb, text, date),
  public.crear_ot(bigint, integer, public.tipo_unidad, jsonb, jsonb, text, text, text, time, date) from public, anon;
grant execute on function public.cc_total_ot(bigint), public.cc_cargar_ot(bigint, numeric, text, boolean, date),
  public.facturar_ot(bigint, text, numeric, text, boolean, boolean, date),
  public.cc_registrar_ajuste(bigint, text, text, numeric, text, date, text, bigint, jsonb, text, date),
  public.crear_ot(bigint, integer, public.tipo_unidad, jsonb, jsonb, text, text, text, time, date) to authenticated;

commit;

notify pgrst, 'reload schema';

select 'Paso 32 listo: vencimiento elegido y fecha de ingreso editable' as resultado;
