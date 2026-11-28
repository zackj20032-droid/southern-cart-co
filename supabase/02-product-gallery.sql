alter table public.products add column if not exists image_urls text[] not null default '{}';
create or replace view public.public_products as
select id,name,name_es,description,description_es,image_url,category,price,compare_at,featured,active,created_at,image_urls from public.products where active=true;
