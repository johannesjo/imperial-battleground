-- Rules 7: only the front regiment of a tile fires back after an assault, and field guns deal 12 damage per
-- figure at range 1 (up from 6). Retire matches from older clients without changing ratings.
select set_config('ib.ranked_write', 'on', true);
update public.ib_matches set status = 'abandoned'
 where status in ('open', 'active') and initial_state->'rules' is distinct from '7'::jsonb;
