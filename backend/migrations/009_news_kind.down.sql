drop index if exists news_kind_published_idx;
alter table news drop constraint if exists news_kind_check;
alter table news drop column if exists summary;
alter table news drop column if exists kind;
