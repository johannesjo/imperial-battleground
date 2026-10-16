-- Rules 3 adds return fire and momentum orders.
-- Retire matches from older clients without changing ratings.
select set_config('ib.ranked_write', 'on', true);
update public.ib_matches set status = 'abandoned'
 where status in ('open', 'active') and initial_state->'rules' is distinct from '3'::jsonb;
