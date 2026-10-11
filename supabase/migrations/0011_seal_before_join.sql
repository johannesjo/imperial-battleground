-- Casual battles: the host may seal their formation while the invite is still open, so both
-- commanders deploy at the same time instead of the host waiting for the guest to arrive. Only the
-- host holds a seat in an open battle (ib_my_seat), so nobody else can commit to it. Reveals still
-- need both commitments (ib_deployments_guard), and ranked commitments still go through the referee.
drop policy if exists ib_deployments_insert on public.ib_deployments;
create policy ib_deployments_insert on public.ib_deployments for insert with check (
  player = auth.uid() and seat = ib_private.ib_my_seat(match_id)
  and formation is null and salt is null
  and exists (select 1 from public.ib_matches m where m.id = match_id and m.status in ('open', 'active')));
