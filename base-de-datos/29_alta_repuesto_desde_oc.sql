-- =====================================================================
--  MDE Electromecánica · Sistema de Órdenes de Trabajo
--  Paso 29 · Compras: alta de repuestos desde la orden de compra
--   - Si en un renglón de la OC se escribe un código que no está en la lista
--     de repuestos, al guardar la OC se da de alta con la descripción del
--     renglón (si había sido eliminado, se recupera). Arranca sin stock y
--     entra al stock cuando se recibe la mercadería.
--   - Queda en el historial de la OC y le llega un aviso a Depósito.
--   - Si el renglón viene de un pedido "que no está en la lista", el pedido
--     queda con ese código.
--  Correr después del paso 27 (y del 28). Se puede correr más de una vez sin problema.
-- =====================================================================
begin;

create or replace function public.guardar_oc(p_id bigint, p_datos jsonb, p_lineas jsonb)
returns bigint language plpgsql security definer set search_path = public as $$
declare
  v_oc public.ordenes_compra; v_prov bigint; v_destino text; v_ot bigint; v_ot_estado text;
  l jsonb; v_n integer := 0; v_cod text; v_desc text; v_cant numeric; v_precio numeric; v_iva numeric;
  v_ped bigint; p public.pedidos_repuesto; v_otra integer; v_perc integer;
  v_limpio text; v_elim boolean; v_desc_rep text; v_altas text := ''; v_n_altas integer := 0;
begin
  perform public.oc_controlar_armado();
  if p_lineas is null or jsonb_typeof(p_lineas) <> 'array' or jsonb_array_length(p_lineas) = 0 then
    raise exception 'Agregá al menos un renglón a la orden de compra';
  end if;
  v_prov := nullif(p_datos ->> 'proveedor_id', '')::bigint;
  if v_prov is null then raise exception 'Elegí el proveedor'; end if;
  if not exists (select 1 from public.proveedores where id = v_prov) then raise exception 'El proveedor no existe'; end if;
  v_destino := upper(coalesce(nullif(trim(p_datos ->> 'destino'), ''), 'OT'));
  if v_destino not in ('OT', 'STOCK', 'INSUMOS') then raise exception 'Destino inválido: %', v_destino; end if;
  if v_destino = 'OT' then
    v_ot := nullif(p_datos ->> 'ot_id', '')::bigint;
    if v_ot is null then raise exception 'Elegí la OT a la que va la compra'; end if;
    select estado::text into v_ot_estado from public.ordenes_trabajo where id = v_ot;
    if v_ot_estado is null then raise exception 'La OT no existe'; end if;
  end if;

  if p_id is null then
    if v_ot_estado in ('CERRADA', 'FACTURADA', 'PRUEBA') then
      raise exception 'La OT está %: no se le pueden hacer compras', lower(v_ot_estado);
    end if;
    if not exists (select 1 from public.proveedores where id = v_prov and activo) then
      raise exception 'Ese proveedor está desactivado';
    end if;
    insert into public.ordenes_compra (destino, ot_id, proveedor_id, entrega_estimada, condicion_pago, observaciones)
    values (v_destino, v_ot, v_prov, nullif(p_datos ->> 'entrega_estimada', '')::date,
            nullif(trim(p_datos ->> 'condicion_pago'), ''), nullif(trim(p_datos ->> 'observaciones'), ''))
    returning * into v_oc;
  else
    select * into v_oc from public.ordenes_compra where id = p_id for update;
    if v_oc.id is null then raise exception 'La orden de compra no existe'; end if;
    if v_oc.estado <> 'BORRADOR' then
      raise exception 'Solo se puede modificar una orden de compra en borrador (esta está %)', lower(v_oc.estado);
    end if;
    if v_ot is distinct from v_oc.ot_id and v_ot_estado in ('CERRADA', 'FACTURADA', 'PRUEBA') then
      raise exception 'La OT está %: no se le pueden hacer compras', lower(v_ot_estado);
    end if;
    if v_prov <> v_oc.proveedor_id and not exists (select 1 from public.proveedores where id = v_prov and activo) then
      raise exception 'Ese proveedor está desactivado';
    end if;
    update public.ordenes_compra
       set destino = v_destino, ot_id = v_ot, proveedor_id = v_prov,
           entrega_estimada = nullif(p_datos ->> 'entrega_estimada', '')::date,
           condicion_pago = nullif(trim(p_datos ->> 'condicion_pago'), ''),
           observaciones = nullif(trim(p_datos ->> 'observaciones'), '')
     where id = p_id
    returning * into v_oc;
    delete from public.ordenes_compra_lineas where oc_id = p_id;   -- en borrador no hay nada recibido
  end if;

  for l in select * from jsonb_array_elements(p_lineas) loop
    v_n := v_n + 1;
    v_cod := null;
    v_desc := nullif(upper(regexp_replace(trim(coalesce(l ->> 'descripcion', '')), '\s+', ' ', 'g')), '');
    if nullif(trim(coalesce(l ->> 'codigo', '')), '') is not null then
      v_limpio := upper(regexp_replace(l ->> 'codigo', '\s+', '', 'g'));
      select r.codigo, r.descripcion, r.eliminado into v_cod, v_desc_rep, v_elim
        from public.repuestos r where r.codigo_limpio = v_limpio;
      v_desc := coalesce(v_desc, v_desc_rep);
      if v_cod is null or v_elim then
        -- No está en la lista de repuestos: se da de alta con la descripción del renglón
        -- (si había sido eliminado, se recupera). Entra al stock cuando se recibe.
        if v_desc is null then
          raise exception 'Renglón %: el código % no está en la lista de repuestos. Escribí la descripción para darlo de alta', v_n, trim(l ->> 'codigo');
        end if;
        if v_cod is null then
          v_cod := upper(regexp_replace(trim(l ->> 'codigo'), '\s+', ' ', 'g'));
          insert into public.repuestos (codigo, descripcion) values (v_cod, v_desc);
        else
          update public.repuestos set eliminado = false, descripcion = v_desc where codigo = v_cod;
        end if;
        v_n_altas := v_n_altas + 1;
        v_altas := v_altas || '; ' || v_cod || ' · ' || v_desc || case when v_elim then ' (recuperado)' else '' end;
      end if;
    end if;
    if v_desc is null then raise exception 'Renglón %: escribí qué se compra', v_n; end if;
    v_cant := nullif(l ->> 'cantidad', '')::numeric;
    if v_cant is null or v_cant <= 0 then
      raise exception 'Renglón % (%): la cantidad tiene que ser mayor a cero', v_n, v_desc;
    end if;
    v_precio := nullif(l ->> 'precio_unitario', '')::numeric;
    if v_precio < 0 then raise exception 'Renglón % (%): el precio no puede ser negativo', v_n, v_desc; end if;
    v_iva := coalesce(nullif(l ->> 'alicuota_iva', '')::numeric, 21);
    if v_iva not in (0, 10.5, 21, 27) then
      raise exception 'Renglón % (%): el IVA tiene que ser 0, 10,5, 21 o 27 %%', v_n, v_desc;
    end if;
    v_ped := nullif(l ->> 'pedido_id', '')::bigint;
    p := null;
    if v_ped is not null then
      select * into p from public.pedidos_repuesto where id = v_ped;
      if p.id is null or v_destino <> 'OT' or p.ot_id <> v_ot then
        raise exception 'Renglón % (%): ese pedido de repuesto no es de esta OT', v_n, v_desc;
      end if;
      if p.estado <> 'PENDIENTE' then
        raise exception 'Renglón % (%): ese pedido de repuesto ya no está pendiente', v_n, v_desc;
      end if;
      -- Un pedido va en una sola OC (salvo que esa OC se haya anulado o cerrado con faltante).
      v_otra := null;
      select o.numero into v_otra
        from public.ordenes_compra_lineas x join public.ordenes_compra o on o.id = x.oc_id
       where x.pedido_id = v_ped and o.id <> v_oc.id and o.estado <> 'ANULADA' and o.cerrada_en is null limit 1;
      if v_otra is not null then
        raise exception 'Renglón % (%): ese pedido ya está en la %', v_n, v_desc, public.numero_oc_texto(v_otra);
      end if;
    end if;
    insert into public.ordenes_compra_lineas (oc_id, renglon, codigo, descripcion, cantidad, precio_unitario, alicuota_iva, pedido_id)
    values (v_oc.id, v_n, v_cod, v_desc, v_cant, v_precio, v_iva, v_ped);
    -- Un pedido "que no está en la lista" queda con el código que se le puso en la OC.
    if v_ped is not null and v_cod is not null and p.codigo is null then
      update public.pedidos_repuesto set codigo = v_cod where id = v_ped and codigo is null;
    end if;
  end loop;


  if p_datos ? 'percepciones' then
    perform public.oc_reemplazar_percepciones(v_oc.id, p_datos -> 'percepciones');
  end if;
  select count(*) into v_perc from public.ordenes_compra_percepciones where oc_id = v_oc.id;

  perform public.oc_anotar(v_oc.id, case when p_id is null then 'CREADA' else 'MODIFICADA' end,
    format('%s renglón(es)%s · total %s', v_n,
           case when v_perc > 0 then format(' · %s percepción(es)', v_perc) else '' end,
           public.pesos(public.oc_total(v_oc.id))));
  if v_n_altas > 0 then
    perform public.oc_anotar(v_oc.id, 'ALTA DE REPUESTO', substr(v_altas, 3));
    insert into public.avisos (para_rol, tipo, mensaje, ot_id, oc_id, creado_por)
    values ('DEPOSITO', 'REPUESTO NUEVO',
            format('%s dio de alta %s desde la %s: %s. Entra al stock cuando se reciba.',
                   coalesce(public.nombre_visible_de(auth.uid()), 'Alguien'),
                   case when v_n_altas = 1 then 'un repuesto nuevo' else v_n_altas || ' repuestos nuevos' end,
                   public.oc_resumen(v_oc.id), substr(v_altas, 3)),
            v_oc.ot_id, v_oc.id, auth.uid());
  end if;
  return v_oc.id;
end $$;

revoke execute on function public.guardar_oc(bigint, jsonb, jsonb) from public, anon;
grant execute on function public.guardar_oc(bigint, jsonb, jsonb) to authenticated;

commit;

notify pgrst, 'reload schema';

select 'Paso 29 listo: alta de repuestos desde la orden de compra' as resultado;
