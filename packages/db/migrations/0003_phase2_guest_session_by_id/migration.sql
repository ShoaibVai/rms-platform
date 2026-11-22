-- Phase 2: resolve a guest session to its tenant for internal (/i) calls.
-- voice-gateway and workers hold only a session id and never touch the database.

CREATE OR REPLACE FUNCTION rms_guest_session_lookup_by_id(p_id uuid)
RETURNS jsonb
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
    SELECT jsonb_build_object(
        'session_id', gs.id,
        'org_id', b.org_id,
        'branch_id', b.id,
        'branch_code', b.code,
        'table_id', gs.table_id,
        'table_label', t.label,
        'locale', gs.locale,
        'currency', o.currency,
        'tax_rate', b.tax_rate,
        'service_charge_rate', b.service_charge_rate
    )
    FROM guest_sessions gs
    JOIN branches b ON b.id = gs.branch_id AND b.is_active
    JOIN organizations o ON o.id = b.org_id
    LEFT JOIN restaurant_tables t ON t.id = gs.table_id
    WHERE gs.id = p_id
$$;

DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'rms_app') THEN
        GRANT EXECUTE ON FUNCTION rms_guest_session_lookup_by_id(uuid) TO rms_app;
    END IF;
END
$$;
