-- SCR-17: typed org settings behind /a/settings/{key}.
CREATE TABLE "org_settings" (
    "org_id" uuid NOT NULL REFERENCES "organizations"("id") ON DELETE CASCADE,
    "key" text NOT NULL,
    "value" jsonb NOT NULL,
    "updated_at" timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY ("org_id", "key")
);

ALTER TABLE "org_settings" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "org_settings_tenant_scope" ON "org_settings"
    USING ("org_id" = rms_current_org_id())
    WITH CHECK ("org_id" = rms_current_org_id());
