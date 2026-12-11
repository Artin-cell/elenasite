-- Новости и статьи в одной таблице: kind = 'news' | 'article'; summary — краткое описание для карточки.
alter table news add column if not exists kind text not null default 'news';
alter table news add column if not exists summary text not null default '';
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'news_kind_check') then
    alter table news add constraint news_kind_check check (kind in ('news', 'article'));
  end if;
end $$;
create index if not exists news_kind_published_idx on news (kind, published_at desc);
