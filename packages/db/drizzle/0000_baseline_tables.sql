CREATE EXTENSION IF NOT EXISTS pgcrypto;
--> statement-breakpoint
CREATE EXTENSION IF NOT EXISTS citext;
--> statement-breakpoint
-- UUID v7 (time-ordered) generated in the database. PostgreSQL 16 has no
-- native uuidv7(); this keeps index locality for append-heavy tables.
CREATE OR REPLACE FUNCTION rms_uuid_v7() RETURNS uuid
LANGUAGE plpgsql
VOLATILE
AS $$
DECLARE
    unix_ts_ms bytea;
    rand_bytes bytea;
    uuid_bytes bytea;
BEGIN
    unix_ts_ms := substring(int8send((extract(epoch FROM clock_timestamp()) * 1000)::bigint) FROM 3);
    rand_bytes := gen_random_bytes(10);
    uuid_bytes := unix_ts_ms || rand_bytes;
    uuid_bytes := set_byte(uuid_bytes, 6, (get_byte(uuid_bytes, 6) & 15) | 112);
    uuid_bytes := set_byte(uuid_bytes, 8, (get_byte(uuid_bytes, 8) & 63) | 128);
    RETURN encode(uuid_bytes, 'hex')::uuid;
END;
$$;
--> statement-breakpoint
CREATE TABLE "cart_drafts" (
	"id" uuid PRIMARY KEY DEFAULT rms_uuid_v7() NOT NULL,
	"branch_id" uuid NOT NULL,
	"guest_session_id" uuid NOT NULL,
	"table_id" uuid,
	"status" text DEFAULT 'open' NOT NULL,
	"version" integer DEFAULT 0 NOT NULL,
	"allergy_flags" text[] DEFAULT '{}'::text[] NOT NULL,
	"currency" char(3) DEFAULT 'BDT' NOT NULL,
	"tax_rate" numeric(5, 2) DEFAULT '0' NOT NULL,
	"service_charge_rate" numeric(5, 2) DEFAULT '0' NOT NULL,
	"created_at" timestamp (6) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (6) with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp (6) with time zone NOT NULL,
	CONSTRAINT "cart_drafts_status_check" CHECK ("cart_drafts"."status" in ('open','converted','abandoned','expired'))
);
--> statement-breakpoint
CREATE TABLE "cart_item_modifiers" (
	"cart_item_id" uuid NOT NULL,
	"modifier_id" uuid NOT NULL,
	"name_snapshot" text NOT NULL,
	"price_delta_snapshot" numeric(12, 2) DEFAULT '0' NOT NULL,
	CONSTRAINT "cart_item_modifiers_cart_item_id_modifier_id_pk" PRIMARY KEY("cart_item_id","modifier_id")
);
--> statement-breakpoint
CREATE TABLE "cart_items" (
	"id" uuid PRIMARY KEY DEFAULT rms_uuid_v7() NOT NULL,
	"cart_id" uuid NOT NULL,
	"branch_id" uuid NOT NULL,
	"menu_item_id" uuid NOT NULL,
	"line_no" integer NOT NULL,
	"name_snapshot" text NOT NULL,
	"unit_price_snapshot" numeric(12, 2) NOT NULL,
	"qty" integer NOT NULL,
	"notes" text,
	"station" text DEFAULT 'expo' NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"allergy_callout" text,
	"created_at" timestamp (6) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (6) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "cart_items_qty_check" CHECK ("cart_items"."qty" > 0),
	CONSTRAINT "cart_items_status_check" CHECK ("cart_items"."status" in ('active','unavailable'))
);
--> statement-breakpoint
CREATE TABLE "guests" (
	"id" uuid PRIMARY KEY DEFAULT rms_uuid_v7() NOT NULL,
	"org_id" uuid NOT NULL,
	"email" "citext",
	"phone" text,
	"full_name" text,
	"segment" text DEFAULT 'new' NOT NULL,
	"total_visits" integer DEFAULT 0 NOT NULL,
	"total_spend" numeric(12, 2) DEFAULT '0' NOT NULL,
	"last_visit_at" timestamp (6) with time zone,
	"notes" text,
	"consent_contact" boolean DEFAULT false NOT NULL,
	"created_at" timestamp (6) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "guests_segment_check" CHECK ("guests"."segment" in ('new','regular','lapsed','vip'))
);
--> statement-breakpoint
CREATE TABLE "loyalty_accounts" (
	"org_id" uuid NOT NULL,
	"guest_id" uuid NOT NULL,
	"points" integer DEFAULT 0 NOT NULL,
	"tier" text DEFAULT 'bronze' NOT NULL,
	CONSTRAINT "loyalty_accounts_org_id_guest_id_pk" PRIMARY KEY("org_id","guest_id"),
	CONSTRAINT "loyalty_accounts_tier_check" CHECK ("loyalty_accounts"."tier" in ('bronze','silver','gold'))
);
--> statement-breakpoint
CREATE TABLE "reservations" (
	"id" uuid PRIMARY KEY DEFAULT rms_uuid_v7() NOT NULL,
	"branch_id" uuid NOT NULL,
	"guest_id" uuid,
	"table_id" uuid,
	"party_size" integer NOT NULL,
	"slot" timestamp (6) with time zone NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"source" text DEFAULT 'qr' NOT NULL,
	"created_at" timestamp (6) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "reservations_status_check" CHECK ("reservations"."status" in ('pending','confirmed','seated','no_show','cancelled')),
	CONSTRAINT "reservations_source_check" CHECK ("reservations"."source" in ('qr','phone','whatsapp','walk_in'))
);
--> statement-breakpoint
CREATE TABLE "floor_zones" (
	"id" uuid PRIMARY KEY DEFAULT rms_uuid_v7() NOT NULL,
	"branch_id" uuid NOT NULL,
	"name" text NOT NULL,
	"sort" integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE TABLE "guest_sessions" (
	"id" uuid PRIMARY KEY DEFAULT rms_uuid_v7() NOT NULL,
	"branch_id" uuid NOT NULL,
	"table_id" uuid,
	"token" text NOT NULL,
	"locale" text DEFAULT 'en' NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"ended_at" timestamp (6) with time zone,
	"close_reason" text,
	"created_at" timestamp (6) with time zone DEFAULT now() NOT NULL,
	"last_seen_at" timestamp (6) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "guest_sessions_status_check" CHECK ("guest_sessions"."status" in ('open','closed','expired'))
);
--> statement-breakpoint
CREATE TABLE "restaurant_tables" (
	"id" uuid PRIMARY KEY DEFAULT rms_uuid_v7() NOT NULL,
	"branch_id" uuid NOT NULL,
	"zone_id" uuid,
	"label" text NOT NULL,
	"seats" integer DEFAULT 2 NOT NULL,
	"shape" text DEFAULT 'square' NOT NULL,
	"x" integer DEFAULT 0 NOT NULL,
	"y" integer DEFAULT 0 NOT NULL,
	"status" text DEFAULT 'available' NOT NULL,
	"qr_token" text NOT NULL,
	CONSTRAINT "restaurant_tables_status_check" CHECK ("restaurant_tables"."status" in ('available','occupied','reserved','dirty','blocked'))
);
--> statement-breakpoint
CREATE TABLE "branches" (
	"id" uuid PRIMARY KEY DEFAULT rms_uuid_v7() NOT NULL,
	"org_id" uuid NOT NULL,
	"code" "citext" NOT NULL,
	"name" text NOT NULL,
	"locale" text DEFAULT 'en' NOT NULL,
	"supported_locales" text[] DEFAULT '{}'::text[] NOT NULL,
	"timezone" text DEFAULT 'Asia/Dhaka' NOT NULL,
	"tax_rate" numeric(5, 2) DEFAULT '0' NOT NULL,
	"service_charge_rate" numeric(5, 2) DEFAULT '0' NOT NULL,
	"voice_persona_name" text,
	"voice_persona_avatar_url" text,
	"voice_config" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"voice_config_version" integer DEFAULT 1 NOT NULL,
	"menu_version" bigint DEFAULT 1 NOT NULL,
	"address" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp (6) with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "organizations" (
	"id" uuid PRIMARY KEY DEFAULT rms_uuid_v7() NOT NULL,
	"name" text NOT NULL,
	"slug" "citext" NOT NULL,
	"currency" char(3) DEFAULT 'BDT' NOT NULL,
	"timezone" text DEFAULT 'Asia/Dhaka' NOT NULL,
	"created_at" timestamp (6) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (6) with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "permissions" (
	"id" text PRIMARY KEY NOT NULL,
	"description" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "refresh_tokens" (
	"id" uuid PRIMARY KEY DEFAULT rms_uuid_v7() NOT NULL,
	"staff_id" uuid NOT NULL,
	"token_hash" text NOT NULL,
	"expires_at" timestamp (6) with time zone NOT NULL,
	"revoked_at" timestamp (6) with time zone,
	"created_at" timestamp (6) with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "role_permissions" (
	"role_id" uuid NOT NULL,
	"permission_id" text NOT NULL,
	CONSTRAINT "role_permissions_role_id_permission_id_pk" PRIMARY KEY("role_id","permission_id")
);
--> statement-breakpoint
CREATE TABLE "roles" (
	"id" uuid PRIMARY KEY DEFAULT rms_uuid_v7() NOT NULL,
	"org_id" uuid NOT NULL,
	"key" text NOT NULL,
	"name" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "staff_branch_roles" (
	"staff_id" uuid NOT NULL,
	"branch_id" uuid NOT NULL,
	"role_id" uuid NOT NULL,
	CONSTRAINT "staff_branch_roles_staff_id_branch_id_role_id_pk" PRIMARY KEY("staff_id","branch_id","role_id")
);
--> statement-breakpoint
CREATE TABLE "staff_users" (
	"id" uuid PRIMARY KEY DEFAULT rms_uuid_v7() NOT NULL,
	"org_id" uuid NOT NULL,
	"email" "citext" NOT NULL,
	"phone" text,
	"full_name" text NOT NULL,
	"password_hash" text,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp (6) with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "branch_menu_overrides" (
	"branch_id" uuid NOT NULL,
	"menu_item_id" uuid NOT NULL,
	"price_override" numeric(12, 2),
	"is_available" boolean DEFAULT true NOT NULL,
	"is_hidden" boolean DEFAULT false NOT NULL,
	"available_count" integer,
	"sold_out_at" timestamp (6) with time zone,
	"sold_out_by" uuid,
	"restored_at" timestamp (6) with time zone,
	"reason" text,
	"updated_at" timestamp (6) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "branch_menu_overrides_branch_id_menu_item_id_pk" PRIMARY KEY("branch_id","menu_item_id")
);
--> statement-breakpoint
CREATE TABLE "menu_categories" (
	"id" uuid PRIMARY KEY DEFAULT rms_uuid_v7() NOT NULL,
	"org_id" uuid NOT NULL,
	"parent_id" uuid,
	"name_i18n" jsonb NOT NULL,
	"sort" integer DEFAULT 0 NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL
);
--> statement-breakpoint
CREATE TABLE "menu_item_modifier_groups" (
	"menu_item_id" uuid NOT NULL,
	"group_id" uuid NOT NULL,
	"sort" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "menu_item_modifier_groups_menu_item_id_group_id_pk" PRIMARY KEY("menu_item_id","group_id")
);
--> statement-breakpoint
CREATE TABLE "menu_items" (
	"id" uuid PRIMARY KEY DEFAULT rms_uuid_v7() NOT NULL,
	"org_id" uuid NOT NULL,
	"category_id" uuid NOT NULL,
	"slug" "citext" NOT NULL,
	"name_i18n" jsonb NOT NULL,
	"description_i18n" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"image_url" text,
	"base_price" numeric(12, 2) NOT NULL,
	"dietary_tags" text[] DEFAULT '{}'::text[] NOT NULL,
	"allergens" text[] DEFAULT '{}'::text[] NOT NULL,
	"prep_station" text DEFAULT 'expo' NOT NULL,
	"prep_minutes" integer DEFAULT 10 NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp (6) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "menu_items_base_price_check" CHECK ("menu_items"."base_price" >= 0),
	CONSTRAINT "menu_items_prep_station_check" CHECK ("menu_items"."prep_station" in ('grill','fry','cold','bar','pastry','expo'))
);
--> statement-breakpoint
CREATE TABLE "modifier_groups" (
	"id" uuid PRIMARY KEY DEFAULT rms_uuid_v7() NOT NULL,
	"org_id" uuid NOT NULL,
	"name_i18n" jsonb NOT NULL,
	"min_select" integer DEFAULT 0 NOT NULL,
	"max_select" integer DEFAULT 1 NOT NULL,
	"is_required" boolean DEFAULT false NOT NULL
);
--> statement-breakpoint
CREATE TABLE "modifiers" (
	"id" uuid PRIMARY KEY DEFAULT rms_uuid_v7() NOT NULL,
	"group_id" uuid NOT NULL,
	"name_i18n" jsonb NOT NULL,
	"price_delta" numeric(12, 2) DEFAULT '0' NOT NULL,
	"dietary_tags" text[] DEFAULT '{}'::text[] NOT NULL,
	"allergens" text[] DEFAULT '{}'::text[] NOT NULL,
	"is_available" boolean DEFAULT true NOT NULL,
	"is_default" boolean DEFAULT false NOT NULL,
	"sort" integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE TABLE "branch_inventory" (
	"branch_id" uuid NOT NULL,
	"ingredient_id" uuid NOT NULL,
	"qty_on_hand" numeric(12, 3) DEFAULT '0' NOT NULL,
	"reorder_level" numeric(12, 3) DEFAULT '0' NOT NULL,
	"updated_at" timestamp (6) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "branch_inventory_branch_id_ingredient_id_pk" PRIMARY KEY("branch_id","ingredient_id")
);
--> statement-breakpoint
CREATE TABLE "ingredients" (
	"id" uuid PRIMARY KEY DEFAULT rms_uuid_v7() NOT NULL,
	"org_id" uuid NOT NULL,
	"supplier_id" uuid,
	"name" text NOT NULL,
	"unit" text NOT NULL,
	"cost_per_unit" numeric(12, 4) DEFAULT '0' NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL
);
--> statement-breakpoint
CREATE TABLE "inventory_movements" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"branch_id" uuid NOT NULL,
	"ingredient_id" uuid NOT NULL,
	"delta" numeric(12, 3) NOT NULL,
	"movement_type" text NOT NULL,
	"reference" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"occurred_at" timestamp (6) with time zone DEFAULT now() NOT NULL,
	"staff_id" uuid,
	CONSTRAINT "inventory_movements_type_check" CHECK ("inventory_movements"."movement_type" in ('purchase','sale','waste','adjustment','transfer'))
);
--> statement-breakpoint
CREATE TABLE "purchase_order_items" (
	"id" uuid PRIMARY KEY DEFAULT rms_uuid_v7() NOT NULL,
	"po_id" uuid NOT NULL,
	"ingredient_id" uuid NOT NULL,
	"qty_ordered" numeric(12, 3) NOT NULL,
	"qty_received" numeric(12, 3) DEFAULT '0' NOT NULL,
	"unit_cost" numeric(12, 4) NOT NULL
);
--> statement-breakpoint
CREATE TABLE "purchase_orders" (
	"id" uuid PRIMARY KEY DEFAULT rms_uuid_v7() NOT NULL,
	"branch_id" uuid NOT NULL,
	"supplier_id" uuid NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"total" numeric(12, 2) DEFAULT '0' NOT NULL,
	"created_at" timestamp (6) with time zone DEFAULT now() NOT NULL,
	"received_at" timestamp (6) with time zone,
	CONSTRAINT "purchase_orders_status_check" CHECK ("purchase_orders"."status" in ('draft','sent','received','cancelled'))
);
--> statement-breakpoint
CREATE TABLE "recipe_items" (
	"recipe_id" uuid NOT NULL,
	"ingredient_id" uuid NOT NULL,
	"qty_per_portion" numeric(12, 4) NOT NULL,
	CONSTRAINT "recipe_items_recipe_id_ingredient_id_pk" PRIMARY KEY("recipe_id","ingredient_id"),
	CONSTRAINT "recipe_items_qty_check" CHECK ("recipe_items"."qty_per_portion" > 0)
);
--> statement-breakpoint
CREATE TABLE "recipes" (
	"id" uuid PRIMARY KEY DEFAULT rms_uuid_v7() NOT NULL,
	"org_id" uuid NOT NULL,
	"menu_item_id" uuid NOT NULL,
	"yield_portions" integer DEFAULT 1 NOT NULL,
	"is_current" boolean DEFAULT true NOT NULL
);
--> statement-breakpoint
CREATE TABLE "suppliers" (
	"id" uuid PRIMARY KEY DEFAULT rms_uuid_v7() NOT NULL,
	"org_id" uuid NOT NULL,
	"name" text NOT NULL,
	"contact" jsonb DEFAULT '{}'::jsonb NOT NULL
);
--> statement-breakpoint
CREATE TABLE "human_help_requests" (
	"id" uuid PRIMARY KEY DEFAULT rms_uuid_v7() NOT NULL,
	"branch_id" uuid NOT NULL,
	"table_id" uuid NOT NULL,
	"order_id" uuid,
	"voice_session_id" uuid,
	"source" text DEFAULT 'guest' NOT NULL,
	"priority" text DEFAULT 'normal' NOT NULL,
	"reason" text,
	"status" text DEFAULT 'requested' NOT NULL,
	"requested_at" timestamp (6) with time zone DEFAULT now() NOT NULL,
	"acknowledged_by" uuid,
	"acknowledged_at" timestamp (6) with time zone,
	"resolved_at" timestamp (6) with time zone,
	CONSTRAINT "human_help_requests_status_check" CHECK ("human_help_requests"."status" in ('requested','acknowledged','resolved')),
	CONSTRAINT "human_help_requests_source_check" CHECK ("human_help_requests"."source" in ('guest','voice','staff','kiosk')),
	CONSTRAINT "human_help_requests_priority_check" CHECK ("human_help_requests"."priority" in ('low','normal','urgent'))
);
--> statement-breakpoint
CREATE TABLE "loyalty_transactions" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"account_id" uuid NOT NULL,
	"delta" integer NOT NULL,
	"reason" text NOT NULL,
	"order_id" uuid,
	"created_at" timestamp (6) with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "manager_approvals" (
	"id" uuid PRIMARY KEY DEFAULT rms_uuid_v7() NOT NULL,
	"branch_id" uuid NOT NULL,
	"order_id" uuid NOT NULL,
	"requested_by" uuid NOT NULL,
	"approved_by" uuid,
	"action" text NOT NULL,
	"payload" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"created_at" timestamp (6) with time zone DEFAULT now() NOT NULL,
	"decided_at" timestamp (6) with time zone,
	CONSTRAINT "manager_approvals_action_check" CHECK ("manager_approvals"."action" in ('void_item','comp_item','void_order','discount','reprint')),
	CONSTRAINT "manager_approvals_status_check" CHECK ("manager_approvals"."status" in ('pending','approved','rejected'))
);
--> statement-breakpoint
CREATE TABLE "order_events" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"order_id" uuid NOT NULL,
	"event_type" text NOT NULL,
	"actor_type" text NOT NULL,
	"actor_id" text,
	"payload" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"occurred_at" timestamp (6) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "order_events_actor_type_check" CHECK ("order_events"."actor_type" in ('guest','staff','system','voice_agent'))
);
--> statement-breakpoint
CREATE TABLE "order_item_modifiers" (
	"order_item_id" uuid NOT NULL,
	"modifier_id" uuid NOT NULL,
	"name_snapshot" text NOT NULL,
	"price_delta_snapshot" numeric(12, 2) DEFAULT '0' NOT NULL,
	CONSTRAINT "order_item_modifiers_order_item_id_modifier_id_pk" PRIMARY KEY("order_item_id","modifier_id")
);
--> statement-breakpoint
CREATE TABLE "order_items" (
	"id" uuid PRIMARY KEY DEFAULT rms_uuid_v7() NOT NULL,
	"order_id" uuid NOT NULL,
	"menu_item_id" uuid NOT NULL,
	"line_no" integer NOT NULL,
	"name_snapshot" text NOT NULL,
	"unit_price_snapshot" numeric(12, 2) NOT NULL,
	"qty" integer NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"station" text DEFAULT 'expo' NOT NULL,
	"notes" text,
	"allergy_callout" text,
	"allergen_snapshot" text[] DEFAULT '{}'::text[] NOT NULL,
	"void_reason" text,
	"created_at" timestamp (6) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "order_items_qty_check" CHECK ("order_items"."qty" > 0),
	CONSTRAINT "order_items_status_check" CHECK ("order_items"."status" in ('pending','fired','preparing','ready','served','voided'))
);
--> statement-breakpoint
CREATE TABLE "orders" (
	"id" uuid PRIMARY KEY DEFAULT rms_uuid_v7() NOT NULL,
	"branch_id" uuid NOT NULL,
	"table_id" uuid,
	"guest_session_id" uuid,
	"guest_id" uuid,
	"order_no" text NOT NULL,
	"business_date" date DEFAULT CURRENT_DATE NOT NULL,
	"channel" text NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"subtotal" numeric(12, 2) DEFAULT '0' NOT NULL,
	"tax_amount" numeric(12, 2) DEFAULT '0' NOT NULL,
	"service_charge" numeric(12, 2) DEFAULT '0' NOT NULL,
	"discount_amount" numeric(12, 2) DEFAULT '0' NOT NULL,
	"total" numeric(12, 2) DEFAULT '0' NOT NULL,
	"currency" char(3) DEFAULT 'BDT' NOT NULL,
	"allergy_flags" text[] DEFAULT '{}'::text[] NOT NULL,
	"server_staff_id" uuid,
	"placed_at" timestamp (6) with time zone,
	"fired_at" timestamp (6) with time zone,
	"closed_at" timestamp (6) with time zone,
	"created_at" timestamp (6) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "orders_channel_check" CHECK ("orders"."channel" in ('qr','waiter','voice')),
	CONSTRAINT "orders_status_check" CHECK ("orders"."status" in ('draft','placed','fired','partially_ready','ready','served','closed','voided','unpaid')),
	CONSTRAINT "orders_total_check" CHECK ("orders"."total" >= 0)
);
--> statement-breakpoint
CREATE TABLE "reviews" (
	"id" uuid PRIMARY KEY DEFAULT rms_uuid_v7() NOT NULL,
	"branch_id" uuid NOT NULL,
	"order_id" uuid,
	"guest_id" uuid,
	"rating" integer NOT NULL,
	"comment" text,
	"channel" text DEFAULT 'in_app' NOT NULL,
	"status" text DEFAULT 'new' NOT NULL,
	"recovery_note" text,
	"created_at" timestamp (6) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (6) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "reviews_rating_check" CHECK ("reviews"."rating" between 1 and 5),
	CONSTRAINT "reviews_channel_check" CHECK ("reviews"."channel" in ('in_app','google','yelp','tripadvisor')),
	CONSTRAINT "reviews_status_check" CHECK ("reviews"."status" in ('new','replied','recovered','closed'))
);
--> statement-breakpoint
CREATE TABLE "bill_splits" (
	"id" uuid PRIMARY KEY DEFAULT rms_uuid_v7() NOT NULL,
	"order_id" uuid NOT NULL,
	"label" text NOT NULL,
	"share_amount" numeric(12, 2) NOT NULL,
	"payment_id" uuid,
	"status" text DEFAULT 'pending' NOT NULL,
	CONSTRAINT "bill_splits_amount_check" CHECK ("bill_splits"."share_amount" > 0),
	CONSTRAINT "bill_splits_status_check" CHECK ("bill_splits"."status" in ('pending','paid','failed'))
);
--> statement-breakpoint
CREATE TABLE "branch_payment_methods" (
	"id" uuid PRIMARY KEY DEFAULT rms_uuid_v7() NOT NULL,
	"branch_id" uuid NOT NULL,
	"label" text NOT NULL,
	"account_name" text,
	"account_number" text,
	"note" text,
	"qr_image" text NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"sort" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp (6) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (6) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "branch_payment_methods_qr_size_check" CHECK (length("branch_payment_methods"."qr_image") <= 131072)
);
--> statement-breakpoint
CREATE TABLE "payments" (
	"id" uuid PRIMARY KEY DEFAULT rms_uuid_v7() NOT NULL,
	"order_id" uuid NOT NULL,
	"branch_id" uuid NOT NULL,
	"provider" text NOT NULL,
	"provider_ref" text,
	"method" text NOT NULL,
	"amount" numeric(12, 2) NOT NULL,
	"tip_amount" numeric(12, 2) DEFAULT '0' NOT NULL,
	"currency" char(3) DEFAULT 'BDT' NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"receipt_url" text,
	"customer_reference" text,
	"claimed_at" timestamp (6) with time zone,
	"decided_by" uuid,
	"decision_note" text,
	"captured_at" timestamp (6) with time zone,
	"created_at" timestamp (6) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "payments_method_check" CHECK ("payments"."method" in ('card','upi_qr','wallet','cash')),
	CONSTRAINT "payments_status_check" CHECK ("payments"."status" in ('pending','authorized','captured','failed','refunded')),
	CONSTRAINT "payments_amount_check" CHECK ("payments"."amount" >= 0),
	CONSTRAINT "payments_tip_check" CHECK ("payments"."tip_amount" >= 0)
);
--> statement-breakpoint
CREATE TABLE "webhook_events" (
	"provider" text NOT NULL,
	"event_id" text NOT NULL,
	"payload" jsonb NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"last_error" text,
	"received_at" timestamp (6) with time zone DEFAULT now() NOT NULL,
	"processed_at" timestamp (6) with time zone,
	CONSTRAINT "webhook_events_provider_event_id_pk" PRIMARY KEY("provider","event_id"),
	CONSTRAINT "webhook_events_status_check" CHECK ("webhook_events"."status" in ('pending','processed','failed'))
);
--> statement-breakpoint
CREATE TABLE "schedules" (
	"id" uuid PRIMARY KEY DEFAULT rms_uuid_v7() NOT NULL,
	"branch_id" uuid NOT NULL,
	"staff_id" uuid NOT NULL,
	"work_date" date NOT NULL,
	"start_at" time(6) NOT NULL,
	"end_at" time(6) NOT NULL,
	"role_id" uuid
);
--> statement-breakpoint
CREATE TABLE "shifts" (
	"id" uuid PRIMARY KEY DEFAULT rms_uuid_v7() NOT NULL,
	"branch_id" uuid NOT NULL,
	"staff_id" uuid NOT NULL,
	"opened_at" timestamp (6) with time zone DEFAULT now() NOT NULL,
	"closed_at" timestamp (6) with time zone,
	"opening_float" numeric(12, 2) DEFAULT '0' NOT NULL,
	"counted_cash" numeric(12, 2),
	"expected_cash" numeric(12, 2),
	"cash_variance" numeric(12, 2),
	"status" text DEFAULT 'open' NOT NULL,
	CONSTRAINT "shifts_status_check" CHECK ("shifts"."status" in ('open','closed'))
);
--> statement-breakpoint
CREATE TABLE "time_entries" (
	"id" uuid PRIMARY KEY DEFAULT rms_uuid_v7() NOT NULL,
	"staff_id" uuid NOT NULL,
	"branch_id" uuid NOT NULL,
	"clock_in" timestamp (6) with time zone NOT NULL,
	"clock_out" timestamp (6) with time zone
);
--> statement-breakpoint
CREATE TABLE "tip_pool_entries" (
	"id" uuid PRIMARY KEY DEFAULT rms_uuid_v7() NOT NULL,
	"shift_id" uuid NOT NULL,
	"staff_id" uuid NOT NULL,
	"amount" numeric(12, 2) NOT NULL,
	CONSTRAINT "tip_pool_entries_amount_check" CHECK ("tip_pool_entries"."amount" >= 0)
);
--> statement-breakpoint
CREATE TABLE "voice_sessions" (
	"id" uuid PRIMARY KEY DEFAULT rms_uuid_v7() NOT NULL,
	"branch_id" uuid NOT NULL,
	"table_id" uuid,
	"guest_session_id" uuid,
	"locale" text NOT NULL,
	"persona_name" text,
	"llm_model" text,
	"outcome" text,
	"drop_off_stage" text,
	"handoff_reason" text,
	"turn_count" integer DEFAULT 0 NOT NULL,
	"stt_confidence_avg" numeric(4, 3),
	"first_audio_ms" integer,
	"total_latency_ms" integer,
	"orders_placed" integer DEFAULT 0 NOT NULL,
	"cart_value" numeric(12, 2) DEFAULT '0' NOT NULL,
	"started_at" timestamp (6) with time zone DEFAULT now() NOT NULL,
	"ended_at" timestamp (6) with time zone,
	"consent_recording" boolean DEFAULT false NOT NULL,
	CONSTRAINT "voice_sessions_outcome_check" CHECK ("voice_sessions"."outcome" in ('converted','abandoned','handoff','error')),
	CONSTRAINT "voice_sessions_locale_check" CHECK ("voice_sessions"."locale" in ('en','bn'))
);
--> statement-breakpoint
CREATE TABLE "voice_turns" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"session_id" uuid NOT NULL,
	"turn_idx" integer NOT NULL,
	"role" text NOT NULL,
	"text" text NOT NULL,
	"intent" text,
	"tool_calls" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"tool_call_count" integer DEFAULT 0 NOT NULL,
	"stt_confidence" numeric(4, 3),
	"first_audio_ms" integer,
	"latency_ms" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"error_code" text,
	"occurred_at" timestamp (6) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "voice_turns_role_check" CHECK ("voice_turns"."role" in ('guest','agent'))
);
--> statement-breakpoint
CREATE TABLE "print_jobs" (
	"id" uuid PRIMARY KEY DEFAULT rms_uuid_v7() NOT NULL,
	"branch_id" uuid NOT NULL,
	"order_id" uuid,
	"kind" text NOT NULL,
	"station" text,
	"status" text DEFAULT 'queued' NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"printer_target" text,
	"payload_hash" text,
	"requested_by" uuid,
	"error" text,
	"created_at" timestamp (6) with time zone DEFAULT now() NOT NULL,
	"printed_at" timestamp (6) with time zone,
	CONSTRAINT "print_jobs_kind_check" CHECK ("print_jobs"."kind" in ('kot_new','kot_add','kot_reprint','receipt')),
	CONSTRAINT "print_jobs_status_check" CHECK ("print_jobs"."status" in ('queued','printing','printed','partial','failed','skipped'))
);
--> statement-breakpoint
CREATE TABLE "audit_logs" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"branch_id" uuid,
	"actor_id" uuid,
	"actor_role" text,
	"action" text NOT NULL,
	"entity" text NOT NULL,
	"entity_id" text,
	"before" jsonb,
	"after" jsonb,
	"ip" "inet",
	"request_id" text,
	"trace_id" text,
	"occurred_at" timestamp (6) with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "org_settings" (
	"org_id" uuid NOT NULL,
	"key" text NOT NULL,
	"value" jsonb NOT NULL,
	"updated_at" timestamp (6) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "org_settings_org_id_key_pk" PRIMARY KEY("org_id","key")
);
--> statement-breakpoint
CREATE TABLE "outbox_events" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"branch_id" uuid,
	"aggregate_type" text NOT NULL,
	"aggregate_id" text NOT NULL,
	"event_type" text NOT NULL,
	"payload" jsonb NOT NULL,
	"traceparent" text,
	"occurred_at" timestamp (6) with time zone DEFAULT now() NOT NULL,
	"published_at" timestamp (6) with time zone
);
--> statement-breakpoint
ALTER TABLE "cart_drafts" ADD CONSTRAINT "cart_drafts_branch_id_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."branches"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cart_drafts" ADD CONSTRAINT "cart_drafts_guest_session_id_guest_sessions_id_fk" FOREIGN KEY ("guest_session_id") REFERENCES "public"."guest_sessions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cart_drafts" ADD CONSTRAINT "cart_drafts_table_id_restaurant_tables_id_fk" FOREIGN KEY ("table_id") REFERENCES "public"."restaurant_tables"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cart_item_modifiers" ADD CONSTRAINT "cart_item_modifiers_cart_item_id_cart_items_id_fk" FOREIGN KEY ("cart_item_id") REFERENCES "public"."cart_items"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cart_item_modifiers" ADD CONSTRAINT "cart_item_modifiers_modifier_id_modifiers_id_fk" FOREIGN KEY ("modifier_id") REFERENCES "public"."modifiers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cart_items" ADD CONSTRAINT "cart_items_cart_id_cart_drafts_id_fk" FOREIGN KEY ("cart_id") REFERENCES "public"."cart_drafts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cart_items" ADD CONSTRAINT "cart_items_branch_id_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."branches"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cart_items" ADD CONSTRAINT "cart_items_menu_item_id_menu_items_id_fk" FOREIGN KEY ("menu_item_id") REFERENCES "public"."menu_items"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "guests" ADD CONSTRAINT "guests_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "loyalty_accounts" ADD CONSTRAINT "loyalty_accounts_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "loyalty_accounts" ADD CONSTRAINT "loyalty_accounts_guest_id_guests_id_fk" FOREIGN KEY ("guest_id") REFERENCES "public"."guests"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reservations" ADD CONSTRAINT "reservations_branch_id_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."branches"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reservations" ADD CONSTRAINT "reservations_guest_id_guests_id_fk" FOREIGN KEY ("guest_id") REFERENCES "public"."guests"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reservations" ADD CONSTRAINT "reservations_table_id_restaurant_tables_id_fk" FOREIGN KEY ("table_id") REFERENCES "public"."restaurant_tables"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "floor_zones" ADD CONSTRAINT "floor_zones_branch_id_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."branches"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "guest_sessions" ADD CONSTRAINT "guest_sessions_branch_id_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."branches"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "guest_sessions" ADD CONSTRAINT "guest_sessions_table_id_restaurant_tables_id_fk" FOREIGN KEY ("table_id") REFERENCES "public"."restaurant_tables"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "restaurant_tables" ADD CONSTRAINT "restaurant_tables_branch_id_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."branches"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "restaurant_tables" ADD CONSTRAINT "restaurant_tables_zone_id_floor_zones_id_fk" FOREIGN KEY ("zone_id") REFERENCES "public"."floor_zones"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "branches" ADD CONSTRAINT "branches_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "refresh_tokens" ADD CONSTRAINT "refresh_tokens_staff_id_staff_users_id_fk" FOREIGN KEY ("staff_id") REFERENCES "public"."staff_users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "role_permissions" ADD CONSTRAINT "role_permissions_role_id_roles_id_fk" FOREIGN KEY ("role_id") REFERENCES "public"."roles"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "role_permissions" ADD CONSTRAINT "role_permissions_permission_id_permissions_id_fk" FOREIGN KEY ("permission_id") REFERENCES "public"."permissions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "roles" ADD CONSTRAINT "roles_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "staff_branch_roles" ADD CONSTRAINT "staff_branch_roles_staff_id_staff_users_id_fk" FOREIGN KEY ("staff_id") REFERENCES "public"."staff_users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "staff_branch_roles" ADD CONSTRAINT "staff_branch_roles_branch_id_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."branches"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "staff_branch_roles" ADD CONSTRAINT "staff_branch_roles_role_id_roles_id_fk" FOREIGN KEY ("role_id") REFERENCES "public"."roles"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "staff_users" ADD CONSTRAINT "staff_users_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "branch_menu_overrides" ADD CONSTRAINT "branch_menu_overrides_branch_id_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."branches"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "branch_menu_overrides" ADD CONSTRAINT "branch_menu_overrides_menu_item_id_menu_items_id_fk" FOREIGN KEY ("menu_item_id") REFERENCES "public"."menu_items"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "branch_menu_overrides" ADD CONSTRAINT "branch_menu_overrides_sold_out_by_staff_users_id_fk" FOREIGN KEY ("sold_out_by") REFERENCES "public"."staff_users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "menu_categories" ADD CONSTRAINT "menu_categories_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "menu_categories" ADD CONSTRAINT "menu_categories_parent_id_menu_categories_id_fk" FOREIGN KEY ("parent_id") REFERENCES "public"."menu_categories"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "menu_item_modifier_groups" ADD CONSTRAINT "menu_item_modifier_groups_menu_item_id_menu_items_id_fk" FOREIGN KEY ("menu_item_id") REFERENCES "public"."menu_items"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "menu_item_modifier_groups" ADD CONSTRAINT "menu_item_modifier_groups_group_id_modifier_groups_id_fk" FOREIGN KEY ("group_id") REFERENCES "public"."modifier_groups"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "menu_items" ADD CONSTRAINT "menu_items_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "menu_items" ADD CONSTRAINT "menu_items_category_id_menu_categories_id_fk" FOREIGN KEY ("category_id") REFERENCES "public"."menu_categories"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "modifier_groups" ADD CONSTRAINT "modifier_groups_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "modifiers" ADD CONSTRAINT "modifiers_group_id_modifier_groups_id_fk" FOREIGN KEY ("group_id") REFERENCES "public"."modifier_groups"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "branch_inventory" ADD CONSTRAINT "branch_inventory_branch_id_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."branches"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "branch_inventory" ADD CONSTRAINT "branch_inventory_ingredient_id_ingredients_id_fk" FOREIGN KEY ("ingredient_id") REFERENCES "public"."ingredients"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ingredients" ADD CONSTRAINT "ingredients_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ingredients" ADD CONSTRAINT "ingredients_supplier_id_suppliers_id_fk" FOREIGN KEY ("supplier_id") REFERENCES "public"."suppliers"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inventory_movements" ADD CONSTRAINT "inventory_movements_branch_id_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."branches"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inventory_movements" ADD CONSTRAINT "inventory_movements_ingredient_id_ingredients_id_fk" FOREIGN KEY ("ingredient_id") REFERENCES "public"."ingredients"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inventory_movements" ADD CONSTRAINT "inventory_movements_staff_id_staff_users_id_fk" FOREIGN KEY ("staff_id") REFERENCES "public"."staff_users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "purchase_order_items" ADD CONSTRAINT "purchase_order_items_po_id_purchase_orders_id_fk" FOREIGN KEY ("po_id") REFERENCES "public"."purchase_orders"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "purchase_order_items" ADD CONSTRAINT "purchase_order_items_ingredient_id_ingredients_id_fk" FOREIGN KEY ("ingredient_id") REFERENCES "public"."ingredients"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "purchase_orders" ADD CONSTRAINT "purchase_orders_branch_id_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."branches"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "purchase_orders" ADD CONSTRAINT "purchase_orders_supplier_id_suppliers_id_fk" FOREIGN KEY ("supplier_id") REFERENCES "public"."suppliers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "recipe_items" ADD CONSTRAINT "recipe_items_recipe_id_recipes_id_fk" FOREIGN KEY ("recipe_id") REFERENCES "public"."recipes"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "recipe_items" ADD CONSTRAINT "recipe_items_ingredient_id_ingredients_id_fk" FOREIGN KEY ("ingredient_id") REFERENCES "public"."ingredients"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "recipes" ADD CONSTRAINT "recipes_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "recipes" ADD CONSTRAINT "recipes_menu_item_id_menu_items_id_fk" FOREIGN KEY ("menu_item_id") REFERENCES "public"."menu_items"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "suppliers" ADD CONSTRAINT "suppliers_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "human_help_requests" ADD CONSTRAINT "human_help_requests_branch_id_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."branches"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "human_help_requests" ADD CONSTRAINT "human_help_requests_table_id_restaurant_tables_id_fk" FOREIGN KEY ("table_id") REFERENCES "public"."restaurant_tables"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "human_help_requests" ADD CONSTRAINT "human_help_requests_order_id_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."orders"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "human_help_requests" ADD CONSTRAINT "human_help_requests_acknowledged_by_staff_users_id_fk" FOREIGN KEY ("acknowledged_by") REFERENCES "public"."staff_users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "loyalty_transactions" ADD CONSTRAINT "loyalty_transactions_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "loyalty_transactions" ADD CONSTRAINT "loyalty_transactions_order_id_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."orders"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "loyalty_transactions" ADD CONSTRAINT "fk_loyalty_transactions_account" FOREIGN KEY ("org_id","account_id") REFERENCES "public"."loyalty_accounts"("org_id","guest_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "manager_approvals" ADD CONSTRAINT "manager_approvals_branch_id_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."branches"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "manager_approvals" ADD CONSTRAINT "manager_approvals_order_id_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."orders"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "manager_approvals" ADD CONSTRAINT "manager_approvals_requested_by_staff_users_id_fk" FOREIGN KEY ("requested_by") REFERENCES "public"."staff_users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "manager_approvals" ADD CONSTRAINT "manager_approvals_approved_by_staff_users_id_fk" FOREIGN KEY ("approved_by") REFERENCES "public"."staff_users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_events" ADD CONSTRAINT "order_events_order_id_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."orders"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_item_modifiers" ADD CONSTRAINT "order_item_modifiers_order_item_id_order_items_id_fk" FOREIGN KEY ("order_item_id") REFERENCES "public"."order_items"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_item_modifiers" ADD CONSTRAINT "order_item_modifiers_modifier_id_modifiers_id_fk" FOREIGN KEY ("modifier_id") REFERENCES "public"."modifiers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_items" ADD CONSTRAINT "order_items_order_id_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."orders"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_items" ADD CONSTRAINT "order_items_menu_item_id_menu_items_id_fk" FOREIGN KEY ("menu_item_id") REFERENCES "public"."menu_items"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_branch_id_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."branches"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_table_id_restaurant_tables_id_fk" FOREIGN KEY ("table_id") REFERENCES "public"."restaurant_tables"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_guest_session_id_guest_sessions_id_fk" FOREIGN KEY ("guest_session_id") REFERENCES "public"."guest_sessions"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_guest_id_guests_id_fk" FOREIGN KEY ("guest_id") REFERENCES "public"."guests"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_server_staff_id_staff_users_id_fk" FOREIGN KEY ("server_staff_id") REFERENCES "public"."staff_users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reviews" ADD CONSTRAINT "reviews_branch_id_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."branches"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reviews" ADD CONSTRAINT "reviews_order_id_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."orders"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reviews" ADD CONSTRAINT "reviews_guest_id_guests_id_fk" FOREIGN KEY ("guest_id") REFERENCES "public"."guests"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bill_splits" ADD CONSTRAINT "bill_splits_order_id_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."orders"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bill_splits" ADD CONSTRAINT "bill_splits_payment_id_payments_id_fk" FOREIGN KEY ("payment_id") REFERENCES "public"."payments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "branch_payment_methods" ADD CONSTRAINT "branch_payment_methods_branch_id_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."branches"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_order_id_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."orders"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_branch_id_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."branches"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_decided_by_staff_users_id_fk" FOREIGN KEY ("decided_by") REFERENCES "public"."staff_users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "schedules" ADD CONSTRAINT "schedules_branch_id_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."branches"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "schedules" ADD CONSTRAINT "schedules_staff_id_staff_users_id_fk" FOREIGN KEY ("staff_id") REFERENCES "public"."staff_users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "schedules" ADD CONSTRAINT "schedules_role_id_roles_id_fk" FOREIGN KEY ("role_id") REFERENCES "public"."roles"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shifts" ADD CONSTRAINT "shifts_branch_id_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."branches"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shifts" ADD CONSTRAINT "shifts_staff_id_staff_users_id_fk" FOREIGN KEY ("staff_id") REFERENCES "public"."staff_users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "time_entries" ADD CONSTRAINT "time_entries_staff_id_staff_users_id_fk" FOREIGN KEY ("staff_id") REFERENCES "public"."staff_users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "time_entries" ADD CONSTRAINT "time_entries_branch_id_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."branches"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tip_pool_entries" ADD CONSTRAINT "tip_pool_entries_shift_id_shifts_id_fk" FOREIGN KEY ("shift_id") REFERENCES "public"."shifts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tip_pool_entries" ADD CONSTRAINT "tip_pool_entries_staff_id_staff_users_id_fk" FOREIGN KEY ("staff_id") REFERENCES "public"."staff_users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "voice_sessions" ADD CONSTRAINT "voice_sessions_branch_id_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."branches"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "voice_sessions" ADD CONSTRAINT "voice_sessions_table_id_restaurant_tables_id_fk" FOREIGN KEY ("table_id") REFERENCES "public"."restaurant_tables"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "voice_sessions" ADD CONSTRAINT "voice_sessions_guest_session_id_guest_sessions_id_fk" FOREIGN KEY ("guest_session_id") REFERENCES "public"."guest_sessions"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "voice_turns" ADD CONSTRAINT "voice_turns_session_id_voice_sessions_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."voice_sessions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "print_jobs" ADD CONSTRAINT "print_jobs_branch_id_branches_id_fk" FOREIGN KEY ("branch_id") REFERENCES "public"."branches"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "print_jobs" ADD CONSTRAINT "print_jobs_order_id_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."orders"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "print_jobs" ADD CONSTRAINT "print_jobs_requested_by_staff_users_id_fk" FOREIGN KEY ("requested_by") REFERENCES "public"."staff_users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "audit_logs" ADD CONSTRAINT "audit_logs_actor_id_staff_users_id_fk" FOREIGN KEY ("actor_id") REFERENCES "public"."staff_users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "org_settings" ADD CONSTRAINT "org_settings_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "idx_cart_drafts_session" ON "cart_drafts" USING btree ("guest_session_id");--> statement-breakpoint
CREATE INDEX "idx_cart_drafts_branch_status" ON "cart_drafts" USING btree ("branch_id","status");--> statement-breakpoint
CREATE UNIQUE INDEX "idx_cart_items_cart_line" ON "cart_items" USING btree ("cart_id","line_no");--> statement-breakpoint
CREATE INDEX "idx_cart_items_cart_status" ON "cart_items" USING btree ("cart_id","status");--> statement-breakpoint
CREATE UNIQUE INDEX "idx_guests_org_email" ON "guests" USING btree ("org_id","email");--> statement-breakpoint
CREATE UNIQUE INDEX "idx_guests_org_phone" ON "guests" USING btree ("org_id","phone");--> statement-breakpoint
CREATE INDEX "idx_guests_org_segment" ON "guests" USING btree ("org_id","segment");--> statement-breakpoint
CREATE UNIQUE INDEX "idx_reservations_table_slot" ON "reservations" USING btree ("branch_id","table_id","slot") WHERE "reservations"."status" in ('pending','confirmed') and "reservations"."table_id" is not null;--> statement-breakpoint
CREATE INDEX "idx_reservations_branch_slot" ON "reservations" USING btree ("branch_id","slot");--> statement-breakpoint
CREATE UNIQUE INDEX "idx_guest_sessions_token" ON "guest_sessions" USING btree ("token");--> statement-breakpoint
CREATE INDEX "idx_guest_sessions_branch_table_status" ON "guest_sessions" USING btree ("branch_id","table_id","status");--> statement-breakpoint
CREATE UNIQUE INDEX "idx_restaurant_tables_branch_label" ON "restaurant_tables" USING btree ("branch_id","label");--> statement-breakpoint
CREATE UNIQUE INDEX "idx_restaurant_tables_qr_token" ON "restaurant_tables" USING btree ("qr_token");--> statement-breakpoint
CREATE UNIQUE INDEX "idx_branches_org_code" ON "branches" USING btree ("org_id","code");--> statement-breakpoint
CREATE UNIQUE INDEX "idx_organizations_slug" ON "organizations" USING btree ("slug");--> statement-breakpoint
CREATE UNIQUE INDEX "idx_roles_org_key" ON "roles" USING btree ("org_id","key");--> statement-breakpoint
CREATE UNIQUE INDEX "idx_staff_users_email" ON "staff_users" USING btree ("email");--> statement-breakpoint
CREATE INDEX "idx_branch_menu_overrides_unavailable" ON "branch_menu_overrides" USING btree ("branch_id") WHERE "branch_menu_overrides"."is_available" = false;--> statement-breakpoint
CREATE UNIQUE INDEX "idx_menu_items_org_slug" ON "menu_items" USING btree ("org_id","slug");--> statement-breakpoint
CREATE INDEX "idx_menu_items_category" ON "menu_items" USING btree ("category_id");--> statement-breakpoint
CREATE INDEX "idx_inv_mov_branch_ing" ON "inventory_movements" USING btree ("branch_id","ingredient_id","occurred_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "idx_inv_mov_at" ON "inventory_movements" USING brin ("occurred_at");--> statement-breakpoint
CREATE UNIQUE INDEX "idx_recipes_current_item" ON "recipes" USING btree ("menu_item_id") WHERE "recipes"."is_current";--> statement-breakpoint
CREATE INDEX "idx_human_help_branch_status" ON "human_help_requests" USING btree ("branch_id","status","requested_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "idx_loyalty_transactions_account" ON "loyalty_transactions" USING btree ("org_id","account_id");--> statement-breakpoint
CREATE INDEX "idx_manager_approvals_branch_status" ON "manager_approvals" USING btree ("branch_id","status");--> statement-breakpoint
CREATE INDEX "idx_order_events_order" ON "order_events" USING btree ("order_id");--> statement-breakpoint
CREATE INDEX "idx_order_events_at" ON "order_events" USING brin ("occurred_at");--> statement-breakpoint
CREATE UNIQUE INDEX "idx_order_items_order_line" ON "order_items" USING btree ("order_id","line_no");--> statement-breakpoint
CREATE INDEX "idx_order_items_routing" ON "order_items" USING btree ("order_id","station","status");--> statement-breakpoint
CREATE UNIQUE INDEX "idx_orders_business_day" ON "orders" USING btree ("branch_id","business_date","order_no");--> statement-breakpoint
CREATE INDEX "idx_orders_branch_status" ON "orders" USING btree ("branch_id","status") WHERE "orders"."status" not in ('closed','voided');--> statement-breakpoint
CREATE UNIQUE INDEX "idx_reviews_order" ON "reviews" USING btree ("order_id") WHERE "reviews"."order_id" is not null;--> statement-breakpoint
CREATE INDEX "idx_reviews_branch_created" ON "reviews" USING btree ("branch_id","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "idx_bill_splits_order" ON "bill_splits" USING btree ("order_id");--> statement-breakpoint
CREATE INDEX "idx_branch_payment_methods_branch" ON "branch_payment_methods" USING btree ("branch_id","sort");--> statement-breakpoint
CREATE UNIQUE INDEX "idx_payments_provider_ref" ON "payments" USING btree ("provider","provider_ref");--> statement-breakpoint
CREATE INDEX "idx_payments_order" ON "payments" USING btree ("order_id");--> statement-breakpoint
CREATE INDEX "idx_payments_branch_status" ON "payments" USING btree ("branch_id","status");--> statement-breakpoint
CREATE INDEX "idx_webhook_events_status" ON "webhook_events" USING btree ("status","received_at");--> statement-breakpoint
CREATE UNIQUE INDEX "idx_schedules_branch_staff_date" ON "schedules" USING btree ("branch_id","staff_id","work_date");--> statement-breakpoint
CREATE INDEX "idx_voice_sessions_branch_started" ON "voice_sessions" USING btree ("branch_id","started_at" DESC NULLS LAST);--> statement-breakpoint
CREATE UNIQUE INDEX "idx_voice_turns_session_turn" ON "voice_turns" USING btree ("session_id","turn_idx");--> statement-breakpoint
CREATE INDEX "idx_print_jobs_branch_created" ON "print_jobs" USING btree ("branch_id","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "idx_print_jobs_status_created" ON "print_jobs" USING btree ("status","created_at");--> statement-breakpoint
CREATE INDEX "idx_audit_entity" ON "audit_logs" USING btree ("org_id","entity","entity_id");--> statement-breakpoint
CREATE INDEX "idx_audit_at" ON "audit_logs" USING brin ("occurred_at");--> statement-breakpoint
CREATE INDEX "idx_outbox_pending" ON "outbox_events" USING btree ("id") WHERE "outbox_events"."published_at" is null;--> statement-breakpoint
CREATE INDEX "idx_outbox_occurred" ON "outbox_events" USING btree ("occurred_at");