-- 0001 drops ib_seat (left by an earlier draft), but the live project still had it: it predates the
-- final 0001. Nothing references it, and only the owner and service_role could execute it.
drop function if exists public.ib_seat(text, uuid);
