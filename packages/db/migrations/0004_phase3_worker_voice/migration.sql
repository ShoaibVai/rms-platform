-- Phase 3 — worker scope helper, retention jobs and the outbox NOTIFY fast path.
--
-- Additive only (expand-contract, AGENTS §6): no table or column changes.
--   * rms_branch_scope    — lets the worker (rms_app, no BYPASSRLS) resolve the
--                           owning org for an event that carries only branch_id.
--   * rms_prune_outbox    — 7-day published-outbox retention (ADR-003).
--   * rms_prune_voice_turns — branch-policy transcript retention (TEC-07 privacy).
--   * trg_outbox_notify   — LISTEN/NOTIFY fast path; polling stays authoritative.

CREATE INDEX IF NOT EXISTS idx_outbox_occurred ON outbox_events (occurred_at);

CREATE OR REPLACE FUNCTION rms_branch_scope(p_branch_id uuid)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
    SELECT jsonb_build_object(
        'org_id', b.org_id,
        'branch_id', b.id,
        'locale', b.locale,
        'currency', o.currency,
        'timezone', o.timezone,
        'voice_config', b.voice_config,
        'name', b.name
    )
    FROM branches b
    JOIN organizations o ON o.id = b.org_id
    WHERE b.id = p_branch_id AND b.is_active
$$;

CREATE OR REPLACE FUNCTION rms_prune_outbox(p_days int DEFAULT 7)
RETURNS bigint
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
    WITH deleted AS (
        DELETE FROM outbox_events
        WHERE published_at IS NOT NULL
          AND published_at < now() - make_interval(days => GREATEST(p_days, 1))
        RETURNING 1
    )
    SELECT count(*)::bigint FROM deleted
$$;

CREATE OR REPLACE FUNCTION rms_prune_voice_turns(p_default_days int DEFAULT 30)
RETURNS bigint
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
    WITH deleted AS (
        DELETE FROM voice_turns vt
        USING voice_sessions vs, branches b
        WHERE vt.session_id = vs.id
          AND vs.branch_id = b.id
          AND vs.consent_recording = false
          AND vt.occurred_at < now() - make_interval(
              days => COALESCE(
                  NULLIF(b.voice_config->>'retention_days', '')::int,
                  GREATEST(p_default_days, 1)
              )
          )
        RETURNING 1
    )
    SELECT count(*)::bigint FROM deleted
$$;

CREATE OR REPLACE FUNCTION rms_notify_outbox()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
    PERFORM pg_notify('rms_outbox', NEW.id::text);
    RETURN NEW;
END
$$;

DROP TRIGGER IF EXISTS trg_outbox_notify ON outbox_events;
CREATE TRIGGER trg_outbox_notify
AFTER INSERT ON outbox_events
FOR EACH ROW EXECUTE FUNCTION rms_notify_outbox();

DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'rms_app') THEN
        GRANT EXECUTE ON FUNCTION rms_branch_scope(uuid) TO rms_app;
        GRANT EXECUTE ON FUNCTION rms_prune_outbox(int) TO rms_app;
        GRANT EXECUTE ON FUNCTION rms_prune_voice_turns(int) TO rms_app;
    END IF;
END
$$;
