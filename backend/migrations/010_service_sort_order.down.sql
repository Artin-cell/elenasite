drop index if exists services_sort_order_idx;
alter table services drop column if exists sort_order;
