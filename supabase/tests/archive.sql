-- ONLY on an empty ephemeral PostgreSQL server
\set ON_ERROR_STOP on
create role anon;
create role authenticated;
create schema auth;
create function auth.uid() returns uuid language sql as $$select current_setting('demo.uid')::uuid$$;
set demo.uid='00000000-0000-0000-0000-000000000001';
create table public.profiles(id uuid primary key, role text);
insert into public.profiles values(auth.uid(),'administrator');
create table public.clients(id bigint generated always as identity primary key, name text, owner_id uuid, deleted_at timestamptz, contacts jsonb);
create table public.tasks(id bigserial primary key,client_id bigint references public.clients);
create table public.offers(like public.tasks including all);
create table public.client_history(id bigserial primary key,client_id bigint references public.clients);
create table public.trips(id bigserial primary key, points jsonb);
insert into public.clients(name,owner_id,contacts) values('Тест',auth.uid(),'[{"a":1}]');
insert into public.clients(name,deleted_at) values('Тест',now());
insert into public.tasks(client_id) values(1),(null);
insert into public.offers(client_id) values(1);
insert into public.client_history(client_id) values(2);
insert into public.trips(points) values('[1,2]');
\ir ../08_archive.sql
do $$begin
 perform public.wb_archive_v1('export'); raise exception 'unexpected access';
exception when raise_exception then if sqlerrm<>'WB_ACCESS' then raise; end if; end$$;
update wb_vault.control set operator_id=auth.uid(),allow_clear=true;
set role authenticated;
do $$
declare s text;begin
 s:=public.wb_archive_v1('export');
 perform public.wb_archive_v1('check',s);
 begin perform public.wb_archive_v1('clear','{}');raise exception 'stale accepted';
 exception when raise_exception then if sqlerrm<>'WB_CHANGED' then raise;end if;end;
 perform public.wb_archive_v1('clear',s);
 begin perform public.wb_archive_v1('restore','{}');raise exception 'wrong accepted';
 exception when raise_exception then if sqlerrm<>'WB_WRONG_COPY' then raise;end if;end;
 perform public.wb_archive_v1('restore',s);
 if s is distinct from public.wb_archive_v1('export') then raise exception 'roundtrip failed';end if;
end$$;
reset role;
update wb_vault.control set allow_clear=true;
select public.wb_archive_v1('export') as saved \gset
select public.wb_archive_v1('clear',:'saved');
do $$begin
 if exists(select from public.clients) then raise exception 'not empty';end if;
 begin insert into public.tasks(client_id) values(null);raise exception 'write accepted';
 exception when raise_exception then if sqlerrm<>'WB_PENDING' then raise;end if;end;
end$$;
select public.wb_archive_v1('restore',:'saved');
