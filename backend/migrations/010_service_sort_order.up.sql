-- Порядок услуг на сайте и в админке.
alter table services add column if not exists sort_order integer not null default 0;
with ranked as (
  select id, row_number() over (order by title, id) - 1 as pos from services
)
update services s set sort_order = ranked.pos from ranked where ranked.id = s.id and s.sort_order = 0;
create index if not exists services_sort_order_idx on services (sort_order, title);
