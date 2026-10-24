-- Rules 8: an army left with only guns, on the board and in reserve, has lost. Retire matches from older clients
-- without changing ratings.
select set_config('ib.ranked_write', 'on', true);
update public.ib_matches set status = 'abandoned'
 where status in ('open', 'active') and initial_state->'rules' is distinct from '8'::jsonb;
