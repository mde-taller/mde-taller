-- =====================================================================
--  MDE Electromecánica · Sistema de Órdenes de Trabajo
--  Paso 33 · Estado PRESUPUESTADA
--   - Nuevo estado de OT: PRESUPUESTADA (va entre FINALIZADA y FACTURADA).
--   - No bloquea la OT: se pueden seguir cambiando tareas y repuestos (el bloqueo empieza en FACTURADA).
--   - Si la OT venía de FINALIZADA, conserva su fecha de finalización; si no la tenía, no se le pone.
--   - Si vuelve a un estado activo (abierta, en reparación, etc.), la fecha de finalización se borra.
--   - No cambia ni borra ninguna OT cargada. Se puede correr más de una vez sin problema.
-- =====================================================================
alter type public.estado_ot add value if not exists 'PRESUPUESTADA' before 'FACTURADA';

begin;

-- Igual que en el paso 25; cambia que al volver de PRESUPUESTADA a un estado activo también se borra la fecha.
create or replace function public.ot_fecha_finalizacion()
returns trigger language plpgsql security definer set search_path = public as $$
declare v_ahora timestamp := now() at time zone 'America/Argentina/Buenos_Aires';
begin
  if new.estado::text = 'FINALIZADA' then
    new.fecha_salida := v_ahora::date;
    new.hora_salida := date_trunc('minute', v_ahora)::time;
  elsif new.estado::text in ('FACTURADA', 'CERRADA') then
    if new.fecha_salida is null then
      new.fecha_salida := v_ahora::date;
      new.hora_salida := date_trunc('minute', v_ahora)::time;
    end if;
  elsif new.estado::text in ('ABIERTA', 'EN DIAGNÓSTICO', 'EN REPARACIÓN', 'ESPERANDO REPUESTOS')
        and old.estado::text in ('FINALIZADA', 'PRESUPUESTADA', 'FACTURADA', 'CERRADA') then
    new.fecha_salida := null;
    new.hora_salida := null;
  end if;
  if new.estado::text = 'FACTURADA' then
    update public.registros_tiempo r set fin = now()
      from public.tareas_ot t
     where t.id = r.tarea_id and t.ot_id = new.id and r.fin is null;
  end if;
  return new;
end $$;

-- Parte diario (igual que en el paso 25): las presupuestadas también muestran su tiempo en el taller hasta la finalización.
CREATE OR REPLACE FUNCTION public.parte_diario(p_estado text default null)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_tz  constant text := 'America/Argentina/Buenos_Aires';
  v_hoy date := (now() at time zone 'America/Argentina/Buenos_Aires')::date;
begin
  if not public.es_oficina_o_admin() then raise exception 'Solo Oficina o Administrador pueden ver el parte diario'; end if;
  return jsonb_build_object(
    'ahora', now(),
    'hoy', v_hoy,
    'dias_amarillo', coalesce((select valor from public.configuracion where clave = 'parte_dias_amarillo'), '3'),
    'dias_rojo', coalesce((select valor from public.configuracion where clave = 'parte_dias_rojo'), '7'),
    'ingresaron_hoy', (select count(*) from public.ordenes_trabajo where fecha_ingreso = v_hoy and estado <> 'PRUEBA'),
    'salieron_hoy', (select count(*) from public.ordenes_trabajo where fecha_salida = v_hoy and estado <> 'PRUEBA'),
    'finalizadas_hoy', (select count(distinct h.ot_id) from public.historial_ot h
                         where h.tipo = 'ESTADO' and h.detalle like '%→ FINALIZADA'
                           and (h.creado_en at time zone v_tz)::date = v_hoy),
    'mecanicos_trabajando', (select count(distinct r.mecanico_id) from public.registros_tiempo r
                              join public.tareas_ot t on t.id = r.tarea_id
                              join public.ordenes_trabajo o on o.id = t.ot_id
                             where r.fin is null and o.estado <> 'PRUEBA'),
    'ots', coalesce((select jsonb_agg(to_jsonb(x) order by x.ingreso, x.numero) from (
      select o.id, o.numero, o.estado::text as estado, o.tipo::text as tipo, o.km, o.observaciones,
             o.fecha_ingreso, o.hora_ingreso,
             ((o.fecha_ingreso + coalesce(o.hora_ingreso, time '00:00')) at time zone v_tz) as ingreso,
             case when o.fecha_salida is not null and o.estado::text in ('FINALIZADA', 'PRESUPUESTADA', 'FACTURADA', 'CERRADA')
                  then ((o.fecha_salida + coalesce(o.hora_salida, time '00:00')) at time zone v_tz) end as salida,
             o.fecha_salida, o.hora_salida,
             c.nombre as cliente, u.interno, u.dominio,
             nullif(concat_ws(' ', ma.nombre, mo.nombre), '') as unidad,
             (select count(*) from public.tareas_ot t where t.ot_id = o.id) as tareas,
             (select count(*) from public.tareas_ot t where t.ot_id = o.id and t.estado = 'HECHA') as tareas_hechas,
             (select string_agg(distinct public.nombre_visible(us), ', ')
                from public.asignaciones a join public.tareas_ot t on t.id = a.tarea_id
                join public.usuarios us on us.id = a.mecanico_id
               where t.ot_id = o.id and (t.estado <> 'HECHA' or p_estado is not null)) as mecanicos,
             (select string_agg(distinct public.nombre_visible(us), ', ')
                from public.registros_tiempo r join public.tareas_ot t on t.id = r.tarea_id
                join public.usuarios us on us.id = r.mecanico_id
               where t.ot_id = o.id and r.fin is null) as trabajando,
             (select jsonb_build_object('motivo', public.texto_motivo(p.motivo), 'detalle', p.detalle, 'desde', p.inicio)
                from public.pausas_ot p where p.ot_id = o.id and p.fin is null limit 1) as pausa,
             (select max(r.inicio) from public.registros_tiempo r join public.tareas_ot t on t.id = r.tarea_id
               where t.ot_id = o.id) as ultimo_trabajo,
             (select count(*) from public.pedidos_repuesto pr where pr.ot_id = o.id and pr.estado = 'PENDIENTE') as pedidos_pendientes,
             (select count(*) from public.repuestos_ot ro where ro.ot_id = o.id and ro.estado = 'PENDIENTE') as repuestos_sin_entregar
        from public.ordenes_trabajo o
        left join public.clientes c on c.id = o.cliente_id
        left join public.unidades u on u.id = o.unidad_id
        left join public.marcas ma on ma.id = u.marca_id
        left join public.modelos mo on mo.id = u.modelo_id
       where (p_estado is null and o.estado in ('ABIERTA', 'EN DIAGNÓSTICO', 'EN REPARACIÓN', 'ESPERANDO REPUESTOS'))
          or (p_estado is not null and o.estado::text = p_estado)
    ) x), '[]'::jsonb));
end $function$;

revoke execute on function public.parte_diario(text) from public, anon;
grant execute on function public.parte_diario(text) to authenticated;

commit;

notify pgrst, 'reload schema';

select 'Paso 33 listo: estado PRESUPUESTADA' as resultado;
