-- ============================================================================
-- Supabase Shared Suite Schema Extension — App #4: Enterprise AI Gateway
-- Safe, idempotent migration in the SAME `enterprise-ai-suite` project.
-- Zero breaking changes to App #1 (RFP Architect), App #2 (AccountPilot), or App #3 (DeckArchitect).
-- Paste into Supabase Dashboard -> SQL Editor -> Run ONCE.
-- ============================================================================

create table if not exists public.gateway_upstreams (
  upstream_id text primary key,
  user_id uuid not null references auth.users (id) on delete cascade,
  label text not null,
  provider text not null,
  model text not null,
  tier text not null default 'deep',
  residency text not null default 'global',
  priority int not null default 10,
  enabled boolean not null default true,
  encrypted_secrets text not null default '',
  input_usd_per_1m double precision not null default 0,
  output_usd_per_1m double precision not null default 0,
  health_status text not null default 'unknown',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.gateway_upstreams enable row level security;
drop policy if exists "Users manage own gateway_upstreams" on public.gateway_upstreams;
create policy "Users manage own gateway_upstreams"
  on public.gateway_upstreams for all
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

create table if not exists public.gateway_policies (
  policy_id text primary key,
  user_id uuid not null references auth.users (id) on delete cascade,
  name text not null,
  description text not null default '',
  pii_action text not null default 'auto_redact',
  pii_entities_json jsonb not null default '[]'::jsonb,
  injection_guard boolean not null default true,
  injection_threshold int not null default 50,
  blocked_topics_json jsonb not null default '[]'::jsonb,
  require_sovereign_for_pii boolean not null default false,
  cache_enabled boolean not null default true,
  cache_ttl_sec int not null default 3600,
  updated_at timestamptz not null default now()
);

alter table public.gateway_policies enable row level security;
drop policy if exists "Users manage own gateway_policies" on public.gateway_policies;
create policy "Users manage own gateway_policies"
  on public.gateway_policies for all
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

create table if not exists public.gateway_virtual_keys (
  key_id text primary key,
  user_id uuid not null references auth.users (id) on delete cascade,
  label text not null,
  app_tag text not null default 'Custom App',
  key_prefix text not null,
  key_hash text not null,
  policy_id text not null default 'pol-enterprise-std',
  routing_strategy text not null default 'auto',
  allowed_models_json jsonb not null default '[]'::jsonb,
  monthly_budget_idr double precision not null default 10000000,
  spend_idr double precision not null default 0,
  rpm_limit int not null default 60,
  enabled boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.gateway_virtual_keys enable row level security;
drop policy if exists "Users manage own gateway_virtual_keys" on public.gateway_virtual_keys;
create policy "Users manage own gateway_virtual_keys"
  on public.gateway_virtual_keys for all
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

create index if not exists idx_gw_keys_hash on public.gateway_virtual_keys (key_hash);

create table if not exists public.gateway_audit_logs (
  log_id text primary key,
  user_id uuid not null references auth.users (id) on delete cascade,
  key_id text not null default '',
  key_label text not null default '',
  app_tag text not null default 'Custom App',
  request_id text not null default '',
  status text not null,
  http_status int not null default 200,
  requested_model text not null default '',
  routed_provider text not null default '',
  routed_model text not null default '',
  prompt_tokens int not null default 0,
  completion_tokens int not null default 0,
  cost_usd double precision not null default 0,
  cost_idr double precision not null default 0,
  saved_idr double precision not null default 0,
  latency_ms int not null default 0,
  cache_hit boolean not null default false,
  failover_used boolean not null default false,
  pii_detected boolean not null default false,
  pii_summary text not null default '',
  injection_score int not null default 0,
  prompt_preview text not null default '',
  response_preview text not null default '',
  trace_json jsonb not null default '[]'::jsonb,
  created_at timestamptz not null default now()
);

alter table public.gateway_audit_logs enable row level security;
drop policy if exists "Users manage own gateway_audit_logs" on public.gateway_audit_logs;
create policy "Users manage own gateway_audit_logs"
  on public.gateway_audit_logs for all
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

create index if not exists idx_gw_logs_user_time on public.gateway_audit_logs (user_id, created_at desc);
