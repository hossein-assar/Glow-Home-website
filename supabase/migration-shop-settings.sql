-- Migration: shop settings («تنظیمات» in the admin) — the packaging fee.
--
-- shop_settings — exactly ONE row (id is always true) holding the two
-- packaging amounts, in Toman, that the shop sets in the admin:
--   packaging_fee_tehran  «هزینه بسته‌بندی — تهران»
--   packaging_fee_other   «هزینه بسته‌بندی — سایر شهرها»
-- Whole numbers from 0 to 1,000,000. 0 means no packaging fee at all (no
-- «هزینه بسته‌بندی» line on the order). The row is created here with both
-- amounts 0.
--
-- The payment server reads this row with the service-role key on every
-- checkout and decides the fee from the city; the storefront reads it only
-- to show the fee. A change applies to new orders only: every order keeps
-- its own fee line (order_items) exactly as it was stored. Nothing in
-- products, orders or order_items is changed by this script.
--
-- RLS:
--   * anyone (the storefront, anon key) may read the row — the amounts are
--     shown to every customer anyway;
--   * admins may update it — the same check as the products and
--     discount_campaigns policies (profiles.is_admin);
--   * nobody may insert or delete from the browser (no policy, and the
--     privileges are revoked too), so the single row always exists.
-- updated_at is set by the database on every update («آخرین تغییر»).
--
-- Idempotent: safe to run more than once (create … if not exists, checks
-- added only when missing, policies dropped and created again, the row
-- inserted only when missing — a re-run never resets saved amounts).
--
-- Run in Supabase -> SQL Editor as one script. Rollback: at the bottom.

begin;

create table if not exists public.shop_settings (
  id boolean primary key default true,
  packaging_fee_tehran bigint not null default 0,
  packaging_fee_other bigint not null default 0,
  updated_at timestamptz not null default now()
);

-- Checks, added only when missing (so a re-run doesn't fail).
do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'shop_settings_single_row_check') then
    alter table public.shop_settings
      add constraint shop_settings_single_row_check check (id);
  end if;
  if not exists (select 1 from pg_constraint where conname = 'shop_settings_packaging_fee_tehran_check') then
    alter table public.shop_settings
      add constraint shop_settings_packaging_fee_tehran_check check (packaging_fee_tehran between 0 and 1000000);
  end if;
  if not exists (select 1 from pg_constraint where conname = 'shop_settings_packaging_fee_other_check') then
    alter table public.shop_settings
      add constraint shop_settings_packaging_fee_other_check check (packaging_fee_other between 0 and 1000000);
  end if;
end $$;

-- The single row: no packaging fee anywhere until the shop sets one.
insert into public.shop_settings (id, packaging_fee_tehran, packaging_fee_other)
values (true, 0, 0)
on conflict (id) do nothing;

-- «آخرین تغییر» always comes from the database clock.
create or replace function public.shop_settings_touch()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  new.updated_at := now();
  return new;
end $$;

drop trigger if exists shop_settings_touch on public.shop_settings;
create trigger shop_settings_touch before update on public.shop_settings
  for each row execute function public.shop_settings_touch();

alter table public.shop_settings enable row level security;

drop policy if exists "shop_settings: public read" on public.shop_settings;
create policy "shop_settings: public read" on public.shop_settings for select
  using (true);

drop policy if exists "shop_settings: admin update" on public.shop_settings;
create policy "shop_settings: admin update" on public.shop_settings for update
  using (exists (select 1 from public.profiles where id = auth.uid() and is_admin))
  with check (exists (select 1 from public.profiles where id = auth.uid() and is_admin));

-- No insert / delete policy: the browser can never add or remove the row.
-- Revoked as well, so even a policy added by mistake later can't allow it.
revoke insert, delete, truncate on public.shop_settings from anon, authenticated;

commit;

-- Check (optional, after running):
--   select * from public.shop_settings;   -- one row: true | 0 | 0 | <now>
--   select policyname, cmd from pg_policies where tablename = 'shop_settings' order by policyname;

-- ---------------------------------------------------------------------------
-- Rollback (puts the site back to "no table"). Both the payment server and
-- the storefront treat a missing table as "no packaging fee" (both 0), so
-- they keep working after this; the admin «تنظیمات» tab then shows that the
-- SQL has not been run. Orders already stored keep their fee lines.
--
--   begin;
--   drop table if exists public.shop_settings;
--   drop function if exists public.shop_settings_touch();
--   commit;
-- ---------------------------------------------------------------------------
