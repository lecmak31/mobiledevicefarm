-- A device has at most one active session.
--
-- Before adding the index, close duplicates that already appeared: without this
-- the migration fails on any DB where two parallel takeovers once raced.
-- We keep the newest session - the one that reflects current work.
-- 
UPDATE device_sessions s
SET status = 'ended',
    ended_at = COALESCE(ended_at, now())
WHERE status = 'active'
  AND EXISTS (
    SELECT 1 FROM device_sessions nowsza
    WHERE nowsza.device_id = s.device_id
      AND nowsza.status = 'active'
      AND (nowsza.started_at, nowsza.id) > (s.started_at, s.id)
  );
--> statement-breakpoint
CREATE UNIQUE INDEX "device_sessions_one_active_per_device" ON "device_sessions" USING btree ("device_id") WHERE "device_sessions"."status" = 'active';
