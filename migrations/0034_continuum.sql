-- Graph Phase Continuum: append-only phase transitions (the primary key is the claim), run leases
-- for the background media fetch, and the Grok Bot work queue as rows instead of one JSON blob.

create table if not exists continuum_transitions (
  graph_id    text not null,
  node_id     text not null,
  seq         integer not null,
  from_state  text not null,
  to_state    text not null,
  event       text not null,
  note        text,
  at          timestamptz not null default now(),
  primary key (graph_id, node_id, seq)
);

alter table agent_runs add column if not exists lease_token text;
alter table agent_runs add column if not exists lease_until timestamptz;

create table if not exists grok_bot_work (
  id            text primary key,
  kind          text not null,
  status        text not null,
  title         text not null,
  brief         text not null,
  payload_json  text not null default '{}',
  result_json   text,
  error         text,
  created_at    timestamptz not null default now(),
  claimed_at    timestamptz,
  lease_until   timestamptz,
  completed_at  timestamptz
);

create index if not exists grok_bot_work_status_idx on grok_bot_work (status, created_at);
