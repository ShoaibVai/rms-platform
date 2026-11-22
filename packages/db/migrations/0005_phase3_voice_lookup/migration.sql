-- Phase 3 — voice session lookup for the /i bridge.
--
-- The voice-gateway has no DB access and only carries a voice session id after
-- bootstrap. This SECURITY DEFINER function resolves the owning org/branch so
-- the api can set `rms.org_id` / `rms.branch_ids` before touching voice tables.

CREATE OR REPLACE FUNCTION rms_voice_session_lookup(p_session_id uuid)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
    SELECT jsonb_build_object(
        'session_id', vs.id,
        'org_id', b.org_id,
        'branch_id', vs.branch_id,
        'guest_session_id', vs.guest_session_id,
        'table_id', vs.table_id,
        'locale', vs.locale,
        'consent_recording', vs.consent_recording,
        'started_at', vs.started_at,
        'ended_at', vs.ended_at,
        'outcome', vs.outcome,
        'turn_count', vs.turn_count
    )
    FROM voice_sessions vs
    JOIN branches b ON b.id = vs.branch_id
    WHERE vs.id = p_session_id
$$;

DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'rms_app') THEN
        GRANT EXECUTE ON FUNCTION rms_voice_session_lookup(uuid) TO rms_app;
    END IF;
END
$$;
