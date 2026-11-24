import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { citext, createdAt, currency, rate, timestamptz, uuidPk } from './_helpers.js';

/**
 * Tenancy, identity and RBAC.
 * MGT-10: one organization owns many branches; catalog rows carry org_id.
 * ADR-004: RLS policies are defined in SQL migrations, not here.
 */
export const organizations = pgTable(
  'organizations',
  {
    id: uuidPk(),
    name: text('name').notNull(),
    slug: citext('slug').notNull(),
    currency: currency().notNull().default('BDT'),
    timezone: text('timezone').notNull().default('Asia/Dhaka'),
    createdAt: timestamptz('created_at').notNull().defaultNow(),
    updatedAt: timestamptz('updated_at').notNull().defaultNow(),
  },
  (t) => [uniqueIndex('idx_organizations_slug').on(t.slug)],
);

export const branches = pgTable(
  'branches',
  {
    id: uuidPk(),
    orgId: uuid('org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    code: citext('code').notNull(),
    name: text('name').notNull(),
    locale: text('locale').notNull().default('en'),
    supportedLocales: text('supported_locales')
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    timezone: text('timezone').notNull().default('Asia/Dhaka'),
    taxRate: rate('tax_rate').notNull().default('0'),
    serviceChargeRate: rate('service_charge_rate').notNull().default('0'),
    voicePersonaName: text('voice_persona_name'),
    voicePersonaAvatarUrl: text('voice_persona_avatar_url'),
    voiceConfig: jsonb('voice_config').$type<Record<string, unknown>>().notNull().default({}),
    voiceConfigVersion: integer('voice_config_version').notNull().default(1),
    menuVersion: bigint('menu_version', { mode: 'number' }).notNull().default(1),
    address: jsonb('address').$type<Record<string, unknown>>().notNull().default({}),
    isActive: boolean('is_active').notNull().default(true),
    createdAt: timestamptz('created_at').notNull().defaultNow(),
  },
  (t) => [uniqueIndex('idx_branches_org_code').on(t.orgId, t.code)],
);

export const staffUsers = pgTable(
  'staff_users',
  {
    id: uuidPk(),
    orgId: uuid('org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    email: citext('email').notNull(),
    phone: text('phone'),
    fullName: text('full_name').notNull(),
    passwordHash: text('password_hash'),
    isActive: boolean('is_active').notNull().default(true),
    createdAt: timestamptz('created_at').notNull().defaultNow(),
  },
  (t) => [uniqueIndex('idx_staff_users_email').on(t.email)],
);

export const roles = pgTable(
  'roles',
  {
    id: uuidPk(),
    orgId: uuid('org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    key: text('key').notNull(),
    name: text('name').notNull(),
  },
  (t) => [uniqueIndex('idx_roles_org_key').on(t.orgId, t.key)],
);

export const permissions = pgTable('permissions', {
  id: text('id').primaryKey(),
  description: text('description').notNull(),
});

export const rolePermissions = pgTable(
  'role_permissions',
  {
    roleId: uuid('role_id')
      .notNull()
      .references(() => roles.id, { onDelete: 'cascade' }),
    permissionId: text('permission_id')
      .notNull()
      .references(() => permissions.id, { onDelete: 'cascade' }),
  },
  (t) => [primaryKey({ columns: [t.roleId, t.permissionId] })],
);

export const staffBranchRoles = pgTable(
  'staff_branch_roles',
  {
    staffId: uuid('staff_id')
      .notNull()
      .references(() => staffUsers.id, { onDelete: 'cascade' }),
    branchId: uuid('branch_id')
      .notNull()
      .references(() => branches.id, { onDelete: 'cascade' }),
    roleId: uuid('role_id')
      .notNull()
      .references(() => roles.id, { onDelete: 'cascade' }),
  },
  (t) => [primaryKey({ columns: [t.staffId, t.branchId, t.roleId] })],
);

export const refreshTokens = pgTable('refresh_tokens', {
  id: uuidPk(),
  staffId: uuid('staff_id')
    .notNull()
    .references(() => staffUsers.id, { onDelete: 'cascade' }),
  tokenHash: text('token_hash').notNull(),
  expiresAt: timestamptz('expires_at').notNull(),
  revokedAt: timestamptz('revoked_at'),
  createdAt: createdAt(),
});
