-- One customer portal link per company and customer.
--
-- The company is org_id, the same column every other table uses.
-- The raw token is never stored. token_hash is the SHA-256 of the signed
-- token the customer holds. nonce is 32 random bytes mixed into that
-- signature so a new link can be built again for Copy; it is not the link.
--
-- Customers never read this table. The public page is a server route that
-- uses the secret key and then reads quotes, invoices and warranties with
-- explicit org_id and customer_id filters. Owners and admins may read the
-- row for their own company (hash, expiry, revoked time). Techs and anon
-- have no policy. Writes are server-only. No existing policy is changed.

create table public.customer_portal_links (
  org_id      uuid not null references public.organizations(id) on delete cascade,
  customer_id text not null,
  token_hash  text not null,
  nonce       text not null,
  expires_at  timestamptz not null,
  revoked_at  timestamptz,
  created_by  uuid references auth.users(id) on delete set null,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  primary key (org_id, customer_id),
  constraint customer_portal_links_customer_fk
    foreign key (org_id, customer_id) references public.customers (org_id, id) on delete cascade,
  constraint customer_portal_links_customer_chk check (char_length(customer_id) between 1 and 128),
  constraint customer_portal_links_hash_chk check (token_hash ~ '^[0-9a-f]{64}$'),
  constraint customer_portal_links_nonce_chk check (nonce ~ '^[A-Za-z0-9_-]{43}$')
);

-- Equality lookup of the hash. One row, not a scan of the table.
create unique index customer_portal_links_token_hash_idx
  on public.customer_portal_links (token_hash);

alter table public.customer_portal_links enable row level security;

create policy "owners admins read portal links"
  on public.customer_portal_links
  for select
  to authenticated
  using ((select public.my_role(org_id)) in ('owner', 'admin'));

revoke all on public.customer_portal_links from anon;
revoke insert, update, delete on public.customer_portal_links from authenticated;
-- TRUNCATE is its own privilege. revoke delete does not remove it.
revoke truncate on public.customer_portal_links from anon, authenticated;
