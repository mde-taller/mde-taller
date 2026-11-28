-- =====================================================================
--  MDE Electromecánica · Sistema de Órdenes de Trabajo
--  Paso 30 · Precio fijo en el tempario y clientes que pagan a 60 días
--   - Un servicio del tempario puede tener PRECIO FIJO (sin IVA, por unidad).
--     En la OT ese servicio se cobra cantidad × precio fijo, en vez de
--     horas × valor hora. Las horas del tempario se siguen usando para el
--     control del taller (total de horas, reportes, mecánicos).
--     Lo ven Oficina y Administrador; lo pone solo el Administrador.
--   - Clientes que PAGAN A 60 DÍAS: una casilla en cada cliente. A esos
--     clientes se les suma el % de recargo "a 60 días" (configuración, 20 %)
--     en el valor hora y también en los servicios con precio fijo.
--     Reemplaza al recargo por cliente del paso 28: los clientes que tenían
--     recargo (TSB, IND, TN y VDN) quedan marcados como "pagan a 60 días".
--     Solo el Administrador marca la casilla y cambia el %.
--   - Al pasar la OT a FACTURADA también se fija el precio de cada servicio:
--     si después cambia el precio fijo en el tempario, esa OT no cambia.
--  Correr después del paso 29. Se puede correr más de una vez sin problema.
-- =====================================================================
begin;

-- ---------------------------------------------------------------------
-- 1. Clientes que pagan a 60 días y su % de recargo
-- ---------------------------------------------------------------------
-- El % arranca con el recargo que ya tenían esos clientes (20 %).
insert into public.configuracion (clave, valor, descripcion)
select 'recargo_60_dias',
       coalesce((select trim_scale(max(recargo_mano_obra))::text from public.clientes where recargo_mano_obra > 0), '20'),
       '% de recargo para los clientes que pagan a 60 días (sobre el valor hora y los precios fijos)'
on conflict (clave) do update set descripcion = excluded.descripcion;

do $$
begin
  if not exists (select 1 from information_schema.columns
                  where table_schema = 'public' and table_name = 'clientes' and column_name = 'paga_60_dias') then
    alter table public.clientes add column paga_60_dias boolean not null default false;
    -- Solo la primera vez: los que tenían recargo en la hora pasan a "pagan a 60 días".
    update public.clientes set paga_60_dias = true where coalesce(recargo_mano_obra, 0) > 0;
  end if;
end $$;
comment on column public.clientes.recargo_mano_obra is 'Ya no se usa (paso 30): el recargo sale de paga_60_dias y de la configuración recargo_60_dias.';

-- La casilla (y el recargo viejo) los cambia solo el Administrador.
create or replace function public.cliente_recargo_solo_admin()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if (tg_op = 'INSERT' and (new.recargo_mano_obra <> 0 or new.paga_60_dias)) or
     (tg_op = 'UPDATE' and (new.recargo_mano_obra is distinct from old.recargo_mano_obra
                            or new.paga_60_dias is distinct from old.paga_60_dias)) then
    if auth.uid() is not null and not public.es_admin() then
      raise exception 'Lo de "paga a 60 días" del cliente lo cambia solo el Administrador';
    end if;
  end if;
  return new;
end $$;
revoke execute on function public.cliente_recargo_solo_admin() from public, anon, authenticated;

-- % de recargo de un cliente: el de 60 días si paga a 60 días; si no, 0.
create or replace function public.recargo_cliente(p_cliente bigint)
returns numeric language sql stable security definer set search_path = public as $$
  select case when c.paga_60_dias then coalesce(public.config_numero('recargo_60_dias'), 0) else 0 end
  from (select 1) x left join public.clientes c on c.id = p_cliente;
$$;

-- Valor hora que se le cobra a un cliente (sin IVA). Null si no hay valor hora configurado.
create or replace function public.valor_hora_cliente(p_cliente bigint)
returns numeric language sql stable security definer set search_path = public as $$
  select round(public.config_numero('valor_hora_mano_obra') * (1 + public.recargo_cliente(p_cliente) / 100), 2);
$$;

-- ---------------------------------------------------------------------
-- 2. Precio fijo de los servicios del tempario (sin IVA, por unidad)
-- ---------------------------------------------------------------------
create table if not exists public.precios_tempario (
  tempario_id     bigint primary key references public.tempario (id) on delete cascade,
  precio          numeric(14,2) not null check (precio > 0),
  actualizado_por uuid references public.usuarios (id) default auth.uid(),
  actualizado_en  timestamptz not null default now()
);

-- Pone o saca (null) el precio fijo de un servicio. Solo el Administrador.
create or replace function public.fijar_precio_tempario(p_tempario_id bigint, p_precio numeric)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not public.es_admin() then raise exception 'El precio fijo de un servicio lo pone solo el Administrador'; end if;
  if not exists (select 1 from public.tempario where id = p_tempario_id) then raise exception 'Ese servicio no está en el tempario'; end if;
  if p_precio is null then
    delete from public.precios_tempario where tempario_id = p_tempario_id;
  else
    if not (p_precio > 0) then raise exception 'El precio fijo tiene que ser mayor a cero'; end if;
    insert into public.precios_tempario (tempario_id, precio) values (p_tempario_id, round(p_precio, 2))
    on conflict (tempario_id) do update set precio = excluded.precio, actualizado_por = auth.uid(), actualizado_en = now();
  end if;
end $$;

-- ---------------------------------------------------------------------
-- 3. Precio de cada servicio fijado al facturar la OT
--    precio = por unidad, con el recargo del cliente; null = se cobra por horas.
-- ---------------------------------------------------------------------
create table if not exists public.precios_tarea_ot (
  tarea_id   bigint primary key references public.tareas_ot (id) on delete cascade,
  ot_id      bigint not null references public.ordenes_trabajo (id) on delete cascade,
  precio     numeric(14,2) check (precio >= 0),
  fijado_en  timestamptz not null default now()
);
create index if not exists precios_tarea_ot_ot on public.precios_tarea_ot (ot_id);

-- Las OT que ya se facturaron antes de este paso quedan cobradas por horas.
insert into public.precios_tarea_ot (tarea_id, ot_id, precio)
select t.id, t.ot_id, null
  from public.tareas_ot t join public.ordenes_trabajo o on o.id = t.ot_id
 where o.valor_hora is not null
on conflict (tarea_id) do nothing;

-- Al pasar a FACTURADA se fijan el valor hora, los precios de los repuestos y los de los servicios.
create or replace function public.ot_fijar_precios()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  new.valor_hora := old.valor_hora;
  if new.estado::text = 'FACTURADA' and old.estado::text <> 'FACTURADA' then
    new.valor_hora := coalesce(old.valor_hora, public.valor_hora_cliente(new.cliente_id));
    insert into public.precios_repuesto_ot (repuesto_ot_id, ot_id, precio, origen)
    select r.id, r.ot_id, p.precio, 'AL FACTURAR'
      from public.repuestos_ot r cross join lateral public.precio_propuesto_repuesto(r.codigo) p
     where r.ot_id = new.id and p.precio is not null
    on conflict (repuesto_ot_id) do nothing;
    insert into public.precios_tarea_ot (tarea_id, ot_id, precio)
    select t.id, t.ot_id,
           case when pt.precio is not null then round(pt.precio * (1 + public.recargo_cliente(new.cliente_id) / 100), 2) end
      from public.tareas_ot t left join public.precios_tempario pt on pt.tempario_id = t.tempario_id
     where t.ot_id = new.id
    on conflict (tarea_id) do nothing;
  end if;
  return new;
end $$;
revoke execute on function public.ot_fijar_precios() from public, anon, authenticated;

-- ---------------------------------------------------------------------
-- 4. Importes de la OT: ahora también los servicios con precio fijo
-- ---------------------------------------------------------------------
create or replace function public.importes_ot(p_ot_id bigint)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare o public.ordenes_trabajo; c public.clientes; v_ve_costo boolean := public.es_oficina_o_admin(); v_rec numeric;
begin
  if not public.ve_todas_las_ot() then raise exception 'No tenés permiso para ver los importes de la OT'; end if;
  select * into o from public.ordenes_trabajo where id = p_ot_id;
  if o.id is null then raise exception 'La OT no existe'; end if;
  select * into c from public.clientes where id = o.cliente_id;
  v_rec := public.recargo_cliente(o.cliente_id);
  return jsonb_build_object(
    'valor_hora', coalesce(o.valor_hora, public.valor_hora_cliente(o.cliente_id)),
    'valor_hora_fijado', o.valor_hora is not null,
    'valor_hora_base', public.config_numero('valor_hora_mano_obra'),
    'recargo_cliente', v_rec,
    'paga_60_dias', coalesce(c.paga_60_dias, false),
    'recargo_repuestos', public.config_numero('recargo_repuestos'),
    'mostrar_precios_repuestos', o.mostrar_precios_repuestos,
    'mostrar_mano_obra', o.mostrar_mano_obra,
    -- Servicios con precio fijo (por unidad, ya con el recargo del cliente).
    'tareas', coalesce((
      select jsonb_agg(jsonb_build_object('id', t.id, 'precio', x.precio, 'fijado', x.fijado) order by t.id)
        from public.tareas_ot t
        left join public.precios_tarea_ot f on f.tarea_id = t.id
        left join public.precios_tempario pt on pt.tempario_id = t.tempario_id
        cross join lateral (select case when f.tarea_id is not null then f.precio
                                        when pt.precio is not null then round(pt.precio * (1 + v_rec / 100), 2) end as precio,
                                   f.tarea_id is not null as fijado) x
       where t.ot_id = o.id and x.precio is not null), '[]'::jsonb),
    'repuestos', coalesce((
      select jsonb_agg(jsonb_build_object(
               'id', r.id,
               'precio', coalesce(po.precio, p.precio),
               'origen', coalesce(po.origen, p.origen),
               'propuesto', p.precio,
               'origen_propuesto', p.origen,
               'costo', case when v_ve_costo then p.costo end) order by r.id)
        from public.repuestos_ot r
        cross join lateral public.precio_propuesto_repuesto(r.codigo) p
        left join public.precios_repuesto_ot po on po.repuesto_ot_id = r.id
       where r.ot_id = o.id), '[]'::jsonb));
end $$;

-- ---------------------------------------------------------------------
-- 5. Permisos: los precios los ven Oficina y Administrador; se cambian con las funciones.
-- ---------------------------------------------------------------------
alter table public.precios_tempario enable row level security;
drop policy if exists ver on public.precios_tempario;
create policy ver on public.precios_tempario for select to authenticated using (public.es_oficina_o_admin());
revoke all on public.precios_tempario from anon;
revoke insert, update, delete, truncate on public.precios_tempario from authenticated;
grant select on public.precios_tempario to authenticated;

alter table public.precios_tarea_ot enable row level security;
drop policy if exists ver on public.precios_tarea_ot;
create policy ver on public.precios_tarea_ot for select to authenticated using (public.es_oficina_o_admin());
revoke all on public.precios_tarea_ot from anon;
revoke insert, update, delete, truncate on public.precios_tarea_ot from authenticated;
grant select on public.precios_tarea_ot to authenticated;

revoke execute on function public.recargo_cliente(bigint), public.valor_hora_cliente(bigint),
  public.importes_ot(bigint), public.fijar_precio_tempario(bigint, numeric) from public, anon;
revoke execute on function public.recargo_cliente(bigint), public.valor_hora_cliente(bigint) from authenticated;
grant execute on function public.importes_ot(bigint), public.fijar_precio_tempario(bigint, numeric) to authenticated;

commit;

notify pgrst, 'reload schema';

select 'Paso 30 listo: precio fijo en el tempario y clientes que pagan a 60 días' as resultado;
