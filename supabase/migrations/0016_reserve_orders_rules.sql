-- Rules 4 gives Red, which moves second, reserve attack orders for the whole battle (Scenario.reserveOrders).
-- Retire matches from older clients without changing ratings.
select set_config('ib.ranked_write', 'on', true);
update public.ib_matches set status = 'abandoned'
 where status in ('open', 'active') and initial_state->'rules' is distinct from '4'::jsonb;
