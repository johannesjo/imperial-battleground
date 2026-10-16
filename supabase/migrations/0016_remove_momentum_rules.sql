-- Rules 4 removes momentum: clearing a tile no longer earns an extra attack order.
-- Retire matches from older clients without changing ratings.
select set_config('ib.ranked_write', 'on', true);
update public.ib_matches set status = 'abandoned'
 where status in ('open', 'active') and initial_state->'rules' is distinct from '4'::jsonb;
