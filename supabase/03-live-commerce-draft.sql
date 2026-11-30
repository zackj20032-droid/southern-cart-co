-- Review and apply only to the intended production database after staging tests.
-- Private durable payment, supplier, and notification records. No customer API grants.
begin;
create schema if not exists sc_live;
revoke all on schema sc_live from public, anon, authenticated;
grant usage on schema sc_live to service_role;
create table if not exists sc_live.checkout_attempts (
 id uuid primary key default gen_random_uuid(),
 customer_id uuid not null references auth.users(id),
 request_key uuid not null,
 stripe_session_id text unique check (stripe_session_id ~ '^cs_live_[A-Za-z0-9]+$'),
 currency text not null default 'usd' check(currency='usd'),
 quote jsonb not null check(jsonb_typeof(quote)='object'),
 status text not null default 'pending' check(status in ('pending','open','paid','expired','review')),
 created_at timestamptz not null default now(),
 unique(customer_id,request_key)
);
create table if not exists sc_live.payment_events (
 event_id text primary key,
 event_type text not null,
 received_at timestamptz not null default now(),
 processed_at timestamptz,
 last_error text
);
create table if not exists sc_live.order_payment_links (
 order_id uuid primary key references public.orders(id),
 checkout_id uuid not null unique references sc_live.checkout_attempts(id),
 stripe_session_id text not null unique check(stripe_session_id ~ '^cs_live_[A-Za-z0-9]+$'),
 stripe_payment_intent text not null unique,
 shipping_address jsonb not null,
 customer_email text not null,
 created_at timestamptz not null default now()
);
create table if not exists sc_live.supplier_groups (
 id uuid primary key default gen_random_uuid(),
 order_id uuid not null references sc_live.order_payment_links(order_id),
 origin text not null check(origin in ('CN','US')),
 supplier_reference text not null unique,
 cj_order_id text unique,
 cost_cents bigint not null check(cost_cents>0),
 state text not null default 'held' check(state in ('held','reserved','creating','created','paying','paid','processing','shipped','delivered','review','cancelled')),
 mutation_token uuid,
 tracking text,
 updated_at timestamptz not null default now(),
 unique(order_id,origin)
);
create table if not exists sc_live.notification_outbox (
 id uuid primary key default gen_random_uuid(),
 order_id uuid not null references sc_live.order_payment_links(order_id),
 notification_type text not null check(notification_type in ('order','payment','processing','shipped','delivered','refund','cancellation')),
 provider_id text unique,
 sent_at timestamptz,
 unique(order_id,notification_type)
);
alter table sc_live.checkout_attempts enable row level security;
alter table sc_live.payment_events enable row level security;
alter table sc_live.order_payment_links enable row level security;
alter table sc_live.supplier_groups enable row level security;
alter table sc_live.notification_outbox enable row level security;
revoke all on all tables in schema sc_live from public, anon, authenticated;
grant select,insert,update on all tables in schema sc_live to service_role;
commit;
