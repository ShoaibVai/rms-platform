-- SECURITY DEFINER read models, retention helpers, outbox NOTIFY and grants.
-- These cannot be expressed by Drizzle Kit; they are kept as reviewed SQL.

CREATE OR REPLACE FUNCTION guest_menu(
    p_branch_code citext,
    p_table_code text,
    p_locale text DEFAULT 'en'
) RETURNS jsonb
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
    WITH active AS (
        SELECT b.id AS branch_id,
               b.org_id,
               b.code,
               b.name,
               b.locale,
               b.menu_version,
               o.currency,
               o.timezone,
               t.id AS table_id,
               t.label
        FROM branches b
        JOIN organizations o ON o.id = b.org_id
        JOIN restaurant_tables t ON t.branch_id = b.id AND t.qr_token = p_table_code
        WHERE b.code = p_branch_code
          AND b.is_active
    )
    SELECT jsonb_build_object(
        'branch', jsonb_build_object(
            'id', a.branch_id,
            'code', a.code,
            'name', a.name,
            'locale', a.locale,
            'currency', a.currency,
            'timezone', a.timezone,
            'menu_version', a.menu_version
        ),
        'table', jsonb_build_object('id', a.table_id, 'label', a.label),
        'categories', COALESCE((
            SELECT jsonb_agg(jsonb_build_object(
                'id', c.id,
                'name', COALESCE(c.name_i18n->>p_locale, c.name_i18n->>'en'),
                'parent_id', c.parent_id,
                'sort', c.sort
            ) ORDER BY c.sort)
            FROM menu_categories c
            WHERE c.org_id = a.org_id AND c.is_active
        ), '[]'::jsonb),
        'items', COALESCE((
            SELECT jsonb_agg(jsonb_build_object(
                'id', mi.id,
                'category_id', mi.category_id,
                'slug', mi.slug,
                'name', COALESCE(mi.name_i18n->>p_locale, mi.name_i18n->>'en'),
                'description', COALESCE(mi.description_i18n->>p_locale, mi.description_i18n->>'en', ''),
                'image_url', mi.image_url,
                'price', COALESCE(o.price_override, mi.base_price)::text,
                'dietary_tags', mi.dietary_tags,
                'allergens', mi.allergens,
                'prep_station', mi.prep_station,
                'is_available', COALESCE(o.is_available, true) AND COALESCE(o.is_hidden, false) = false
            ) ORDER BY mi.name_i18n->>'en')
            FROM menu_items mi
            LEFT JOIN branch_menu_overrides o
                ON o.branch_id = a.branch_id AND o.menu_item_id = mi.id
            WHERE mi.org_id = a.org_id
              AND mi.is_active
              AND COALESCE(o.is_available, true)
              AND COALESCE(o.is_hidden, false) = false
              AND (o.available_count IS NULL OR o.available_count > 0)
        ), '[]'::jsonb)
    )
    FROM active a
$$;
--> statement-breakpoint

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
--> statement-breakpoint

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
--> statement-breakpoint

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
--> statement-breakpoint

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
--> statement-breakpoint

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
--> statement-breakpoint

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
--> statement-breakpoint

CREATE OR REPLACE FUNCTION rms_notify_outbox()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
    PERFORM pg_notify('rms_outbox', NEW.id::text);
    RETURN NEW;
END
$$;
--> statement-breakpoint

DROP TRIGGER IF EXISTS trg_outbox_notify ON outbox_events;
CREATE TRIGGER trg_outbox_notify
AFTER INSERT ON outbox_events
FOR EACH ROW EXECUTE FUNCTION rms_notify_outbox();
--> statement-breakpoint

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
--> statement-breakpoint

-- Runtime grants. `outbox_events` is service-owned; ledgers are append-only.
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'rms_app') THEN
        GRANT USAGE ON SCHEMA public TO rms_app;
        GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO rms_app;
        GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO rms_app;

        -- Append-only ledgers: the app may insert/read but never rewrite history.
        REVOKE UPDATE, DELETE ON audit_logs FROM rms_app;
        REVOKE UPDATE, DELETE ON inventory_movements FROM rms_app;
        REVOKE UPDATE, DELETE ON order_events FROM rms_app;
        REVOKE UPDATE, DELETE ON loyalty_transactions FROM rms_app;

        GRANT EXECUTE ON FUNCTION rms_current_org_id() TO rms_app;
        GRANT EXECUTE ON FUNCTION rms_current_branch_ids() TO rms_app;
        GRANT EXECUTE ON FUNCTION guest_menu(citext, text, text) TO rms_app;
        GRANT EXECUTE ON FUNCTION rms_guest_session_lookup(text) TO rms_app;
        GRANT EXECUTE ON FUNCTION rms_auth_lookup(citext) TO rms_app;
        GRANT EXECUTE ON FUNCTION rms_guest_session_lookup_by_id(uuid) TO rms_app;
        GRANT EXECUTE ON FUNCTION rms_branch_scope(uuid) TO rms_app;
        GRANT EXECUTE ON FUNCTION rms_prune_outbox(int) TO rms_app;
        GRANT EXECUTE ON FUNCTION rms_prune_voice_turns(int) TO rms_app;
        GRANT EXECUTE ON FUNCTION rms_voice_session_lookup(uuid) TO rms_app;
    END IF;
END
$$;
