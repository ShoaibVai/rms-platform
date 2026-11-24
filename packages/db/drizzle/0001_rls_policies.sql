-- ADR-004 tenant isolation. Policies are intentionally SQL-first: Drizzle Kit
-- cannot express SECURITY DEFINER functions, triggers or grants, and deriving
-- RLS from policy presence can silently disable it if a policy is removed.
--
-- Every statement is idempotent so this migration can also be applied to an
-- existing Prisma-managed database after `drizzle-kit pull --init`.

CREATE OR REPLACE FUNCTION rms_current_org_id() RETURNS uuid
LANGUAGE sql STABLE
AS $$
    SELECT NULLIF(current_setting('rms.org_id', true), '')::uuid
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION rms_current_branch_ids() RETURNS uuid[]
LANGUAGE sql STABLE
AS $$
    SELECT COALESCE(
        string_to_array(NULLIF(current_setting('rms.branch_ids', true), ''), ',')::uuid[],
        ARRAY[]::uuid[]
    )
$$;
--> statement-breakpoint

-- Org-scoped tables ---------------------------------------------------------
ALTER TABLE organizations ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS organizations_tenant_scope ON organizations;
CREATE POLICY organizations_tenant_scope ON organizations
    USING (id = rms_current_org_id())
    WITH CHECK (id = rms_current_org_id());
--> statement-breakpoint
ALTER TABLE branches ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS branches_tenant_scope ON branches;
CREATE POLICY branches_tenant_scope ON branches
    USING (org_id = rms_current_org_id())
    WITH CHECK (org_id = rms_current_org_id());
--> statement-breakpoint
ALTER TABLE staff_users ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS staff_users_tenant_scope ON staff_users;
CREATE POLICY staff_users_tenant_scope ON staff_users
    USING (org_id = rms_current_org_id())
    WITH CHECK (org_id = rms_current_org_id());
--> statement-breakpoint
ALTER TABLE roles ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS roles_tenant_scope ON roles;
CREATE POLICY roles_tenant_scope ON roles
    USING (org_id = rms_current_org_id())
    WITH CHECK (org_id = rms_current_org_id());
--> statement-breakpoint
ALTER TABLE menu_categories ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS menu_categories_tenant_scope ON menu_categories;
CREATE POLICY menu_categories_tenant_scope ON menu_categories
    USING (org_id = rms_current_org_id())
    WITH CHECK (org_id = rms_current_org_id());
--> statement-breakpoint
ALTER TABLE menu_items ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS menu_items_tenant_scope ON menu_items;
CREATE POLICY menu_items_tenant_scope ON menu_items
    USING (org_id = rms_current_org_id())
    WITH CHECK (org_id = rms_current_org_id());
--> statement-breakpoint
ALTER TABLE modifier_groups ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS modifier_groups_tenant_scope ON modifier_groups;
CREATE POLICY modifier_groups_tenant_scope ON modifier_groups
    USING (org_id = rms_current_org_id())
    WITH CHECK (org_id = rms_current_org_id());
--> statement-breakpoint
ALTER TABLE suppliers ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS suppliers_tenant_scope ON suppliers;
CREATE POLICY suppliers_tenant_scope ON suppliers
    USING (org_id = rms_current_org_id())
    WITH CHECK (org_id = rms_current_org_id());
--> statement-breakpoint
ALTER TABLE ingredients ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS ingredients_tenant_scope ON ingredients;
CREATE POLICY ingredients_tenant_scope ON ingredients
    USING (org_id = rms_current_org_id())
    WITH CHECK (org_id = rms_current_org_id());
--> statement-breakpoint
ALTER TABLE recipes ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS recipes_tenant_scope ON recipes;
CREATE POLICY recipes_tenant_scope ON recipes
    USING (org_id = rms_current_org_id())
    WITH CHECK (org_id = rms_current_org_id());
--> statement-breakpoint
ALTER TABLE guests ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS guests_tenant_scope ON guests;
CREATE POLICY guests_tenant_scope ON guests
    USING (org_id = rms_current_org_id())
    WITH CHECK (org_id = rms_current_org_id());
--> statement-breakpoint
ALTER TABLE loyalty_accounts ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS loyalty_accounts_tenant_scope ON loyalty_accounts;
CREATE POLICY loyalty_accounts_tenant_scope ON loyalty_accounts
    USING (org_id = rms_current_org_id())
    WITH CHECK (org_id = rms_current_org_id());
--> statement-breakpoint
ALTER TABLE loyalty_transactions ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS loyalty_transactions_tenant_scope ON loyalty_transactions;
CREATE POLICY loyalty_transactions_tenant_scope ON loyalty_transactions
    USING (org_id = rms_current_org_id())
    WITH CHECK (org_id = rms_current_org_id());
--> statement-breakpoint
ALTER TABLE audit_logs ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS audit_logs_tenant_scope ON audit_logs;
CREATE POLICY audit_logs_tenant_scope ON audit_logs
    USING (org_id = rms_current_org_id())
    WITH CHECK (org_id = rms_current_org_id());
--> statement-breakpoint
ALTER TABLE org_settings ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS org_settings_tenant_scope ON org_settings;
CREATE POLICY org_settings_tenant_scope ON org_settings
    USING (org_id = rms_current_org_id())
    WITH CHECK (org_id = rms_current_org_id());
--> statement-breakpoint

-- Branch-scoped tables ------------------------------------------------------
ALTER TABLE floor_zones ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS floor_zones_tenant_scope ON floor_zones;
CREATE POLICY floor_zones_tenant_scope ON floor_zones
    USING (branch_id = ANY (rms_current_branch_ids()))
    WITH CHECK (branch_id = ANY (rms_current_branch_ids()));
--> statement-breakpoint
ALTER TABLE restaurant_tables ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS restaurant_tables_tenant_scope ON restaurant_tables;
CREATE POLICY restaurant_tables_tenant_scope ON restaurant_tables
    USING (branch_id = ANY (rms_current_branch_ids()))
    WITH CHECK (branch_id = ANY (rms_current_branch_ids()));
--> statement-breakpoint
ALTER TABLE guest_sessions ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS guest_sessions_tenant_scope ON guest_sessions;
CREATE POLICY guest_sessions_tenant_scope ON guest_sessions
    USING (branch_id = ANY (rms_current_branch_ids()))
    WITH CHECK (branch_id = ANY (rms_current_branch_ids()));
--> statement-breakpoint
ALTER TABLE branch_menu_overrides ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS branch_menu_overrides_tenant_scope ON branch_menu_overrides;
CREATE POLICY branch_menu_overrides_tenant_scope ON branch_menu_overrides
    USING (branch_id = ANY (rms_current_branch_ids()))
    WITH CHECK (branch_id = ANY (rms_current_branch_ids()));
--> statement-breakpoint
ALTER TABLE branch_payment_methods ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS branch_payment_methods_tenant_scope ON branch_payment_methods;
CREATE POLICY branch_payment_methods_tenant_scope ON branch_payment_methods
    USING (branch_id = ANY (rms_current_branch_ids()))
    WITH CHECK (branch_id = ANY (rms_current_branch_ids()));
--> statement-breakpoint
ALTER TABLE branch_inventory ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS branch_inventory_tenant_scope ON branch_inventory;
CREATE POLICY branch_inventory_tenant_scope ON branch_inventory
    USING (branch_id = ANY (rms_current_branch_ids()))
    WITH CHECK (branch_id = ANY (rms_current_branch_ids()));
--> statement-breakpoint
ALTER TABLE inventory_movements ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS inventory_movements_tenant_scope ON inventory_movements;
CREATE POLICY inventory_movements_tenant_scope ON inventory_movements
    USING (branch_id = ANY (rms_current_branch_ids()))
    WITH CHECK (branch_id = ANY (rms_current_branch_ids()));
--> statement-breakpoint
ALTER TABLE purchase_orders ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS purchase_orders_tenant_scope ON purchase_orders;
CREATE POLICY purchase_orders_tenant_scope ON purchase_orders
    USING (branch_id = ANY (rms_current_branch_ids()))
    WITH CHECK (branch_id = ANY (rms_current_branch_ids()));
--> statement-breakpoint
ALTER TABLE reservations ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS reservations_tenant_scope ON reservations;
CREATE POLICY reservations_tenant_scope ON reservations
    USING (branch_id = ANY (rms_current_branch_ids()))
    WITH CHECK (branch_id = ANY (rms_current_branch_ids()));
--> statement-breakpoint
ALTER TABLE orders ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS orders_tenant_scope ON orders;
CREATE POLICY orders_tenant_scope ON orders
    USING (branch_id = ANY (rms_current_branch_ids()))
    WITH CHECK (branch_id = ANY (rms_current_branch_ids()));
--> statement-breakpoint
ALTER TABLE manager_approvals ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS manager_approvals_tenant_scope ON manager_approvals;
CREATE POLICY manager_approvals_tenant_scope ON manager_approvals
    USING (branch_id = ANY (rms_current_branch_ids()))
    WITH CHECK (branch_id = ANY (rms_current_branch_ids()));
--> statement-breakpoint
ALTER TABLE human_help_requests ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS human_help_requests_tenant_scope ON human_help_requests;
CREATE POLICY human_help_requests_tenant_scope ON human_help_requests
    USING (branch_id = ANY (rms_current_branch_ids()))
    WITH CHECK (branch_id = ANY (rms_current_branch_ids()));
--> statement-breakpoint
ALTER TABLE payments ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS payments_tenant_scope ON payments;
CREATE POLICY payments_tenant_scope ON payments
    USING (branch_id = ANY (rms_current_branch_ids()))
    WITH CHECK (branch_id = ANY (rms_current_branch_ids()));
--> statement-breakpoint
ALTER TABLE shifts ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS shifts_tenant_scope ON shifts;
CREATE POLICY shifts_tenant_scope ON shifts
    USING (branch_id = ANY (rms_current_branch_ids()))
    WITH CHECK (branch_id = ANY (rms_current_branch_ids()));
--> statement-breakpoint
ALTER TABLE time_entries ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS time_entries_tenant_scope ON time_entries;
CREATE POLICY time_entries_tenant_scope ON time_entries
    USING (branch_id = ANY (rms_current_branch_ids()))
    WITH CHECK (branch_id = ANY (rms_current_branch_ids()));
--> statement-breakpoint
ALTER TABLE schedules ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS schedules_tenant_scope ON schedules;
CREATE POLICY schedules_tenant_scope ON schedules
    USING (branch_id = ANY (rms_current_branch_ids()))
    WITH CHECK (branch_id = ANY (rms_current_branch_ids()));
--> statement-breakpoint
ALTER TABLE voice_sessions ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS voice_sessions_tenant_scope ON voice_sessions;
CREATE POLICY voice_sessions_tenant_scope ON voice_sessions
    USING (branch_id = ANY (rms_current_branch_ids()))
    WITH CHECK (branch_id = ANY (rms_current_branch_ids()));
--> statement-breakpoint
ALTER TABLE staff_branch_roles ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS staff_branch_roles_tenant_scope ON staff_branch_roles;
CREATE POLICY staff_branch_roles_tenant_scope ON staff_branch_roles
    USING (branch_id = ANY (rms_current_branch_ids()))
    WITH CHECK (branch_id = ANY (rms_current_branch_ids()));
--> statement-breakpoint
ALTER TABLE reviews ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS reviews_tenant_scope ON reviews;
CREATE POLICY reviews_tenant_scope ON reviews
    USING (branch_id = ANY (rms_current_branch_ids()))
    WITH CHECK (branch_id = ANY (rms_current_branch_ids()));
--> statement-breakpoint
ALTER TABLE cart_drafts ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS cart_drafts_tenant_scope ON cart_drafts;
CREATE POLICY cart_drafts_tenant_scope ON cart_drafts
    USING (branch_id = ANY (rms_current_branch_ids()))
    WITH CHECK (branch_id = ANY (rms_current_branch_ids()));
--> statement-breakpoint
ALTER TABLE cart_items ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS cart_items_tenant_scope ON cart_items;
CREATE POLICY cart_items_tenant_scope ON cart_items
    USING (branch_id = ANY (rms_current_branch_ids()))
    WITH CHECK (branch_id = ANY (rms_current_branch_ids()));
--> statement-breakpoint
ALTER TABLE print_jobs ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS print_jobs_tenant_scope ON print_jobs;
CREATE POLICY print_jobs_tenant_scope ON print_jobs
    USING (branch_id = ANY (rms_current_branch_ids()))
    WITH CHECK (branch_id = ANY (rms_current_branch_ids()));
--> statement-breakpoint

-- Derived tables: scope through the owning aggregate -----------------------
ALTER TABLE role_permissions ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS role_permissions_tenant_scope ON role_permissions;
CREATE POLICY role_permissions_tenant_scope ON role_permissions
    USING (EXISTS (SELECT 1 FROM roles r WHERE r.id = role_permissions.role_id))
    WITH CHECK (EXISTS (SELECT 1 FROM roles r WHERE r.id = role_permissions.role_id));
--> statement-breakpoint
ALTER TABLE refresh_tokens ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS refresh_tokens_tenant_scope ON refresh_tokens;
CREATE POLICY refresh_tokens_tenant_scope ON refresh_tokens
    USING (EXISTS (SELECT 1 FROM staff_users s WHERE s.id = refresh_tokens.staff_id))
    WITH CHECK (EXISTS (SELECT 1 FROM staff_users s WHERE s.id = refresh_tokens.staff_id));
--> statement-breakpoint
ALTER TABLE menu_item_modifier_groups ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS menu_item_modifier_groups_tenant_scope ON menu_item_modifier_groups;
CREATE POLICY menu_item_modifier_groups_tenant_scope ON menu_item_modifier_groups
    USING (EXISTS (SELECT 1 FROM menu_items mi WHERE mi.id = menu_item_modifier_groups.menu_item_id))
    WITH CHECK (EXISTS (SELECT 1 FROM menu_items mi WHERE mi.id = menu_item_modifier_groups.menu_item_id));
--> statement-breakpoint
ALTER TABLE modifiers ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS modifiers_tenant_scope ON modifiers;
CREATE POLICY modifiers_tenant_scope ON modifiers
    USING (EXISTS (SELECT 1 FROM modifier_groups g WHERE g.id = modifiers.group_id))
    WITH CHECK (EXISTS (SELECT 1 FROM modifier_groups g WHERE g.id = modifiers.group_id));
--> statement-breakpoint
ALTER TABLE recipe_items ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS recipe_items_tenant_scope ON recipe_items;
CREATE POLICY recipe_items_tenant_scope ON recipe_items
    USING (EXISTS (SELECT 1 FROM recipes r WHERE r.id = recipe_items.recipe_id))
    WITH CHECK (EXISTS (SELECT 1 FROM recipes r WHERE r.id = recipe_items.recipe_id));
--> statement-breakpoint
ALTER TABLE purchase_order_items ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS purchase_order_items_tenant_scope ON purchase_order_items;
CREATE POLICY purchase_order_items_tenant_scope ON purchase_order_items
    USING (EXISTS (SELECT 1 FROM purchase_orders po WHERE po.id = purchase_order_items.po_id))
    WITH CHECK (EXISTS (SELECT 1 FROM purchase_orders po WHERE po.id = purchase_order_items.po_id));
--> statement-breakpoint
ALTER TABLE order_items ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS order_items_tenant_scope ON order_items;
CREATE POLICY order_items_tenant_scope ON order_items
    USING (EXISTS (SELECT 1 FROM orders o WHERE o.id = order_items.order_id))
    WITH CHECK (EXISTS (SELECT 1 FROM orders o WHERE o.id = order_items.order_id));
--> statement-breakpoint
ALTER TABLE order_item_modifiers ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS order_item_modifiers_tenant_scope ON order_item_modifiers;
CREATE POLICY order_item_modifiers_tenant_scope ON order_item_modifiers
    USING (EXISTS (SELECT 1 FROM order_items oi WHERE oi.id = order_item_modifiers.order_item_id))
    WITH CHECK (EXISTS (SELECT 1 FROM order_items oi WHERE oi.id = order_item_modifiers.order_item_id));
--> statement-breakpoint
ALTER TABLE order_events ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS order_events_tenant_scope ON order_events;
CREATE POLICY order_events_tenant_scope ON order_events
    USING (EXISTS (SELECT 1 FROM orders o WHERE o.id = order_events.order_id))
    WITH CHECK (EXISTS (SELECT 1 FROM orders o WHERE o.id = order_events.order_id));
--> statement-breakpoint
ALTER TABLE bill_splits ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS bill_splits_tenant_scope ON bill_splits;
CREATE POLICY bill_splits_tenant_scope ON bill_splits
    USING (EXISTS (SELECT 1 FROM orders o WHERE o.id = bill_splits.order_id))
    WITH CHECK (EXISTS (SELECT 1 FROM orders o WHERE o.id = bill_splits.order_id));
--> statement-breakpoint
ALTER TABLE tip_pool_entries ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tip_pool_entries_tenant_scope ON tip_pool_entries;
CREATE POLICY tip_pool_entries_tenant_scope ON tip_pool_entries
    USING (EXISTS (SELECT 1 FROM shifts s WHERE s.id = tip_pool_entries.shift_id))
    WITH CHECK (EXISTS (SELECT 1 FROM shifts s WHERE s.id = tip_pool_entries.shift_id));
--> statement-breakpoint
ALTER TABLE voice_turns ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS voice_turns_tenant_scope ON voice_turns;
CREATE POLICY voice_turns_tenant_scope ON voice_turns
    USING (EXISTS (SELECT 1 FROM voice_sessions vs WHERE vs.id = voice_turns.session_id))
    WITH CHECK (EXISTS (SELECT 1 FROM voice_sessions vs WHERE vs.id = voice_turns.session_id));
--> statement-breakpoint
ALTER TABLE cart_item_modifiers ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS cart_item_modifiers_tenant_scope ON cart_item_modifiers;
CREATE POLICY cart_item_modifiers_tenant_scope ON cart_item_modifiers
    USING (EXISTS (SELECT 1 FROM cart_items ci WHERE ci.id = cart_item_modifiers.cart_item_id))
    WITH CHECK (EXISTS (SELECT 1 FROM cart_items ci WHERE ci.id = cart_item_modifiers.cart_item_id));
