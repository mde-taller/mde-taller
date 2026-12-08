-- =====================================================================
--  MDE Electromecánica · Sistema de Órdenes de Trabajo
--  Paso 31 · Cuentas corrientes de clientes
--
--   - Cada cliente tiene: límite de crédito (vacío = sin límite), días de
--     plazo de pago (30 por defecto; 60 para los que ya pagaban a 60 días)
--     y una casilla para bloquear cargos nuevos a cuenta corriente.
--     Lo cambia solo el Administrador.
--   - Libro mayor por cliente (movimientos_cuenta_corriente):
--       CARGO        → aumenta la deuda (sale de una OT facturada).
--       PAGO         → baja la deuda (efectivo, transferencia, tarjeta, cheque u otro).
--       NOTA_CREDITO → baja la deuda.
--       AJUSTE       → sube o baja la deuda (ej.: saldo inicial).
--     Cada movimiento guarda el saldo acumulado del cliente después de él.
--   - Al facturar una OT se elige la condición de pago. Si es "Cuenta
--     corriente" se genera el CARGO con el total de la OT (con IVA 21 %),
--     vencimiento = fecha + días de plazo del cliente.
--   - Límite de crédito: si (saldo actual + cargo nuevo) lo supera, el cargo
--     no se hace salvo que lo autorice el Administrador. Oficina puede
--     facturar igual y pedirle la autorización (le llega un aviso).
--   - Pagos: se imputan a los cargos más viejos (automático) o a los que se
--     elijan. Lo que sobra queda a favor del cliente y se usa solo en el
--     próximo cargo.
--   - Vencimientos: los cargos con saldo y vencimiento pasado quedan VENCIDO.
--     Se revisa todos los días a las 00:05 (si Supabase tiene pg_cron) y
--     además cada vez que se abre Cuentas corrientes.
--   - Si una OT facturada vuelve a un estado anterior, su cargo se anula y los
--     pagos que tenía quedan a favor del cliente.
--   - Lo ven Oficina y Administrador. Pagos: Oficina y Administrador.
--     Ajustes, notas de crédito, anulaciones y condiciones: solo Administrador.
--
--  Correr después del paso 30. Se puede correr más de una vez sin problema.
-- =====================================================================
do $$
begin
  if to_regclass('public.precios_tarea_ot') is null then
    raise exception 'Primero corré el paso 30 (30_precio_fijo_60_dias.sql).';
  end if;
end $$;

begin;

-- ---------------------------------------------------------------------
-- 1. Listas fijas
-- ---------------------------------------------------------------------
do $$
begin
  if to_regtype('public.cc_tipo_movimiento') is null then
    create type public.cc_tipo_movimiento as enum ('CARGO', 'PAGO', 'NOTA_CREDITO', 'AJUSTE');
  end if;
  if to_regtype('public.cc_medio_pago') is null then
    create type public.cc_medio_pago as enum ('EFECTIVO', 'TRANSFERENCIA', 'TARJETA', 'CHEQUE', 'OTRO');
  end if;
  if to_regtype('public.cc_estado_pago') is null then
    create type public.cc_estado_pago as enum ('PENDIENTE', 'PARCIAL', 'SALDADO', 'VENCIDO');
  end if;
end $$;

-- ---------------------------------------------------------------------
-- 2. Condiciones de cuenta corriente en cada cliente
-- ---------------------------------------------------------------------
do $$
begin
  if not exists (select 1 from information_schema.columns
                  where table_schema = 'public' and table_name = 'clientes' and column_name = 'dias_plazo_pago') then
    alter table public.clientes add column dias_plazo_pago integer not null default 30
      constraint clientes_dias_plazo check (dias_plazo_pago between 0 and 365);
    -- Solo la primera vez: los que pagan a 60 días arrancan con 60 días de plazo.
    update public.clientes set dias_plazo_pago = 60 where paga_60_dias;
  end if;
end $$;
alter table public.clientes add column if not exists limite_credito numeric(14,2)
  constraint clientes_limite_credito check (limite_credito is null or limite_credito >= 0);
alter table public.clientes add column if not exists cuenta_corriente_habilitada boolean not null default true;

comment on column public.clientes.limite_credito is 'Deuda máxima permitida en cuenta corriente (importes con IVA). Vacío = sin límite.';
comment on column public.clientes.dias_plazo_pago is 'Días para el vencimiento de cada cargo en cuenta corriente.';
comment on column public.clientes.cuenta_corriente_habilitada is 'Si es false, no se le pueden hacer cargos nuevos a cuenta corriente.';

-- Las condiciones de cuenta corriente las cambia solo el Administrador.
create or replace function public.cliente_cc_solo_admin()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if (tg_op = 'INSERT' and (new.limite_credito is not null or new.dias_plazo_pago <> 30 or not new.cuenta_corriente_habilitada)) or
     (tg_op = 'UPDATE' and (new.limite_credito is distinct from old.limite_credito
                            or new.dias_plazo_pago is distinct from old.dias_plazo_pago
                            or new.cuenta_corriente_habilitada is distinct from old.cuenta_corriente_habilitada)) then
    if auth.uid() is not null and not public.es_admin() then
      raise exception 'El límite de crédito, el plazo de pago y el bloqueo de la cuenta corriente los cambia solo el Administrador';
    end if;
  end if;
  return new;
end $$;
revoke execute on function public.cliente_cc_solo_admin() from public, anon, authenticated;
drop trigger if exists cc_solo_admin on public.clientes;
create trigger cc_solo_admin before insert or update on public.clientes
  for each row execute function public.cliente_cc_solo_admin();

-- Condición de pago con la que se facturó la OT.
alter table public.ordenes_trabajo add column if not exists condicion_pago text
  constraint ot_condicion_pago check (condicion_pago in ('CONTADO', 'CUENTA CORRIENTE'));

-- ---------------------------------------------------------------------
-- 3. Movimientos de cuenta corriente (libro mayor) e imputaciones
-- ---------------------------------------------------------------------
create table if not exists public.movimientos_cuenta_corriente (
  id                      bigint generated by default as identity primary key,
  cliente_id              bigint not null references public.clientes (id),
  vehiculo_id             bigint references public.unidades (id) on delete set null,
  orden_reparacion_id     bigint references public.ordenes_trabajo (id) on delete set null,
  fecha_movimiento        timestamptz not null default now(),
  fecha_vencimiento       date,                                   -- solo cargos (y ajustes que suben la deuda)
  tipo_movimiento         public.cc_tipo_movimiento not null,
  concepto                text not null check (trim(concepto) <> ''),
  monto_debe              numeric(14,2) not null default 0 check (monto_debe >= 0),    -- aumenta la deuda
  monto_haber             numeric(14,2) not null default 0 check (monto_haber >= 0),   -- baja la deuda
  saldo_historico         numeric(14,2) not null default 0,       -- saldo del cliente después de este movimiento
  medio_pago              public.cc_medio_pago,
  referencia_comprobante  text,                                   -- N° de factura, recibo o cheque
  estado_pago             public.cc_estado_pago not null default 'PENDIENTE',
  -- Cargos: cuánto ya se cubrió. Pagos y créditos: cuánto ya se aplicó a cargos.
  monto_saldado           numeric(14,2) not null default 0 check (monto_saldado >= 0),
  observaciones           text,
  anulado                 boolean not null default false,         -- anulado: queda en el libro pero no suma
  anulado_por             uuid references public.usuarios (id),
  anulado_en              timestamptz,
  motivo_anulacion        text,
  creado_por              uuid references public.usuarios (id) default auth.uid(),
  creado_en               timestamptz not null default now(),
  constraint mcc_un_lado check ((monto_debe > 0) <> (monto_haber > 0)),
  constraint mcc_tipo_lado check ((tipo_movimiento = 'CARGO' and monto_debe > 0)
                                  or (tipo_movimiento in ('PAGO', 'NOTA_CREDITO') and monto_haber > 0)
                                  or tipo_movimiento = 'AJUSTE'),
  constraint mcc_vencimiento check (fecha_vencimiento is null or monto_debe > 0),
  constraint mcc_medio check (medio_pago is null or tipo_movimiento = 'PAGO'),
  constraint mcc_saldado check (monto_saldado <= monto_debe + monto_haber)
);
create index if not exists mcc_cliente on public.movimientos_cuenta_corriente (cliente_id, fecha_movimiento, id);
create index if not exists mcc_ot on public.movimientos_cuenta_corriente (orden_reparacion_id) where orden_reparacion_id is not null;
create index if not exists mcc_abiertos on public.movimientos_cuenta_corriente (fecha_vencimiento)
  where monto_debe > 0 and not anulado and estado_pago <> 'SALDADO';
-- Una OT tiene a lo sumo un cargo vigente.
create unique index if not exists mcc_un_cargo_por_ot on public.movimientos_cuenta_corriente (orden_reparacion_id)
  where tipo_movimiento = 'CARGO' and not anulado and orden_reparacion_id is not null;

-- Qué pago (o crédito) cubre qué cargo, y por cuánto.
create table if not exists public.imputaciones_cuenta_corriente (
  id          bigint generated by default as identity primary key,
  debe_id     bigint not null references public.movimientos_cuenta_corriente (id) on delete cascade,
  haber_id    bigint not null references public.movimientos_cuenta_corriente (id) on delete cascade,
  monto       numeric(14,2) not null check (monto > 0),
  automatica  boolean not null default false,
  creado_por  uuid references public.usuarios (id) default auth.uid(),
  creado_en   timestamptz not null default now(),
  constraint icc_distintos check (debe_id <> haber_id)
);
create index if not exists icc_debe on public.imputaciones_cuenta_corriente (debe_id);
create index if not exists icc_haber on public.imputaciones_cuenta_corriente (haber_id);

-- ---------------------------------------------------------------------
-- 4. Funciones internas
-- ---------------------------------------------------------------------
create or replace function public.cc_hoy()
returns date language sql stable as $$ select (now() at time zone 'America/Argentina/Buenos_Aires')::date $$;

-- $ 1.234.567,89
create or replace function public.cc_pesos(p numeric)
returns text language sql immutable as $$
  select '$ ' || translate(to_char(coalesce(p, 0), 'FM999,999,999,990.00'), ',.', '.,');
$$;

create or replace function public.cc_texto_medio(p public.cc_medio_pago)
returns text language sql immutable as $$
  select case p when 'EFECTIVO' then 'Efectivo' when 'TRANSFERENCIA' then 'Transferencia' when 'TARJETA' then 'Tarjeta'
                when 'CHEQUE' then 'Cheque' else 'Otro' end;
$$;

-- Saldo del cliente (positivo = debe; negativo = a favor).
create or replace function public.cc_saldo(p_cliente bigint)
returns numeric language sql stable security definer set search_path = public as $$
  select coalesce(sum(monto_debe - monto_haber), 0) from public.movimientos_cuenta_corriente
   where cliente_id = p_cliente and not anulado;
$$;

-- Cuánto de un movimiento ya está imputado.
create or replace function public.cc_imputado(p_mov bigint)
returns numeric language sql stable security definer set search_path = public as $$
  select coalesce(sum(monto), 0) from public.imputaciones_cuenta_corriente where debe_id = p_mov or haber_id = p_mov;
$$;

-- Recalcula monto_saldado, estado_pago y saldo_historico de todos los movimientos del cliente.
create or replace function public.cc_recalcular(p_cliente bigint)
returns void language plpgsql security definer set search_path = public as $$
declare v_hoy date := public.cc_hoy();
begin
  update public.movimientos_cuenta_corriente m set monto_saldado = x.aplicado
    from (select m2.id, coalesce((select sum(i.monto) from public.imputaciones_cuenta_corriente i
                                   where i.debe_id = m2.id or i.haber_id = m2.id), 0) as aplicado
            from public.movimientos_cuenta_corriente m2 where m2.cliente_id = p_cliente) x
   where m.id = x.id and m.monto_saldado <> x.aplicado;

  update public.movimientos_cuenta_corriente m set estado_pago = x.estado
    from (select id, (case
            when anulado then 'SALDADO'
            when monto_debe > 0 then case when monto_saldado >= monto_debe then 'SALDADO'
                                          when fecha_vencimiento < v_hoy then 'VENCIDO'
                                          when monto_saldado > 0 then 'PARCIAL' else 'PENDIENTE' end
            else case when monto_saldado >= monto_haber then 'SALDADO'
                      when monto_saldado > 0 then 'PARCIAL' else 'PENDIENTE' end
          end)::public.cc_estado_pago as estado
            from public.movimientos_cuenta_corriente where cliente_id = p_cliente) x
   where m.id = x.id and m.estado_pago <> x.estado;

  update public.movimientos_cuenta_corriente m set saldo_historico = x.saldo
    from (select id, sum(case when anulado then 0 else monto_debe - monto_haber end)
                       over (order by fecha_movimiento, id rows between unbounded preceding and current row) as saldo
            from public.movimientos_cuenta_corriente where cliente_id = p_cliente) x
   where m.id = x.id and m.saldo_historico <> x.saldo;
end $$;

-- Aplica lo que le queda a un pago/crédito a los cargos pendientes más viejos (FIFO). Devuelve lo aplicado.
create or replace function public.cc_aplicar_fifo(p_haber bigint)
returns numeric language plpgsql security definer set search_path = public as $$
declare h public.movimientos_cuenta_corriente; d record; v_resto numeric; v_monto numeric; v_total numeric := 0;
begin
  select * into h from public.movimientos_cuenta_corriente where id = p_haber;
  if h.id is null or h.anulado or h.monto_haber <= 0 then return 0; end if;
  v_resto := h.monto_haber - public.cc_imputado(h.id);
  for d in
    select m.id, m.monto_debe - public.cc_imputado(m.id) as pendiente
      from public.movimientos_cuenta_corriente m
     where m.cliente_id = h.cliente_id and m.monto_debe > 0 and not m.anulado
     order by m.fecha_movimiento, m.id
  loop
    exit when v_resto <= 0;
    continue when d.pendiente <= 0;
    v_monto := least(v_resto, d.pendiente);
    insert into public.imputaciones_cuenta_corriente (debe_id, haber_id, monto, automatica) values (d.id, h.id, v_monto, true);
    v_resto := v_resto - v_monto;
    v_total := v_total + v_monto;
  end loop;
  return v_total;
end $$;

-- Usa el saldo a favor del cliente (pagos y créditos sin aplicar) en sus cargos pendientes.
create or replace function public.cc_aplicar_credito(p_cliente bigint)
returns numeric language plpgsql security definer set search_path = public as $$
declare h record; v_total numeric := 0;
begin
  for h in select id from public.movimientos_cuenta_corriente
            where cliente_id = p_cliente and monto_haber > 0 and not anulado
            order by fecha_movimiento, id
  loop
    v_total := v_total + public.cc_aplicar_fifo(h.id);
  end loop;
  return v_total;
end $$;

-- Imputación elegida a mano: p_imputaciones = [{"id": <cargo>, "monto": <importe>}, ...]
create or replace function public.cc_imputar_lista(p_haber bigint, p_imputaciones jsonb)
returns numeric language plpgsql security definer set search_path = public as $$
declare h public.movimientos_cuenta_corriente; d public.movimientos_cuenta_corriente; e jsonb;
        v_resto numeric; v_monto numeric; v_pend numeric; v_total numeric := 0;
begin
  select * into h from public.movimientos_cuenta_corriente where id = p_haber;
  if h.id is null or h.anulado or h.monto_haber <= 0 then raise exception 'Ese movimiento no se puede imputar'; end if;
  if jsonb_typeof(p_imputaciones) <> 'array' then raise exception 'Imputación no válida'; end if;
  v_resto := h.monto_haber - public.cc_imputado(h.id);
  for e in select * from jsonb_array_elements(p_imputaciones) loop
    v_monto := round(nullif(e ->> 'monto', '')::numeric, 2);
    continue when v_monto is null or v_monto <= 0;
    select * into d from public.movimientos_cuenta_corriente where id = nullif(e ->> 'id', '')::bigint;
    if d.id is null or d.cliente_id <> h.cliente_id or d.monto_debe <= 0 or d.anulado then
      raise exception 'Uno de los cargos elegidos no es de este cliente o ya no está vigente';
    end if;
    v_pend := d.monto_debe - public.cc_imputado(d.id);
    if v_monto > v_pend then
      raise exception 'A "%" le quedan % por cubrir: no se le puede imputar %', d.concepto, public.cc_pesos(v_pend), public.cc_pesos(v_monto);
    end if;
    if v_monto > v_resto then
      raise exception 'Lo imputado supera lo que queda del pago (%)', public.cc_pesos(v_resto);
    end if;
    insert into public.imputaciones_cuenta_corriente (debe_id, haber_id, monto) values (d.id, h.id, v_monto);
    v_resto := v_resto - v_monto;
    v_total := v_total + v_monto;
  end loop;
  return v_total;
end $$;

-- Pone VENCIDO (o lo saca) en todos los cargos según la fecha de hoy. Devuelve cuántos cambiaron.
create or replace function public.cc_actualizar_vencimientos()
returns integer language plpgsql security definer set search_path = public as $$
declare v_n integer;
begin
  update public.movimientos_cuenta_corriente m
     set estado_pago = x.estado
    from (select id, (case when monto_saldado >= monto_debe then 'SALDADO'
                           when fecha_vencimiento < public.cc_hoy() then 'VENCIDO'
                           when monto_saldado > 0 then 'PARCIAL' else 'PENDIENTE' end)::public.cc_estado_pago as estado
            from public.movimientos_cuenta_corriente
           where monto_debe > 0 and not anulado) x
   where m.id = x.id and m.estado_pago <> x.estado;
  get diagnostics v_n = row_count;
  return v_n;
end $$;

-- ---------------------------------------------------------------------
-- 5. Total de la OT (lo mismo que muestra la pantalla de la OT: mano de obra + repuestos + IVA 21 %)
-- ---------------------------------------------------------------------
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
    'sin_precio', v_sin, 'sin_valor_hora', v_sin_vh,
    'cargo', (select jsonb_build_object('id', m.id, 'monto', m.monto_debe, 'vencimiento', m.fecha_vencimiento,
                                        'estado', m.estado_pago, 'saldado', m.monto_saldado)
                from public.movimientos_cuenta_corriente m
               where m.orden_reparacion_id = o.id and m.tipo_movimiento = 'CARGO' and not m.anulado),
    'cliente', jsonb_build_object('id', c.id, 'nombre', c.nombre, 'saldo', v_saldo, 'limite_credito', c.limite_credito,
                                  'dias_plazo_pago', c.dias_plazo_pago, 'habilitada', c.cuenta_corriente_habilitada,
                                  'vencido', (select coalesce(sum(monto_debe - monto_saldado), 0) from public.movimientos_cuenta_corriente
                                               where cliente_id = c.id and not anulado and monto_debe > 0 and estado_pago = 'VENCIDO')));
end $$;

-- ---------------------------------------------------------------------
-- 6. Cargo de una OT facturada en la cuenta corriente
--    p_monto: vacío = total de la OT. p_autorizar: el Administrador autoriza pasar el límite.
-- ---------------------------------------------------------------------
create or replace function public.cc_cargar_ot(p_ot_id bigint, p_monto numeric default null, p_factura text default null,
                                               p_autorizar boolean default false)
returns jsonb language plpgsql security definer set search_path = public as $$
declare o public.ordenes_trabajo; c public.clientes; v_tot jsonb; v_monto numeric; v_saldo numeric; v_id bigint;
        v_hoy date := public.cc_hoy(); v_tarea text; v_n integer; v_dom text; v_obs text; v_excede boolean := false;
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
  values (c.id, o.unidad_id, o.id, now(), v_hoy + c.dias_plazo_pago, 'CARGO',
          concat_ws(' · ', public.numero_ot_texto(o.numero),
                    v_tarea || case when v_n > 1 then format(' y %s más', v_n - 1) else '' end,
                    'Patente ' || v_dom),
          v_monto, coalesce(v_fac, nullif(trim(o.nro_factura), '')), v_obs)
  returning id into v_id;

  update public.ordenes_trabajo set condicion_pago = 'CUENTA CORRIENTE'
   where id = o.id and condicion_pago is distinct from 'CUENTA CORRIENTE';
  insert into public.historial_ot (ot_id, tipo, detalle, usuario_id)
  values (o.id, 'CUENTA CORRIENTE', format('Cargo en cuenta corriente: %s, vence el %s%s', public.cc_pesos(v_monto),
          to_char(v_hoy + c.dias_plazo_pago, 'DD/MM/YYYY'), case when v_excede then ' (autorizado sobre el límite)' else '' end), auth.uid());

  -- Si el cliente tenía saldo a favor, se usa en este cargo.
  perform public.cc_aplicar_credito(c.id);
  perform public.cc_recalcular(c.id);
  return jsonb_build_object('id', v_id, 'monto', v_monto, 'vencimiento', v_hoy + c.dias_plazo_pago,
                            'saldo', public.cc_saldo(c.id), 'autorizado', v_excede,
                            'cubierto', (select monto_saldado from public.movimientos_cuenta_corriente where id = v_id));
end $$;

-- ---------------------------------------------------------------------
-- 7. Facturar una OT eligiendo la condición de pago
--    p_pedir_autorizacion: Oficina factura igual y le avisa al Administrador
--    que falta autorizar el cargo (porque supera el límite).
-- ---------------------------------------------------------------------
create or replace function public.facturar_ot(p_ot_id bigint, p_condicion text, p_monto numeric default null,
                                              p_factura text default null, p_autorizar boolean default false,
                                              p_pedir_autorizacion boolean default false)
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
     set estado = 'FACTURADA', condicion_pago = p_condicion, nro_factura = coalesce(v_fac, nro_factura)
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
    values (o.id, 'CUENTA CORRIENTE', 'Facturada a cuenta corriente: supera el límite de crédito, espera autorización del Administrador', auth.uid());
    return jsonb_build_object('condicion', 'CUENTA CORRIENTE', 'pendiente_autorizacion', true);
  end if;

  return public.cc_cargar_ot(o.id, p_monto, v_fac, p_autorizar) || jsonb_build_object('condicion', 'CUENTA CORRIENTE');
end $$;

-- ---------------------------------------------------------------------
-- 8. Pagos, ajustes, imputaciones y anulaciones
-- ---------------------------------------------------------------------
-- Momento del movimiento: hoy = ahora; otro día = ese día a las 12 (hora de Argentina).
create or replace function public.cc_momento(p_fecha date)
returns timestamptz language sql stable as $$
  select case when p_fecha is null or p_fecha = public.cc_hoy() then now()
              else (p_fecha::timestamp + time '12:00') at time zone 'America/Argentina/Buenos_Aires' end;
$$;

-- p_imputaciones: null = automática (cargos más viejos); [] = a cuenta (sin imputar); [{id, monto}] = elegida.
create or replace function public.cc_registrar_pago(p_cliente_id bigint, p_monto numeric, p_medio text,
                                                    p_fecha date default null, p_referencia text default null,
                                                    p_concepto text default null, p_imputaciones jsonb default null,
                                                    p_vehiculo_id bigint default null, p_observaciones text default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare c public.clientes; v_medio public.cc_medio_pago; v_monto numeric := round(p_monto, 2); v_id bigint; v_imp numeric;
        v_ref text := nullif(trim(coalesce(p_referencia, '')), '');
begin
  if not public.es_oficina_o_admin() then raise exception 'Solo Oficina o Administrador pueden registrar pagos'; end if;
  select * into c from public.clientes where id = p_cliente_id for update;
  if c.id is null then raise exception 'El cliente no existe'; end if;
  if not (v_monto > 0) then raise exception 'El importe del pago tiene que ser mayor a cero'; end if;
  if p_medio is null or p_medio not in ('EFECTIVO', 'TRANSFERENCIA', 'TARJETA', 'CHEQUE', 'OTRO') then
    raise exception 'Elegí el medio de pago';
  end if;
  v_medio := p_medio::public.cc_medio_pago;
  if p_fecha > public.cc_hoy() then raise exception 'La fecha del pago no puede ser posterior a hoy'; end if;
  if p_vehiculo_id is not null and not exists (select 1 from public.unidades where id = p_vehiculo_id and cliente_id = c.id) then
    raise exception 'Esa unidad no es de este cliente';
  end if;

  insert into public.movimientos_cuenta_corriente
    (cliente_id, vehiculo_id, fecha_movimiento, tipo_movimiento, concepto, monto_haber, medio_pago, referencia_comprobante, observaciones)
  values (c.id, p_vehiculo_id, public.cc_momento(p_fecha), 'PAGO',
          coalesce(nullif(trim(coalesce(p_concepto, '')), ''), 'Pago · ' || public.cc_texto_medio(v_medio) || coalesce(' N° ' || v_ref, '')),
          v_monto, v_medio, v_ref, nullif(trim(coalesce(p_observaciones, '')), ''))
  returning id into v_id;

  if p_imputaciones is null then v_imp := public.cc_aplicar_fifo(v_id);
  else v_imp := public.cc_imputar_lista(v_id, p_imputaciones); end if;
  perform public.cc_recalcular(c.id);
  return jsonb_build_object('id', v_id, 'imputado', v_imp, 'a_favor', v_monto - v_imp, 'saldo', public.cc_saldo(c.id));
end $$;

-- Ajuste manual o nota de crédito (solo Administrador).
--   p_tipo: 'NOTA_CREDITO' o 'AJUSTE'. p_sentido: 'DEBE' (sube la deuda) o 'HABER' (baja la deuda).
create or replace function public.cc_registrar_ajuste(p_cliente_id bigint, p_tipo text, p_sentido text, p_monto numeric,
                                                      p_concepto text, p_fecha date default null, p_referencia text default null,
                                                      p_vehiculo_id bigint default null, p_imputaciones jsonb default null,
                                                      p_observaciones text default null)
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
          case when p_sentido = 'DEBE' then v_fecha + c.dias_plazo_pago end,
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

-- Imputar lo que le queda a un pago o crédito. p_imputaciones null = automática.
-- p_rehacer: primero se borra cómo estaba imputado (para imputarlo de nuevo).
create or replace function public.cc_imputar_saldo(p_haber_id bigint, p_imputaciones jsonb default null, p_rehacer boolean default false)
returns jsonb language plpgsql security definer set search_path = public as $$
declare h public.movimientos_cuenta_corriente; v_imp numeric;
begin
  if not public.es_oficina_o_admin() then raise exception 'Solo Oficina o Administrador pueden imputar pagos'; end if;
  select * into h from public.movimientos_cuenta_corriente where id = p_haber_id;
  if h.id is null or h.anulado or h.monto_haber <= 0 then raise exception 'Ese movimiento no se puede imputar'; end if;
  perform 1 from public.clientes where id = h.cliente_id for update;
  if coalesce(p_rehacer, false) then delete from public.imputaciones_cuenta_corriente where haber_id = h.id; end if;
  if p_imputaciones is null then v_imp := public.cc_aplicar_fifo(h.id);
  else v_imp := public.cc_imputar_lista(h.id, p_imputaciones); end if;
  perform public.cc_recalcular(h.cliente_id);
  return jsonb_build_object('imputado', v_imp, 'a_favor', h.monto_haber - public.cc_imputado(h.id), 'saldo', public.cc_saldo(h.cliente_id));
end $$;

-- Anular un movimiento (solo Administrador). Queda en el libro tachado y deja de sumar.
create or replace function public.cc_anular_movimiento(p_id bigint, p_motivo text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare m public.movimientos_cuenta_corriente;
begin
  if not public.es_admin() then raise exception 'Solo el Administrador puede anular movimientos de cuenta corriente'; end if;
  if nullif(trim(coalesce(p_motivo, '')), '') is null then raise exception 'Escribí por qué se anula'; end if;
  select * into m from public.movimientos_cuenta_corriente where id = p_id;
  if m.id is null then raise exception 'El movimiento no existe'; end if;
  if m.anulado then raise exception 'Ese movimiento ya está anulado'; end if;
  perform 1 from public.clientes where id = m.cliente_id for update;
  delete from public.imputaciones_cuenta_corriente where debe_id = m.id or haber_id = m.id;
  update public.movimientos_cuenta_corriente
     set anulado = true, anulado_por = auth.uid(), anulado_en = now(), motivo_anulacion = trim(p_motivo)
   where id = m.id;
  if m.tipo_movimiento = 'CARGO' and m.orden_reparacion_id is not null then
    -- La OT queda sin condición de pago (no vuelve a aparecer como "pendiente de cargar").
    update public.ordenes_trabajo set condicion_pago = null where id = m.orden_reparacion_id;
    insert into public.historial_ot (ot_id, tipo, detalle, usuario_id)
    values (m.orden_reparacion_id, 'CUENTA CORRIENTE', 'Se anuló el cargo en cuenta corriente: ' || trim(p_motivo), auth.uid());
  end if;
  -- Lo que quedó libre (pagos de un cargo anulado) se vuelve a aplicar a otros cargos pendientes.
  perform public.cc_aplicar_credito(m.cliente_id);
  perform public.cc_recalcular(m.cliente_id);
  return jsonb_build_object('saldo', public.cc_saldo(m.cliente_id));
end $$;

-- Condiciones de cuenta corriente de un cliente (solo Administrador). p_limite null = sin límite.
create or replace function public.cc_condiciones_cliente(p_cliente_id bigint, p_limite numeric, p_dias integer, p_habilitada boolean)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not public.es_admin() then raise exception 'Las condiciones de cuenta corriente las cambia solo el Administrador'; end if;
  if p_limite is not null and p_limite < 0 then raise exception 'El límite de crédito no puede ser negativo'; end if;
  if p_dias is null or p_dias < 0 or p_dias > 365 then raise exception 'Los días de plazo tienen que ser entre 0 y 365'; end if;
  update public.clientes set limite_credito = round(p_limite, 2), dias_plazo_pago = p_dias,
                             cuenta_corriente_habilitada = coalesce(p_habilitada, true)
   where id = p_cliente_id;
  if not found then raise exception 'El cliente no existe'; end if;
end $$;

-- ---------------------------------------------------------------------
-- 9. La OT vuelve a un estado anterior a facturada → se anula su cargo
-- ---------------------------------------------------------------------
create or replace function public.cc_ot_cambio_estado()
returns trigger language plpgsql security definer set search_path = public as $$
declare m record;
begin
  if old.estado::text in ('FACTURADA', 'CERRADA') and new.estado::text not in ('FACTURADA', 'CERRADA') then
    for m in select id, cliente_id from public.movimientos_cuenta_corriente
              where orden_reparacion_id = new.id and tipo_movimiento = 'CARGO' and not anulado loop
      perform 1 from public.clientes where id = m.cliente_id for update;
      delete from public.imputaciones_cuenta_corriente where debe_id = m.id;
      update public.movimientos_cuenta_corriente
         set anulado = true, anulado_por = auth.uid(), anulado_en = now(),
             motivo_anulacion = 'La OT volvió al estado ' || new.estado::text
       where id = m.id;
      insert into public.historial_ot (ot_id, tipo, detalle, usuario_id)
      values (new.id, 'CUENTA CORRIENTE', 'Se anuló el cargo en cuenta corriente porque la OT volvió a ' || new.estado::text, auth.uid());
      perform public.cc_aplicar_credito(m.cliente_id);
      perform public.cc_recalcular(m.cliente_id);
    end loop;
  end if;
  return null;
end $$;
revoke execute on function public.cc_ot_cambio_estado() from public, anon, authenticated;
drop trigger if exists ot_cuenta_corriente on public.ordenes_trabajo;
create trigger ot_cuenta_corriente after update of estado on public.ordenes_trabajo
  for each row when (old.estado is distinct from new.estado) execute function public.cc_ot_cambio_estado();

-- No se puede eliminar una OT con un cargo vigente en cuenta corriente.
create or replace function public.cc_ot_antes_de_borrar()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if exists (select 1 from public.movimientos_cuenta_corriente
              where orden_reparacion_id = old.id and tipo_movimiento = 'CARGO' and not anulado) then
    raise exception 'La OT tiene un cargo en cuenta corriente: anulalo (o cambiá el estado de la OT) antes de eliminarla';
  end if;
  return old;
end $$;
revoke execute on function public.cc_ot_antes_de_borrar() from public, anon, authenticated;
drop trigger if exists ot_cc_antes_de_borrar on public.ordenes_trabajo;
create trigger ot_cc_antes_de_borrar before delete on public.ordenes_trabajo
  for each row execute function public.cc_ot_antes_de_borrar();

-- ---------------------------------------------------------------------
-- 10. Consultas para la pantalla
-- ---------------------------------------------------------------------
-- Listado de deudores con los indicadores de arriba.
create or replace function public.cc_resumen()
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_clientes jsonb;
begin
  if not public.es_oficina_o_admin() then raise exception 'Solo Oficina o Administrador pueden ver las cuentas corrientes'; end if;
  perform public.cc_actualizar_vencimientos();
  select coalesce(jsonb_agg(to_jsonb(x) order by x.saldo desc, x.nombre), '[]'::jsonb) into v_clientes from (
    select c.id, c.nombre, c.telefono, c.limite_credito, c.dias_plazo_pago,
           c.cuenta_corriente_habilitada as habilitada, c.paga_60_dias,
           coalesce(s.saldo, 0) as saldo, coalesce(s.vencido, 0) as vencido, coalesce(s.a_favor, 0) as a_favor,
           coalesce(s.movimientos, 0) as movimientos, s.proximo_vencimiento, s.vencido_desde, s.ultimo_pago,
           coalesce((select jsonb_agg(u.dominio order by u.dominio) from public.unidades u where u.cliente_id = c.id), '[]'::jsonb) as dominios
      from public.clientes c
      left join lateral (
        select sum(m.monto_debe - m.monto_haber) as saldo,
               sum(m.monto_debe - m.monto_saldado) filter (where m.monto_debe > 0 and m.estado_pago = 'VENCIDO') as vencido,
               sum(m.monto_haber - m.monto_saldado) filter (where m.monto_haber > 0) as a_favor,
               count(*) as movimientos,
               min(m.fecha_vencimiento) filter (where m.monto_debe > 0 and m.estado_pago in ('PENDIENTE', 'PARCIAL')) as proximo_vencimiento,
               min(m.fecha_vencimiento) filter (where m.monto_debe > 0 and m.estado_pago = 'VENCIDO') as vencido_desde,
               max(m.fecha_movimiento) filter (where m.tipo_movimiento = 'PAGO') as ultimo_pago
          from public.movimientos_cuenta_corriente m
         where m.cliente_id = c.id and not m.anulado) s on true
  ) x;
  return jsonb_build_object(
    'hoy', public.cc_hoy(),
    'total_a_cobrar', (select coalesce(sum(greatest((e ->> 'saldo')::numeric, 0)), 0) from jsonb_array_elements(v_clientes) e),
    'deuda_vencida', (select coalesce(sum((e ->> 'vencido')::numeric), 0) from jsonb_array_elements(v_clientes) e),
    'clientes_con_deuda', (select count(*) from jsonb_array_elements(v_clientes) e where (e ->> 'saldo')::numeric > 0),
    'clientes_con_vencido', (select count(*) from jsonb_array_elements(v_clientes) e where (e ->> 'vencido')::numeric > 0),
    'clientes', v_clientes,
    -- OT facturadas a cuenta corriente que todavía no tienen su cargo (esperan autorización).
    'pendientes', coalesce((select jsonb_agg(jsonb_build_object('ot_id', o.id, 'numero', o.numero, 'cliente_id', o.cliente_id,
                                                                'cliente', c.nombre, 'dominio', u.dominio) order by o.numero)
                              from public.ordenes_trabajo o
                              join public.clientes c on c.id = o.cliente_id
                              join public.unidades u on u.id = o.unidad_id
                             where o.estado::text in ('FACTURADA', 'CERRADA') and o.condicion_pago = 'CUENTA CORRIENTE'
                               and not exists (select 1 from public.movimientos_cuenta_corriente m
                                                where m.orden_reparacion_id = o.id and m.tipo_movimiento = 'CARGO' and not m.anulado)),
                           '[]'::jsonb));
end $$;

-- Estado de cuenta de un cliente: libro mayor completo con sus imputaciones.
create or replace function public.cc_estado_cuenta(p_cliente_id bigint)
returns jsonb language plpgsql security definer set search_path = public as $$
declare c public.clientes;
begin
  if not public.es_oficina_o_admin() then raise exception 'Solo Oficina o Administrador pueden ver las cuentas corrientes'; end if;
  select * into c from public.clientes where id = p_cliente_id;
  if c.id is null then raise exception 'El cliente no existe'; end if;
  perform public.cc_recalcular(c.id);
  return jsonb_build_object(
    'hoy', public.cc_hoy(),
    'cliente', jsonb_build_object('id', c.id, 'nombre', c.nombre, 'cuit', c.cuit, 'telefono', c.telefono, 'email', c.email,
                                  'direccion', c.direccion, 'contacto', c.contacto, 'limite_credito', c.limite_credito,
                                  'dias_plazo_pago', c.dias_plazo_pago, 'habilitada', c.cuenta_corriente_habilitada,
                                  'paga_60_dias', c.paga_60_dias),
    'saldo', public.cc_saldo(c.id),
    'movimientos', coalesce((select jsonb_agg(jsonb_build_object(
        'id', m.id, 'fecha', m.fecha_movimiento, 'vencimiento', m.fecha_vencimiento, 'tipo', m.tipo_movimiento,
        'concepto', m.concepto, 'debe', m.monto_debe, 'haber', m.monto_haber, 'saldo', m.saldo_historico,
        'medio', m.medio_pago, 'referencia', m.referencia_comprobante, 'estado', m.estado_pago, 'saldado', m.monto_saldado,
        'observaciones', m.observaciones, 'anulado', m.anulado, 'motivo_anulacion', m.motivo_anulacion, 'anulado_en', m.anulado_en,
        'anulado_por', (select nombre from public.usuarios where id = m.anulado_por),
        'ot_id', m.orden_reparacion_id, 'ot_numero', o.numero, 'vehiculo_id', m.vehiculo_id, 'dominio', u.dominio, 'interno', u.interno,
        'creado_por', (select nombre from public.usuarios where id = m.creado_por), 'creado_en', m.creado_en,
        'imputaciones', coalesce((select jsonb_agg(jsonb_build_object('id', i.id, 'otro_id', case when i.debe_id = m.id then i.haber_id else i.debe_id end,
                                                                       'monto', i.monto, 'automatica', i.automatica) order by i.id)
                                    from public.imputaciones_cuenta_corriente i where i.debe_id = m.id or i.haber_id = m.id), '[]'::jsonb))
        order by m.fecha_movimiento, m.id)
      from public.movimientos_cuenta_corriente m
      left join public.ordenes_trabajo o on o.id = m.orden_reparacion_id
      left join public.unidades u on u.id = m.vehiculo_id
     where m.cliente_id = c.id), '[]'::jsonb),
    'unidades', coalesce((select jsonb_agg(jsonb_build_object('id', u.id, 'dominio', u.dominio, 'interno', u.interno) order by u.dominio)
                            from public.unidades u where u.cliente_id = c.id), '[]'::jsonb),
    -- OT facturadas sin cargo vigente (las "a cuenta corriente" primero: esperan autorización).
    'ots_sin_cargar', coalesce((select jsonb_agg(jsonb_build_object('id', o.id, 'numero', o.numero, 'estado', o.estado,
                                                                    'condicion', o.condicion_pago, 'dominio', u.dominio,
                                                                    'fecha_salida', o.fecha_salida, 'nro_factura', o.nro_factura)
                                                 order by (o.condicion_pago = 'CUENTA CORRIENTE') desc nulls last, o.numero desc)
                                  from (select * from public.ordenes_trabajo o2
                                         where o2.cliente_id = c.id and o2.estado::text in ('FACTURADA', 'CERRADA')
                                           and o2.condicion_pago is distinct from 'CONTADO'
                                           and not exists (select 1 from public.movimientos_cuenta_corriente m
                                                            where m.orden_reparacion_id = o2.id and m.tipo_movimiento = 'CARGO' and not m.anulado)
                                         order by (o2.condicion_pago = 'CUENTA CORRIENTE') desc nulls last, o2.numero desc limit 100) o
                                  join public.unidades u on u.id = o.unidad_id), '[]'::jsonb));
end $$;

-- ---------------------------------------------------------------------
-- 11. Permisos: lo ven Oficina y Administrador; se cambia solo con las funciones.
-- ---------------------------------------------------------------------
alter table public.movimientos_cuenta_corriente enable row level security;
drop policy if exists ver on public.movimientos_cuenta_corriente;
create policy ver on public.movimientos_cuenta_corriente for select to authenticated using (public.es_oficina_o_admin());
revoke all on public.movimientos_cuenta_corriente from anon;
revoke insert, update, delete, truncate on public.movimientos_cuenta_corriente from authenticated;
grant select on public.movimientos_cuenta_corriente to authenticated;

alter table public.imputaciones_cuenta_corriente enable row level security;
drop policy if exists ver on public.imputaciones_cuenta_corriente;
create policy ver on public.imputaciones_cuenta_corriente for select to authenticated using (public.es_oficina_o_admin());
revoke all on public.imputaciones_cuenta_corriente from anon;
revoke insert, update, delete, truncate on public.imputaciones_cuenta_corriente from authenticated;
grant select on public.imputaciones_cuenta_corriente to authenticated;

-- Funciones internas: no se llaman desde la app.
revoke execute on function public.cc_saldo(bigint), public.cc_imputado(bigint), public.cc_recalcular(bigint),
  public.cc_aplicar_fifo(bigint), public.cc_aplicar_credito(bigint), public.cc_imputar_lista(bigint, jsonb),
  public.cc_momento(date) from public, anon, authenticated;
-- Funciones de la app.
revoke execute on function public.cc_total_ot(bigint), public.cc_cargar_ot(bigint, numeric, text, boolean),
  public.facturar_ot(bigint, text, numeric, text, boolean, boolean),
  public.cc_registrar_pago(bigint, numeric, text, date, text, text, jsonb, bigint, text),
  public.cc_registrar_ajuste(bigint, text, text, numeric, text, date, text, bigint, jsonb, text),
  public.cc_imputar_saldo(bigint, jsonb, boolean), public.cc_anular_movimiento(bigint, text),
  public.cc_condiciones_cliente(bigint, numeric, integer, boolean), public.cc_resumen(), public.cc_estado_cuenta(bigint),
  public.cc_actualizar_vencimientos() from public, anon;
grant execute on function public.cc_total_ot(bigint), public.cc_cargar_ot(bigint, numeric, text, boolean),
  public.facturar_ot(bigint, text, numeric, text, boolean, boolean),
  public.cc_registrar_pago(bigint, numeric, text, date, text, text, jsonb, bigint, text),
  public.cc_registrar_ajuste(bigint, text, text, numeric, text, date, text, bigint, jsonb, text),
  public.cc_imputar_saldo(bigint, jsonb, boolean), public.cc_anular_movimiento(bigint, text),
  public.cc_condiciones_cliente(bigint, numeric, integer, boolean), public.cc_resumen(), public.cc_estado_cuenta(bigint),
  public.cc_actualizar_vencimientos() to authenticated;

commit;

-- ---------------------------------------------------------------------
-- 12. Revisión diaria de vencimientos (00:05 de Argentina = 03:05 UTC).
--     Usa pg_cron de Supabase. Si no se puede activar, no pasa nada:
--     los vencimientos se revisan igual cada vez que se abre Cuentas corrientes.
-- ---------------------------------------------------------------------
do $$
begin
  begin
    create extension if not exists pg_cron with schema pg_catalog;
  exception when others then
    begin
      create extension if not exists pg_cron;
    exception when others then
      raise notice 'No se pudo activar pg_cron (%). Los vencimientos se revisan al abrir Cuentas corrientes.', sqlerrm;
      return;
    end;
  end;
  perform cron.schedule('mde-cc-vencimientos', '5 3 * * *', 'select public.cc_actualizar_vencimientos()');
exception when others then
  raise notice 'No se pudo programar la revisión diaria (%). Los vencimientos se revisan al abrir Cuentas corrientes.', sqlerrm;
end $$;

notify pgrst, 'reload schema';

select 'Paso 31 listo: cuentas corrientes de clientes' as resultado;
