-- Только для выделенного проекта одной организации. Выполнять владельцем БД.
-- До установки проверьте триггеры и внешние интеграции. Сама установка данные CRM не меняет.
begin;
create schema if not exists wb_vault;
revoke all on schema wb_vault from public, anon, authenticated;
create table if not exists wb_vault.control (
 singleton boolean primary key default true check(singleton),
 operator_id uuid, pending text, allow_clear boolean not null default false
);
revoke all on wb_vault.control from public, anon, authenticated;
insert into wb_vault.control(singleton) values(true) on conflict do nothing;
-- Назначение оператора отдельной командой по инструкции.
create or replace function public.wb_archive_v1(op text, payload text default null)
returns text language plpgsql security definer set search_path=pg_catalog
set lock_timeout='4s' set timezone='UTC' set datestyle='ISO, YMD' as $$
declare
 uid uuid:=auth.uid(); ctl wb_vault.control%rowtype;
 names text[]:=array['clients','tasks','offers','client_history'];
 rels oid[]:='{}'; t text; batch jsonb; snap jsonb; original jsonb;
 fingerprint text; cycle integer; signature jsonb:='{}'; cols jsonb;
begin
 select * into strict ctl from wb_vault.control where singleton for update;
 if uid is null or ctl.operator_id is distinct from uid or not exists
 (select 1 from public.profiles where id=uid and role in ('admin','administrator'))
 then raise exception 'WB_ACCESS'; end if;
 if op='clear' and not ctl.allow_clear then raise exception 'WB_DISABLED'; end if;
 if op is null or op not in ('export','check','clear','restore') then raise exception 'WB_ACTION'; end if;
 if to_regclass('public.trips') is not null then names:=array_append(names,'trips'); end if;
 foreach t in array names loop
   execute format('lock table public.%I in share row exclusive mode',t);
   rels:=array_append(rels,to_regclass('public.'||t)::oid);
   select jsonb_agg(jsonb_build_array(attname,atttypid,atttypmod,attgenerated,attidentity) order by attnum)
   into cols from pg_attribute where attrelid=to_regclass('public.'||t) and attnum>0 and not attisdropped;
   signature:=signature||jsonb_build_object(t,cols);
 end loop;
 if op<>'export' then
   original:=payload::jsonb;
   fingerprint:=encode(sha256(convert_to(original::text,'UTF8')),'hex');
 end if;
 for cycle in 1..3 loop
   snap:=jsonb_build_object('schema',signature);
   foreach t in array names loop
     execute format('select coalesce(jsonb_agg(to_jsonb(r) order by r.id),''[]''::jsonb) from public.%I r',t) into batch;
     snap:=snap||jsonb_build_object(t,batch);
   end loop;
   if cycle=1 then
     if op='restore' then
       if ctl.pending is null or fingerprint is distinct from ctl.pending or signature is distinct from original->'schema'
       then raise exception 'WB_WRONG_COPY'; end if;
     else
       if ctl.pending is not null then raise exception 'WB_PENDING'; end if;
       if op='export' then return snap::text; end if;
       if snap is distinct from original or jsonb_array_length(snap->'clients')=0 then raise exception 'WB_CHANGED'; end if;
       if op='check' then return 'OK'; end if;
     end if;
     if exists(select from pg_inherits where inhparent=any(rels) or inhrelid=any(rels)) or exists(select from pg_constraint where contype='f' and confrelid=any(rels) and not (conrelid=any(rels)))
       or exists(select from pg_attribute where attrelid=any(rels) and attgenerated<>'' and not attisdropped)
       or exists(select from pg_class where oid=any(rels) and (relkind<>'r' or relispartition))
       or exists(select from pg_trigger where tgrelid=any(rels) and tgfoid <> 'wb_vault.freeze()'::regprocedure and not tgisinternal and tgenabled<>'D' and (tgtype::int & 12)<>0)
     then raise exception 'WB_DEPENDENCY'; end if;
     if op='clear' then
       for t in select x from unnest(names) with ordinality as a(x,n) order by n desc loop
         execute format('delete from public.%I',t);
       end loop;
     end if;
   elsif cycle=2 then
     foreach t in array names loop
       if jsonb_array_length(snap->t)<>0 then raise exception 'WB_NOT_EMPTY'; end if;
     end loop;
     if op='restore' then update wb_vault.control set pending=null where singleton; end if;
     -- Пробное восстановление в под-транзакции. При очистке откатываем только пробную вставку.
     begin
       foreach t in array names loop
         execute format('insert into public.%I overriding system value select * from jsonb_populate_recordset(null::public.%I,$1)',t,t) using original->t;
       end loop;
       set constraints all immediate;
       if op='clear' then
         foreach t in array names loop
           execute format('select coalesce(jsonb_agg(to_jsonb(r) order by r.id),''[]''::jsonb) from public.%I r',t) into batch;
           if batch is distinct from original->t then raise exception 'WB_MISMATCH'; end if;
         end loop;
         raise sqlstate 'WBR01';
       end if;
     exception when sqlstate 'WBR01' then null;
     end;
   else
     if op='clear' then
       foreach t in array names loop
         if jsonb_array_length(snap->t)<>0 then raise exception 'WB_NOT_EMPTY'; end if;
       end loop;
       update wb_vault.control set pending=fingerprint,allow_clear=false where singleton;
     else
       if snap is distinct from original then raise exception 'WB_MISMATCH'; end if;
       update wb_vault.control set pending=null where singleton;
     end if;
   end if;
 end loop;
 return 'OK';
end $$;
revoke all on function public.wb_archive_v1(text,text) from public,anon,authenticated;
grant execute on function public.wb_archive_v1(text,text) to authenticated;
create or replace function wb_vault.freeze() returns trigger language plpgsql security definer set search_path=pg_catalog as $$
begin
 if exists(select from wb_vault.control where pending is not null) then raise exception 'WB_PENDING'; end if;
 return null;
end $$;
revoke all on function wb_vault.freeze() from public,anon,authenticated;
do $$
declare t text;
begin
 foreach t in array array['clients','tasks','offers','client_history','trips'] loop
 if to_regclass('public.'||t) is not null then
 execute format('drop trigger if exists wb_vault_freeze on public.%I',t);
 execute format('create trigger wb_vault_freeze before insert or update or delete or truncate on public.%I for each statement execute function wb_vault.freeze()',t);
 end if;
 end loop;
end $$;
commit;
