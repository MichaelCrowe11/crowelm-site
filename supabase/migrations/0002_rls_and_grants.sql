-- Row Level Security and audit immutability
--
-- Implements §5.3 and the audit clause of §13.
--
-- Two distinct mechanisms, easy to conflate:
--
--   RLS answers "which rows may this signed-in user see". It applies to the
--   `authenticated` role — the console's user-session queries.
--
--   Grants answer "which operations may this role perform at all". They apply
--   to every role including `service_role`, and are how append-only is enforced.
--   §5.2 is explicit that the routing log must be immutable "at the database
--   grant level, not by convention" — a policy alone would not do it, because
--   the gateway connects as service_role and service_role bypasses RLS.

-- ---------------------------------------------------------------------------
-- Helper
-- ---------------------------------------------------------------------------

-- The caller's organizations. Factored out so the same predicate is used
-- everywhere and a fix lands in one place rather than fifteen.
--
-- SECURITY DEFINER so the lookup itself is not subject to RLS on memberships,
-- which would otherwise recurse. search_path is pinned because a definer
-- function that resolves names through a caller-controlled path is a privilege
-- escalation waiting to happen.
create or replace function crowelm.current_org_ids()
returns setof uuid
language sql
stable
security definer
set search_path = crowelm, pg_catalog
as $$
  select m.org_id
    from crowelm.memberships m
    join crowelm.users u on u.id = m.user_id
   where u.id = auth.uid()
$$;

revoke all on function crowelm.current_org_ids() from public;
grant execute on function crowelm.current_org_ids() to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Tenant-scoped tables
-- ---------------------------------------------------------------------------

alter table crowelm.organizations   enable row level security;
alter table crowelm.memberships     enable row level security;
alter table crowelm.org_policies    enable row level security;
alter table crowelm.folders         enable row level security;
alter table crowelm.conversations   enable row level security;
alter table crowelm.messages        enable row level security;
alter table crowelm.api_keys        enable row level security;
alter table crowelm.spend_limits    enable row level security;
alter table crowelm.spend_ledger    enable row level security;
alter table crowelm.knowledge_bases enable row level security;
alter table crowelm.documents       enable row level security;
alter table crowelm.chunks          enable row level security;
alter table crowelm.audit_log       enable row level security;
alter table crowelm.routing_log     enable row level security;
alter table crowelm.users           enable row level security;

create policy organizations_member_read on crowelm.organizations
  for select using (id in (select crowelm.current_org_ids()));

create policy memberships_self on crowelm.memberships
  for select using (org_id in (select crowelm.current_org_ids()));

create policy users_self on crowelm.users
  for select using (id = auth.uid());

-- Conversations and their contents are scoped to the org AND the owning user.
-- Sharing within an org is a later feature; until it exists, org-only scoping
-- would let colleagues read each other's chats, which is not what anyone
-- expects from a chat product.
create policy conversations_owner on crowelm.conversations
  for all
  using (org_id in (select crowelm.current_org_ids()) and user_id = auth.uid())
  with check (org_id in (select crowelm.current_org_ids()) and user_id = auth.uid());

create policy folders_owner on crowelm.folders
  for all
  using (org_id in (select crowelm.current_org_ids()) and user_id = auth.uid())
  with check (org_id in (select crowelm.current_org_ids()) and user_id = auth.uid());

-- Messages carry no org_id of their own; reachability through a visible
-- conversation is the whole test.
create policy messages_via_conversation on crowelm.messages
  for all
  using (
    exists (
      select 1 from crowelm.conversations c
       where c.id = messages.conversation_id
         and c.org_id in (select crowelm.current_org_ids())
         and c.user_id = auth.uid()
    )
  )
  with check (
    exists (
      select 1 from crowelm.conversations c
       where c.id = messages.conversation_id
         and c.org_id in (select crowelm.current_org_ids())
         and c.user_id = auth.uid()
    )
  );

-- Knowledge is org-shared by design (§3.1 "shared knowledge bases scoped to an
-- organization"), so these are org-scoped rather than user-scoped.
create policy kb_org on crowelm.knowledge_bases
  for all
  using (org_id in (select crowelm.current_org_ids()))
  with check (org_id in (select crowelm.current_org_ids()));

create policy documents_via_kb on crowelm.documents
  for all
  using (
    exists (
      select 1 from crowelm.knowledge_bases k
       where k.id = documents.kb_id
         and k.org_id in (select crowelm.current_org_ids())
    )
  )
  with check (
    exists (
      select 1 from crowelm.knowledge_bases k
       where k.id = documents.kb_id
         and k.org_id in (select crowelm.current_org_ids())
    )
  );

create policy chunks_org on crowelm.chunks
  for all
  using (org_id in (select crowelm.current_org_ids()))
  with check (org_id in (select crowelm.current_org_ids()));

-- Billing and policy are readable by members, writable only by the gateway
-- (service_role, which bypasses RLS). No write policy is defined, so an
-- ordinary session cannot raise its own spend cap or relax its own data policy.
create policy org_policies_read on crowelm.org_policies
  for select using (org_id in (select crowelm.current_org_ids()));

create policy spend_limits_read on crowelm.spend_limits
  for select using (org_id in (select crowelm.current_org_ids()));

create policy spend_ledger_read on crowelm.spend_ledger
  for select using (org_id in (select crowelm.current_org_ids()));

create policy audit_log_read on crowelm.audit_log
  for select using (org_id in (select crowelm.current_org_ids()));

create policy routing_log_read on crowelm.routing_log
  for select using (org_id in (select crowelm.current_org_ids()));

-- Key metadata is readable by members; the hash column is never selected by the
-- application, and issuing or revoking goes through the gateway.
create policy api_keys_read on crowelm.api_keys
  for select using (org_id in (select crowelm.current_org_ids()));

-- ---------------------------------------------------------------------------
-- Grants — append-only enforcement
-- ---------------------------------------------------------------------------

revoke all on all tables in schema crowelm from anon, authenticated;
grant usage on schema crowelm to anon, authenticated, service_role;

grant select on all tables in schema crowelm to authenticated;
grant insert, update, delete on
  crowelm.conversations, crowelm.messages, crowelm.folders
  to authenticated;

grant all on all tables in schema crowelm to service_role;
grant usage, select on all sequences in schema crowelm to service_role;

-- The immutability that matters.
--
-- These three are evidence, not state. Once written, a row must not be editable
-- or removable by any application role — including the gateway's service_role,
-- which is the role an attacker who compromised the gateway would hold. Only a
-- superuser or the schema owner can alter these, which is deliberately not a
-- credential any running process carries.
revoke update, delete on crowelm.routing_log  from anon, authenticated, service_role;
revoke update, delete on crowelm.audit_log    from anon, authenticated, service_role;
revoke update, delete on crowelm.spend_ledger from anon, authenticated, service_role;

-- §3.2 requires seven-year retention on the audit log. That is a lifecycle
-- policy rather than a schema constraint, so it is not expressed here — but
-- nothing above permits deletion, which is the half that has to be true first.

-- ---------------------------------------------------------------------------
-- Cross-tenant isolation test (§13)
-- ---------------------------------------------------------------------------

-- §13 asks for "a test asserting cross-org reads return zero rows". Run this
-- against a database with at least two orgs and a conversation in each; it
-- raises rather than returning a report, so it fails a migration or CI run
-- loudly instead of printing something nobody reads.
create or replace function crowelm.assert_tenant_isolation(probe_user uuid)
returns void
language plpgsql
security invoker
set search_path = crowelm, pg_catalog
as $$
declare
  visible_foreign integer;
begin
  select count(*) into visible_foreign
    from crowelm.conversations c
   where c.org_id not in (
     select m.org_id from crowelm.memberships m where m.user_id = probe_user
   );

  if visible_foreign > 0 then
    raise exception
      'Tenant isolation failure: % conversation(s) outside the probe user''s orgs are visible.',
      visible_foreign;
  end if;
end;
$$;

comment on function crowelm.assert_tenant_isolation(uuid) is
  'Run as an authenticated session (not service_role, which bypasses RLS) to verify cross-org reads return nothing.';
