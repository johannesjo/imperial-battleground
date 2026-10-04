-- Security advisor fixes for the ib_ objects. No behaviour change for players.

-- ib_my_seat exists for the RLS policies, which reference it by OID and keep working after the move.
-- Out of the exposed public schema, it is no longer callable as /rest/v1/rpc/ib_my_seat. Policies run
-- as the querying role, so anon/authenticated keep EXECUTE but never get USAGE on the schema.
create schema if not exists ib_private; -- created with the deployment history; here for fresh databases
revoke all on schema ib_private from public, anon, authenticated;
alter function public.ib_my_seat(text) set schema ib_private;

-- Trigger functions are never called directly; PostgreSQL doesn't check EXECUTE when a trigger fires.
revoke execute on function public.ib_turns_before_insert(), public.ib_turns_after_insert(), public.ib_touch_activity()
  from public, anon, authenticated;

-- Pin search_path so no caller can redirect unqualified names (these are not security definer).
alter function public.ib_matches_defaults() set search_path = public;
alter function public.ib_deployments_defaults() set search_path = public;
alter function public.ib_deployments_guard() set search_path = public;
alter function public.ib_casual_matches_guard() set search_path = public;
alter function public.ib_ranked_matches_guard() set search_path = public;

-- Ranked tables are reached only through the service role (which bypasses RLS). Say so explicitly
-- instead of relying on RLS with no policies.
create policy ib_ranked_profiles_no_client_access on public.ib_ranked_profiles for all to anon, authenticated using (false) with check (false);
create policy ib_ranked_results_no_client_access on public.ib_ranked_results for all to anon, authenticated using (false) with check (false);
