-- Phase 2: SECURITY DEFINER lookups for the two unauthenticated entry points.
--
-- Login and QR bootstrap happen before any tenant context exists, so RLS correctly
-- returns zero rows for them. These functions expose the *minimum* set of fields
-- needed to mint a session, and nothing else (ADR-004: guest reads go through a
-- SECURITY DEFINER function; TEC-09: login must not bypass RBAC).

CREATE OR REPLACE FUNCTION rms_guest_session_lookup(p_qr_token text)
RETURNS jsonb
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
    SELECT jsonb_build_object(
        'org_id', b.org_id,
        'branch_id', b.id,
        'branch_code', b.code,
        'branch_name', b.name,
        'locale', b.locale,
        'currency', o.currency,
        'timezone', o.timezone,
        'menu_version', b.menu_version,
        'table_id', t.id,
        'table_label', t.label,
        'table_status', t.status
    )
    FROM restaurant_tables t
    JOIN branches b ON b.id = t.branch_id AND b.is_active
    JOIN organizations o ON o.id = b.org_id
    WHERE t.qr_token = p_qr_token
$$;

CREATE OR REPLACE FUNCTION rms_auth_lookup(p_email citext)
RETURNS jsonb
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
    SELECT jsonb_build_object(
        'staff_id', s.id,
        'org_id', s.org_id,
        'password_hash', s.password_hash,
        'is_active', s.is_active,
        'full_name', s.full_name,
        'branch_ids', COALESCE((
            SELECT jsonb_agg(DISTINCT sbr.branch_id)
            FROM staff_branch_roles sbr
            WHERE sbr.staff_id = s.id
        ), '[]'::jsonb),
        'role_keys', COALESCE((
            SELECT jsonb_agg(DISTINCT r.key)
            FROM staff_branch_roles sbr
            JOIN roles r ON r.id = sbr.role_id
            WHERE sbr.staff_id = s.id
        ), '[]'::jsonb),
        'permissions', COALESCE((
            SELECT jsonb_agg(DISTINCT rp.permission_id)
            FROM staff_branch_roles sbr
            JOIN role_permissions rp ON rp.role_id = sbr.role_id
            WHERE sbr.staff_id = s.id
        ), '[]'::jsonb)
    )
    FROM staff_users s
    WHERE s.email = p_email
$$;

DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'rms_app') THEN
        GRANT EXECUTE ON FUNCTION rms_guest_session_lookup(text) TO rms_app;
        GRANT EXECUTE ON FUNCTION rms_auth_lookup(citext) TO rms_app;
    END IF;
END
$$;
