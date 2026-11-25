/**
 * Idempotent demo/staging fixture — `pnpm db:seed`.
 *
 * Seeds: org + 2 branches (branch-2: bn, persona "Sabu"), RBAC roles/permissions,
 * staff, menu with modifiers/allergens/stations, floor + QR tokens, inventory and
 * recipes, orders across all three channels, payments incl. a split and cash,
 * shifts/tips, voice sessions/turns, loyalty, audit, outbox and webhook rows.
 *
 * Safe to run twice: every row is upserted by a stable key, and derived ledgers
 * are replaced within the seeded aggregate only.
 */
import './load-env.js';
import argon2 from 'argon2';
import type { AnyPgTable } from 'drizzle-orm/pg-core';
import { pathToFileURL } from 'node:url';
import {
  DEFAULT_ROLE_PERMISSIONS,
  PERMISSION_KEYS,
  type PermissionKey,
} from '../../shared-types/src/index.js';
import { closeDatabase, createDatabase } from '../src/client.js';
import {
  and,
  auditLogs,
  billSplits,
  branchInventory,
  branches,
  branchMenuOverrides,
  floorZones,
  guests,
  humanHelpRequests,
  inArray,
  ingredients,
  inventoryMovements,
  loyaltyAccounts,
  loyaltyTransactions,
  managerApprovals,
  menuCategories,
  menuItemModifierGroups,
  menuItems,
  modifierGroups,
  modifiers,
  orderEvents,
  orderItemModifiers,
  orderItems,
  orders,
  organizations,
  outboxEvents,
  payments,
  permissions,
  purchaseOrderItems,
  purchaseOrders,
  recipeItems,
  recipes,
  refreshTokens,
  reservations,
  restaurantTables,
  rolePermissions,
  roles,
  schedules,
  shifts,
  sql,
  staffBranchRoles,
  staffUsers,
  suppliers,
  timeEntries,
  tipPoolEntries,
  voiceSessions,
  voiceTurns,
  webhookEvents,
} from '../src/drizzle.js';

const connectionString = process.env.MIGRATE_DATABASE_URL ?? process.env.DATABASE_URL;
if (!connectionString) {
  console.error('DATABASE_URL (or MIGRATE_DATABASE_URL) is required');
  process.exit(2);
}

const db = createDatabase({ connectionString, applicationName: 'rms-seed' });

const id = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const at = (iso: string): Date => new Date(iso);

const ORG = id(1);
const BRANCH_1 = id(11);
const BRANCH_2 = id(12);

const ROLE_IDS = {
  waiter: id(101),
  chef: id(102),
  expo: id(103),
  manager: id(104),
  admin: id(105),
  owner: id(106),
} as const;

const STAFF_IDS = {
  waiter: id(201),
  chef: id(202),
  expo: id(203),
  manager: id(204),
  admin: id(205),
  owner: id(206),
} as const;

const DEV_PASSWORD = 'demo1234!';

const PERMISSION_DESCRIPTIONS: Record<PermissionKey, string> = {
  'orders.create': 'Create an order',
  'orders.fire': 'Fire pending lines to the kitchen',
  'orders.void.own': 'Void own lines before fire',
  'orders.void': 'Void or comp any line with approval',
  'approvals.decide': 'Decide manager approvals',
  'kds.bump': 'Bump a kitchen line',
  'menu.publish': 'Publish a menu version',
  'menu.overrides': 'Set branch price/availability (86)',
  'inventory.adjust': 'Adjust branch stock',
  'inventory.waste': 'Record waste',
  'floor.edit': 'Edit floor plan and tables',
  'reservations.edit': 'Manage reservations',
  'reports.view.branch': 'View branch reports',
  'reports.view.org': 'View organization reports',
  'payroll.run': 'Run payroll export',
  'rbac.manage': 'Manage roles and permissions',
  'branches.manage': 'Create and edit branches',
};

interface MenuItemSeed {
  n: number;
  slug: string;
  category: number;
  name: [string, string];
  description: [string, string];
  price: string;
  station: 'grill' | 'fry' | 'cold' | 'bar' | 'pastry' | 'expo';
  prep: number;
  dietary?: string[];
  allergens?: string[];
}

const MENU_ITEMS: MenuItemSeed[] = [
  {
    n: 601,
    slug: 'chicken-tikka',
    category: 501,
    name: ['Chicken Tikka', 'চিকেন টিক্কা'],
    description: ['Char-grilled yoghurt-marinated chicken', 'দইয়ে মেরিনেট করা গ্রিলড চিকেন'],
    price: '320.00',
    station: 'grill',
    prep: 12,
    dietary: ['halal', 'gluten-free'],
    allergens: ['milk'],
  },
  {
    n: 602,
    slug: 'vegetable-samosa',
    category: 501,
    name: ['Vegetable Samosa', 'সবজি সমুচা'],
    description: ['Crisp pastry, spiced potato and peas', 'মসলা আলু ও মটরশুটি ভরা সমুচা'],
    price: '180.00',
    station: 'fry',
    prep: 8,
    dietary: ['vegetarian', 'vegan'],
    allergens: ['gluten'],
  },
  {
    n: 603,
    slug: 'chicken-biryani',
    category: 503,
    name: ['Chicken Biryani', 'চিকেন বিরিয়ানি'],
    description: ['Aromatic basmati, slow-cooked chicken', 'সুগন্ধি বাসমতি ও ধীরে রান্না করা চিকেন'],
    price: '380.00',
    station: 'grill',
    prep: 18,
    dietary: ['halal'],
    allergens: ['milk'],
  },
  {
    n: 604,
    slug: 'beef-biryani',
    category: 503,
    name: ['Beef Biryani', 'বিফ বিরিয়ানি'],
    description: ['Basmati rice with tender beef', 'নরম গরুর মাংসের সাথে বাসমতি ভাত'],
    price: '480.00',
    station: 'grill',
    prep: 20,
    dietary: ['halal'],
    allergens: ['milk'],
  },
  {
    n: 605,
    slug: 'mutton-biryani',
    category: 503,
    name: ['Mutton Biryani', 'মাটন বিরিয়ানি'],
    description: ['Festive mutton biryani', 'উৎসবের মাটন বিরিয়ানি'],
    price: '520.00',
    station: 'grill',
    prep: 22,
    dietary: ['halal'],
    allergens: ['milk'],
  },
  {
    n: 606,
    slug: 'butter-chicken',
    category: 502,
    name: ['Butter Chicken', 'বাটার চিকেন'],
    description: ['Creamy tomato and fenugreek sauce', 'টমেটো ও মেথি ভিত্তিক ক্রিমি সস'],
    price: '480.00',
    station: 'grill',
    prep: 16,
    dietary: ['halal', 'gluten-free'],
    allergens: ['milk'],
  },
  {
    n: 607,
    slug: 'dal-tarka',
    category: 502,
    name: ['Dal Tarka', 'ডাল তরকা'],
    description: ['Yellow lentils with tempered spices', 'মশলা দেওয়া মসুর ডাল'],
    price: '220.00',
    station: 'fry',
    prep: 10,
    dietary: ['vegetarian', 'gluten-free'],
    allergens: [],
  },
  {
    n: 608,
    slug: 'paneer-tikka',
    category: 501,
    name: ['Paneer Tikka', 'পনির টিক্কা'],
    description: ['Grilled paneer with peppers', 'ক্যাপসিকামের সাথে গ্রিলড পনির'],
    price: '340.00',
    station: 'grill',
    prep: 12,
    dietary: ['vegetarian', 'gluten-free'],
    allergens: ['milk'],
  },
  {
    n: 609,
    slug: 'garlic-naan',
    category: 502,
    name: ['Garlic Naan', 'গার্লিক নান'],
    description: ['Tandoor flatbread with garlic butter', 'রসুন ও মাখন দিয়ে তৈরি নান'],
    price: '60.00',
    station: 'pastry',
    prep: 6,
    dietary: ['vegetarian'],
    allergens: ['gluten', 'milk'],
  },
  {
    n: 610,
    slug: 'gulab-jamun',
    category: 504,
    name: ['Gulab Jamun', 'গোলাপ জামুন'],
    description: ['Warm milk dumplings in syrup', 'সিরায় ভেজানো উষ্ণ মিষ্টি'],
    price: '140.00',
    station: 'pastry',
    prep: 5,
    dietary: ['vegetarian'],
    allergens: ['milk', 'gluten'],
  },
  {
    n: 611,
    slug: 'mango-lassi',
    category: 505,
    name: ['Mango Lassi', 'ম্যাংগো লাচ্ছি'],
    description: ['Chilled mango yoghurt drink', 'ঠান্ডা ম্যাংগো দই পানীয়'],
    price: '150.00',
    station: 'bar',
    prep: 4,
    dietary: ['vegetarian', 'gluten-free'],
    allergens: ['milk'],
  },
  {
    n: 612,
    slug: 'masala-chai',
    category: 505,
    name: ['Masala Chai', 'মসলা চা'],
    description: ['Spiced milk tea', 'মসলা দুধ চা'],
    price: '80.00',
    station: 'bar',
    prep: 4,
    dietary: ['vegetarian', 'gluten-free'],
    allergens: ['milk'],
  },
];

async function countRows(table: AnyPgTable): Promise<number> {
  const rows = await db.select({ value: sql<number>`count(*)::int` }).from(table);
  return rows[0]?.value ?? 0;
}

async function seedData(): Promise<void> {
  const passwordHash = await argon2.hash(DEV_PASSWORD, { type: argon2.argon2id });

  // ---- Tenancy -------------------------------------------------------------
  await db
    .insert(organizations)
    .values({
      id: ORG,
      name: 'RMS Demo Group',
      slug: 'rms-demo',
      currency: 'BDT',
      timezone: 'Asia/Dhaka',
    })
    .onConflictDoUpdate({
      target: organizations.id,
      set: { name: 'RMS Demo Group', slug: 'rms-demo' },
    });

  const branchRows = [
    {
      id: BRANCH_1,
      code: 'branch-1',
      name: 'RMS Demo — Gulshan',
      locale: 'en',
      persona: 'Ayesha',
      avatar: null,
      voice: { greeting: 'Hi! I am Ayesha. What would you like today?' },
      tax: '5.00',
      service: '10.00',
    },
    {
      id: BRANCH_2,
      code: 'branch-2',
      name: 'RMS Demo — Dhanmondi',
      locale: 'bn',
      persona: 'Sabu',
      avatar: 'https://cdn.rms.example/personas/sabu.png',
      voice: {
        greeting: 'আসসালামু আলাইকুম! আমি সাবু। কী খেতে চান?',
        stt: 'deepgram',
        tts: 'elevenlabs',
        llm: 'openai',
      },
      tax: '5.00',
      service: '10.00',
    },
  ] as const;

  for (const branch of branchRows) {
    await db
      .insert(branches)
      .values({
        id: branch.id,
        orgId: ORG,
        code: branch.code,
        name: branch.name,
        locale: branch.locale,
        timezone: 'Asia/Dhaka',
        taxRate: branch.tax,
        serviceChargeRate: branch.service,
        voicePersonaName: branch.persona,
        voicePersonaAvatarUrl: branch.avatar,
        voiceConfig: branch.voice,
        menuVersion: 1,
        address: { city: 'Dhaka', country: 'BD' },
      })
      .onConflictDoUpdate({
        target: branches.id,
        set: { name: branch.name, locale: branch.locale },
      });
  }

  // ---- RBAC ----------------------------------------------------------------
  for (const key of PERMISSION_KEYS) {
    await db
      .insert(permissions)
      .values({ id: key, description: PERMISSION_DESCRIPTIONS[key] })
      .onConflictDoUpdate({
        target: permissions.id,
        set: { description: PERMISSION_DESCRIPTIONS[key] },
      });
  }

  for (const [roleKey, roleId] of Object.entries(ROLE_IDS) as [keyof typeof ROLE_IDS, string][]) {
    await db
      .insert(roles)
      .values({ id: roleId, orgId: ORG, key: roleKey, name: roleKey })
      .onConflictDoUpdate({ target: [roles.orgId, roles.key], set: { name: roleKey } });

    for (const permission of DEFAULT_ROLE_PERMISSIONS[roleKey]) {
      await db
        .insert(rolePermissions)
        .values({ roleId, permissionId: permission })
        .onConflictDoNothing();
    }
  }

  // ---- Staff ---------------------------------------------------------------
  const staff = [
    ['waiter', 'Waiter Demo', 'waiter@demo.rms', 'waiter'],
    ['chef', 'Chef Demo', 'chef@demo.rms', 'chef'],
    ['expo', 'Expo Demo', 'expo@demo.rms', 'expo'],
    ['manager', 'Manager Demo', 'manager@demo.rms', 'manager'],
    ['admin', 'Admin Demo', 'admin@demo.rms', 'admin'],
    ['owner', 'Owner Demo', 'owner@demo.rms', 'owner'],
  ] as const;

  for (const [key, fullName, email, roleKey] of staff) {
    const staffId = STAFF_IDS[key];
    await db
      .insert(staffUsers)
      .values({
        id: staffId,
        orgId: ORG,
        email,
        fullName,
        passwordHash,
        isActive: true,
      })
      .onConflictDoUpdate({ target: staffUsers.id, set: { fullName, isActive: true } });

    for (const branchId of [BRANCH_1, BRANCH_2]) {
      await db
        .insert(staffBranchRoles)
        .values({ staffId, branchId, roleId: ROLE_IDS[roleKey] })
        .onConflictDoNothing();
    }
  }

  // Refresh token fixture (hashed opaque value; never a real credential).
  await db
    .insert(refreshTokens)
    .values({
      id: id(2101),
      staffId: STAFF_IDS.manager,
      tokenHash: 'seed-refresh-token-hash',
      expiresAt: at('2026-12-22T00:00:00Z'),
    })
    .onConflictDoUpdate({ target: refreshTokens.id, set: { revokedAt: null } });

  // ---- Floor + QR tokens ---------------------------------------------------
  const zones = [
    { n: 301, branchId: BRANCH_1, name: 'Main Hall', sort: 0 },
    { n: 302, branchId: BRANCH_1, name: 'Terrace', sort: 1 },
    { n: 303, branchId: BRANCH_2, name: 'Main Hall', sort: 0 },
    { n: 304, branchId: BRANCH_2, name: 'Garden', sort: 1 },
  ];

  for (const zone of zones) {
    await db
      .insert(floorZones)
      .values({ id: id(zone.n), branchId: zone.branchId, name: zone.name, sort: zone.sort })
      .onConflictDoUpdate({
        target: floorZones.id,
        set: { name: zone.name, sort: zone.sort },
      });
  }

  let tableN = 401;
  for (const [branchId, branchCode, zoneId] of [
    [BRANCH_1, 'branch-1', id(301)],
    [BRANCH_2, 'branch-2', id(303)],
  ] as const) {
    for (let i = 1; i <= 10; i += 1) {
      const label = `T${String(i).padStart(2, '0')}`;
      await db
        .insert(restaurantTables)
        .values({
          id: id(tableN),
          branchId,
          zoneId,
          label,
          seats: i % 3 === 0 ? 6 : 4,
          shape: i % 2 === 0 ? 'round' : 'square',
          x: (i % 5) * 120,
          y: Math.floor((i - 1) / 5) * 140,
          status: 'available',
          qrToken: `qr-${branchCode}-${label.toLowerCase()}`,
        })
        .onConflictDoUpdate({
          target: [restaurantTables.branchId, restaurantTables.label],
          set: { zoneId, seats: i % 3 === 0 ? 6 : 4 },
        });
      tableN += 1;
    }
  }

  // ---- Menu catalog --------------------------------------------------------
  const categories = [
    { n: 501, name: ['Starters', 'স্টার্টার'] },
    { n: 502, name: ['Mains', 'প্রধান খাবার'] },
    { n: 503, name: ['Rice & Biryani', 'ভাত ও বিরিয়ানি'] },
    { n: 504, name: ['Desserts', 'মিষ্টি'] },
    { n: 505, name: ['Drinks', 'পানীয়'] },
  ] as const;

  for (const [index, category] of categories.entries()) {
    await db
      .insert(menuCategories)
      .values({
        id: id(category.n),
        orgId: ORG,
        nameI18n: { en: category.name[0], bn: category.name[1] },
        sort: index,
      })
      .onConflictDoUpdate({
        target: menuCategories.id,
        set: { nameI18n: { en: category.name[0], bn: category.name[1] }, sort: index },
      });
  }

  for (const item of MENU_ITEMS) {
    await db
      .insert(menuItems)
      .values({
        id: id(item.n),
        orgId: ORG,
        categoryId: id(item.category),
        slug: item.slug,
        nameI18n: { en: item.name[0], bn: item.name[1] },
        descriptionI18n: { en: item.description[0], bn: item.description[1] },
        basePrice: item.price,
        dietaryTags: item.dietary ?? [],
        allergens: item.allergens ?? [],
        prepStation: item.station,
        prepMinutes: item.prep,
      })
      .onConflictDoUpdate({
        target: [menuItems.orgId, menuItems.slug],
        set: { basePrice: item.price, prepStation: item.station },
      });
  }

  // ---- Modifiers -----------------------------------------------------------
  const groups = [
    { n: 701, name: ['Spice level', 'ঝালের মাত্রা'], min: 1, max: 1, required: true },
    { n: 702, name: ['Add-ons', 'অতিরিক্ত'], min: 0, max: 3, required: false },
    { n: 703, name: ['Portion', 'পরিমাণ'], min: 1, max: 1, required: true },
  ] as const;

  for (const group of groups) {
    await db
      .insert(modifierGroups)
      .values({
        id: id(group.n),
        orgId: ORG,
        nameI18n: { en: group.name[0], bn: group.name[1] },
        minSelect: group.min,
        maxSelect: group.max,
        isRequired: group.required,
      })
      .onConflictDoUpdate({
        target: modifierGroups.id,
        set: { nameI18n: { en: group.name[0], bn: group.name[1] } },
      });
  }

  const modifierRows = [
    { n: 711, group: 701, name: ['Mild', 'হালকা'], delta: '0.00' },
    { n: 712, group: 701, name: ['Medium', 'মাঝারি'], delta: '0.00', isDefault: true },
    { n: 713, group: 701, name: ['Hot', 'ঝাল'], delta: '0.00' },
    { n: 714, group: 702, name: ['Extra raita', 'অতিরিক্ত রাইতা'], delta: '60.00' },
    { n: 715, group: 702, name: ['Extra onion', 'অতিরিক্ত পেঁয়াজ'], delta: '20.00' },
    { n: 716, group: 702, name: ['Extra salad', 'অতিরিক্ত সালাদ'], delta: '40.00' },
    { n: 717, group: 703, name: ['Half', 'অর্ধেক'], delta: '0.00' },
    { n: 718, group: 703, name: ['Full', 'পূর্ণ'], delta: '150.00', isDefault: true },
  ] as const;

  for (const modifier of modifierRows) {
    await db
      .insert(modifiers)
      .values({
        id: id(modifier.n),
        groupId: id(modifier.group),
        nameI18n: { en: modifier.name[0], bn: modifier.name[1] },
        priceDelta: modifier.delta,
        isDefault: 'isDefault' in modifier ? modifier.isDefault : false,
      })
      .onConflictDoUpdate({
        target: modifiers.id,
        set: { priceDelta: modifier.delta },
      });
  }

  const riceItems = ['chicken-biryani', 'beef-biryani', 'mutton-biryani'];
  const mainItems = ['butter-chicken', 'dal-tarka'];
  const starterItems = ['chicken-tikka', 'vegetable-samosa', 'paneer-tikka'];

  const bySlug = new Map(MENU_ITEMS.map((item) => [item.slug, id(item.n)]));
  for (const [slug, groupN] of [
    ...riceItems.flatMap((slug) => [[slug, 701] as const, [slug, 703] as const]),
    ...mainItems.flatMap((slug) => [[slug, 701] as const, [slug, 702] as const]),
    ...starterItems.map((slug) => [slug, 702] as const),
  ]) {
    const menuItemId = bySlug.get(slug);
    if (!menuItemId) continue;
    await db
      .insert(menuItemModifierGroups)
      .values({ menuItemId, groupId: id(groupN) })
      .onConflictDoNothing();
  }

  // ---- Branch overrides (price / 86 / countdown) ---------------------------
  const overrides = [
    { branchId: BRANCH_1, menuItem: 605, price: null, available: true, count: 5 },
    { branchId: BRANCH_2, menuItem: 603, price: '420.00', available: true, count: null },
    { branchId: BRANCH_2, menuItem: 604, price: null, available: false, count: 0 },
  ] as const;

  for (const override of overrides) {
    const menuItemId = id(override.menuItem);
    await db
      .insert(branchMenuOverrides)
      .values({
        branchId: override.branchId,
        menuItemId,
        priceOverride: override.price,
        isAvailable: override.available,
        availableCount: override.count,
      })
      .onConflictDoUpdate({
        target: [branchMenuOverrides.branchId, branchMenuOverrides.menuItemId],
        set: {
          priceOverride: override.price,
          isAvailable: override.available,
          availableCount: override.count,
        },
      });
  }

  // ---- Inventory, recipes, procurement ------------------------------------
  const supplierRows = [
    { n: 801, name: 'Dhaka Fresh Produce' },
    { n: 802, name: 'Bengal Meat Supply' },
  ];
  for (const supplier of supplierRows) {
    await db
      .insert(suppliers)
      .values({
        id: id(supplier.n),
        orgId: ORG,
        name: supplier.name,
        contact: { phone: '+8801700000000' },
      })
      .onConflictDoUpdate({ target: suppliers.id, set: { name: supplier.name } });
  }

  const ingredientRows = [
    { n: 901, name: 'Basmati Rice', unit: 'kg', cost: '160.0000', supplier: 801 },
    { n: 902, name: 'Chicken', unit: 'kg', cost: '240.0000', supplier: 802 },
    { n: 903, name: 'Beef', unit: 'kg', cost: '780.0000', supplier: 802 },
    { n: 904, name: 'Mutton', unit: 'kg', cost: '1100.0000', supplier: 802 },
    { n: 905, name: 'Onion', unit: 'kg', cost: '55.0000', supplier: 801 },
    { n: 906, name: 'Yoghurt', unit: 'kg', cost: '120.0000', supplier: 801 },
    { n: 907, name: 'Ghee', unit: 'kg', cost: '950.0000', supplier: 801 },
    { n: 908, name: 'Mango Pulp', unit: 'l', cost: '220.0000', supplier: 801 },
    { n: 909, name: 'Milk', unit: 'l', cost: '90.0000', supplier: 801 },
    { n: 910, name: 'Flour', unit: 'kg', cost: '70.0000', supplier: 801 },
  ] as const;

  for (const ingredient of ingredientRows) {
    await db
      .insert(ingredients)
      .values({
        id: id(ingredient.n),
        orgId: ORG,
        supplierId: id(ingredient.supplier),
        name: ingredient.name,
        unit: ingredient.unit,
        costPerUnit: ingredient.cost,
      })
      .onConflictDoUpdate({
        target: ingredients.id,
        set: { costPerUnit: ingredient.cost },
      });
  }

  const recipeRows = [
    {
      n: 1001,
      menuItem: 603,
      ingredients: [
        [901, '0.1800'],
        [902, '0.2500'],
        [906, '0.0500'],
        [907, '0.0200'],
      ],
    },
    {
      n: 1002,
      menuItem: 604,
      ingredients: [
        [901, '0.1800'],
        [903, '0.2200'],
        [905, '0.0600'],
        [907, '0.0200'],
      ],
    },
    {
      n: 1003,
      menuItem: 605,
      ingredients: [
        [901, '0.2000'],
        [904, '0.2400'],
        [906, '0.0500'],
        [907, '0.0250'],
      ],
    },
  ] as const;

  for (const recipe of recipeRows) {
    await db
      .insert(recipes)
      .values({
        id: id(recipe.n),
        orgId: ORG,
        menuItemId: id(recipe.menuItem),
        yieldPortions: 1,
        isCurrent: true,
      })
      .onConflictDoNothing();
    for (const [ingredientN, qty] of recipe.ingredients) {
      await db
        .insert(recipeItems)
        .values({
          recipeId: id(recipe.n),
          ingredientId: id(ingredientN),
          qtyPerPortion: qty,
        })
        .onConflictDoUpdate({
          target: [recipeItems.recipeId, recipeItems.ingredientId],
          set: { qtyPerPortion: qty },
        });
    }
  }

  for (const branchId of [BRANCH_1, BRANCH_2]) {
    for (const ingredient of ingredientRows) {
      await db
        .insert(branchInventory)
        .values({
          branchId,
          ingredientId: id(ingredient.n),
          qtyOnHand: ingredient.n === 903 || ingredient.n === 904 ? '6.000' : '25.000',
          reorderLevel: '10.000',
        })
        .onConflictDoNothing();
    }
  }

  // Demo movements are replaced, not duplicated, on every seed run.
  await db.delete(inventoryMovements).where(sql`${inventoryMovements.reference}->>'seed' = 'true'`);
  await db.insert(inventoryMovements).values([
    {
      branchId: BRANCH_1,
      ingredientId: id(901),
      delta: '50.000',
      movementType: 'purchase',
      reference: { seed: true, note: 'opening purchase' },
      occurredAt: at('2026-11-21T08:00:00Z'),
      staffId: STAFF_IDS.manager,
    },
    {
      branchId: BRANCH_1,
      ingredientId: id(901),
      delta: '-0.540',
      movementType: 'sale',
      reference: { seed: true, order_id: id(1301) },
      occurredAt: at('2026-11-22T12:20:00Z'),
    },
    {
      branchId: BRANCH_2,
      ingredientId: id(905),
      delta: '-1.500',
      movementType: 'waste',
      reference: { seed: true, reason: 'trim loss' },
      occurredAt: at('2026-11-22T13:00:00Z'),
      staffId: STAFF_IDS.chef,
    },
  ]);

  const po = id(1201);
  await db
    .insert(purchaseOrders)
    .values({
      id: po,
      branchId: BRANCH_1,
      supplierId: id(801),
      status: 'received',
      total: '8000.00',
      receivedAt: at('2026-11-21T09:00:00Z'),
    })
    .onConflictDoUpdate({
      target: purchaseOrders.id,
      set: { status: 'received', receivedAt: at('2026-11-21T09:00:00Z') },
    });
  for (const [n, ingredientN, qty, cost] of [
    [1202, 901, '50.000', '160.0000'],
    [1203, 905, '20.000', '55.0000'],
  ] as const) {
    await db
      .insert(purchaseOrderItems)
      .values({
        id: id(n),
        poId: po,
        ingredientId: id(ingredientN),
        qtyOrdered: qty,
        qtyReceived: qty,
        unitCost: cost,
      })
      .onConflictDoNothing();
  }

  // ---- CRM, reservations, loyalty -----------------------------------------
  const guestRows = [
    {
      n: 1101,
      name: 'Sabrina Ahmed',
      email: 'sabrina@example.com',
      phone: '+8801711111111',
      segment: 'vip',
      visits: 18,
      spend: '42800.00',
    },
    {
      n: 1102,
      name: 'Rafiq Hasan',
      email: 'rafiq@example.com',
      phone: '+8801722222222',
      segment: 'regular',
      visits: 7,
      spend: '12600.00',
    },
    {
      n: 1103,
      name: 'Nadia Islam',
      email: 'nadia@example.com',
      phone: '+8801733333333',
      segment: 'new',
      visits: 1,
      spend: '1196.00',
    },
  ] as const;

  for (const guest of guestRows) {
    await db
      .insert(guests)
      .values({
        id: id(guest.n),
        orgId: ORG,
        email: guest.email,
        phone: guest.phone,
        fullName: guest.name,
        segment: guest.segment,
        totalVisits: guest.visits,
        totalSpend: guest.spend,
        lastVisitAt: at('2026-11-20T19:30:00Z'),
        consentContact: true,
      })
      .onConflictDoUpdate({
        target: guests.id,
        set: { segment: guest.segment, totalVisits: guest.visits, totalSpend: guest.spend },
      });
  }

  const reservationRows = [
    {
      n: 1204,
      branchId: BRANCH_1,
      guest: 1101,
      table: 401,
      party: 4,
      slot: '2026-11-23T19:30:00Z',
      status: 'confirmed',
    },
    {
      n: 1205,
      branchId: BRANCH_1,
      guest: 1102,
      table: 402,
      party: 2,
      slot: '2026-11-23T20:00:00Z',
      status: 'pending',
    },
    {
      n: 1206,
      branchId: BRANCH_2,
      guest: 1103,
      table: 411,
      party: 3,
      slot: '2026-11-24T13:00:00Z',
      status: 'confirmed',
    },
  ] as const;

  for (const reservation of reservationRows) {
    await db
      .insert(reservations)
      .values({
        id: id(reservation.n),
        branchId: reservation.branchId,
        guestId: id(reservation.guest),
        tableId: id(reservation.table),
        partySize: reservation.party,
        slot: at(reservation.slot),
        status: reservation.status,
        source: 'qr',
      })
      .onConflictDoUpdate({
        target: reservations.id,
        set: { status: reservation.status },
      });
  }

  for (const [guestN, points, tier] of [
    [1101, 1240, 'gold'],
    [1102, 320, 'silver'],
    [1103, 20, 'bronze'],
  ] as const) {
    const guestId = id(guestN);
    await db
      .insert(loyaltyAccounts)
      .values({ guestId, orgId: ORG, points, tier })
      .onConflictDoUpdate({
        target: [loyaltyAccounts.orgId, loyaltyAccounts.guestId],
        set: { points, tier },
      });
  }

  await db.delete(loyaltyTransactions).where(sql`${loyaltyTransactions.reason} like 'seed:%'`);
  await db.insert(loyaltyTransactions).values([
    { orgId: ORG, accountId: id(1101), delta: 120, reason: 'seed:order_placed' },
    { orgId: ORG, accountId: id(1101), delta: -100, reason: 'seed:redeemed' },
    { orgId: ORG, accountId: id(1102), delta: 60, reason: 'seed:order_placed' },
  ]);

  // ---- Orders --------------------------------------------------------------
  const orderRows = [
    {
      n: 1301,
      branchId: BRANCH_1,
      table: 401,
      orderNo: 'B1-0001',
      channel: 'qr',
      status: 'placed',
      subtotal: '760.00',
      tax: '38.00',
      service: '76.00',
      total: '874.00',
      placedAt: '2026-11-22T12:15:00Z',
      items: [
        {
          line: 1,
          menu: 603,
          name: 'Chicken Biryani',
          price: '380.00',
          qty: 2,
          station: 'grill',
          status: 'pending',
          modifier: 712,
        },
      ],
    },
    {
      n: 1302,
      branchId: BRANCH_1,
      table: 402,
      orderNo: 'B1-0002',
      channel: 'waiter',
      status: 'fired',
      subtotal: '920.00',
      tax: '46.00',
      service: '92.00',
      total: '1058.00',
      placedAt: '2026-11-22T12:25:00Z',
      firedAt: '2026-11-22T12:26:00Z',
      items: [
        {
          line: 1,
          menu: 601,
          name: 'Chicken Tikka',
          price: '320.00',
          qty: 1,
          station: 'grill',
          status: 'fired',
          modifier: 712,
        },
        {
          line: 2,
          menu: 606,
          name: 'Butter Chicken',
          price: '480.00',
          qty: 1,
          station: 'grill',
          status: 'fired',
          modifier: 712,
        },
        {
          line: 3,
          menu: 609,
          name: 'Garlic Naan',
          price: '60.00',
          qty: 2,
          station: 'pastry',
          status: 'fired',
        },
      ],
    },
    {
      n: 1303,
      branchId: BRANCH_2,
      table: 411,
      orderNo: 'B2-0001',
      channel: 'voice',
      status: 'ready',
      subtotal: '520.00',
      tax: '26.00',
      service: '52.00',
      total: '598.00',
      placedAt: '2026-11-22T12:40:00Z',
      firedAt: '2026-11-22T12:41:00Z',
      items: [
        {
          line: 1,
          menu: 602,
          name: 'Vegetable Samosa',
          price: '180.00',
          qty: 2,
          station: 'fry',
          status: 'ready',
        },
        {
          line: 2,
          menu: 612,
          name: 'Masala Chai',
          price: '80.00',
          qty: 2,
          station: 'bar',
          status: 'ready',
        },
      ],
    },
    {
      n: 1304,
      branchId: BRANCH_1,
      table: 403,
      orderNo: 'B1-0003',
      channel: 'qr',
      status: 'closed',
      subtotal: '1040.00',
      tax: '52.00',
      service: '104.00',
      total: '1196.00',
      placedAt: '2026-11-22T11:00:00Z',
      firedAt: '2026-11-22T11:02:00Z',
      closedAt: '2026-11-22T12:00:00Z',
      guest: 1103,
      items: [
        {
          line: 1,
          menu: 605,
          name: 'Mutton Biryani',
          price: '520.00',
          qty: 2,
          station: 'grill',
          status: 'served',
          modifier: 712,
        },
      ],
    },
    {
      n: 1305,
      branchId: BRANCH_2,
      table: 412,
      orderNo: 'B2-0002',
      channel: 'waiter',
      status: 'closed',
      subtotal: '630.00',
      tax: '31.50',
      service: '63.00',
      total: '724.50',
      placedAt: '2026-11-22T10:30:00Z',
      firedAt: '2026-11-22T10:32:00Z',
      closedAt: '2026-11-22T11:15:00Z',
      items: [
        {
          line: 1,
          menu: 604,
          name: 'Beef Biryani',
          price: '480.00',
          qty: 1,
          station: 'grill',
          status: 'served',
          modifier: 712,
        },
        {
          line: 2,
          menu: 611,
          name: 'Mango Lassi',
          price: '150.00',
          qty: 1,
          station: 'bar',
          status: 'served',
        },
      ],
    },
  ] as const;

  for (const order of orderRows) {
    const closedAt = 'closedAt' in order && order.closedAt ? at(order.closedAt) : null;
    await db
      .insert(orders)
      .values({
        id: id(order.n),
        branchId: order.branchId,
        tableId: id(order.table),
        ...('guest' in order && order.guest ? { guestId: id(order.guest) } : {}),
        orderNo: order.orderNo,
        channel: order.channel,
        status: order.status,
        subtotal: order.subtotal,
        taxAmount: order.tax,
        serviceCharge: order.service,
        total: order.total,
        currency: 'BDT',
        allergyFlags: order.n === 1303 ? ['peanuts'] : [],
        serverStaffId: order.channel === 'waiter' ? STAFF_IDS.waiter : null,
        placedAt: at(order.placedAt),
        ...('firedAt' in order && order.firedAt ? { firedAt: at(order.firedAt) } : {}),
        ...('closedAt' in order && order.closedAt ? { closedAt: at(order.closedAt) } : {}),
      })
      .onConflictDoUpdate({ target: orders.id, set: { status: order.status, closedAt } });

    for (const item of order.items) {
      const inserted = await db
        .insert(orderItems)
        .values({
          orderId: id(order.n),
          menuItemId: id(item.menu),
          lineNo: item.line,
          nameSnapshot: item.name,
          unitPriceSnapshot: item.price,
          qty: item.qty,
          status: item.status,
          station: item.station,
          notes: order.n === 1301 && item.line === 1 ? 'one without onion' : null,
          allergyCallout: order.n === 1303 ? 'PEANUT ALLERGY — GUEST 1' : null,
        })
        .onConflictDoUpdate({
          target: [orderItems.orderId, orderItems.lineNo],
          set: { status: item.status },
        })
        .returning({ id: orderItems.id });
      const orderItemId = inserted[0]?.id;
      if (!orderItemId) throw new Error(`order item ${order.orderNo}/${item.line} not upserted`);

      if ('modifier' in item && item.modifier) {
        await db
          .insert(orderItemModifiers)
          .values({
            orderItemId,
            modifierId: id(item.modifier),
            nameSnapshot: 'Medium',
            priceDeltaSnapshot: '0.00',
          })
          .onConflictDoNothing();
      }
    }

    await db.delete(orderEvents).where(sql`${orderEvents.orderId} = ${id(order.n)}`);
    await db.insert(orderEvents).values([
      {
        orderId: id(order.n),
        eventType: 'placed',
        actorType:
          order.channel === 'waiter'
            ? 'staff'
            : order.channel === 'voice'
              ? 'voice_agent'
              : 'guest',
        actorId: order.channel === 'waiter' ? STAFF_IDS.waiter : null,
        payload: { seed: true, channel: order.channel },
        occurredAt: at(order.placedAt),
      },
      ...('firedAt' in order && order.firedAt
        ? [
            {
              orderId: id(order.n),
              eventType: 'fired',
              actorType: 'system' as const,
              actorId: null,
              payload: { seed: true },
              occurredAt: at(order.firedAt),
            },
          ]
        : []),
    ]);
  }

  // ---- Payments + bill split ----------------------------------------------
  const paymentRows = [
    {
      n: 1401,
      order: 1304,
      provider: 'stripe',
      ref: 'pi_seed_1401',
      method: 'card',
      amount: '600.00',
      tip: '50.00',
      status: 'captured',
      capturedAt: '2026-11-22T12:00:00Z',
    },
    {
      n: 1402,
      order: 1304,
      provider: 'cash',
      ref: 'cash_seed_1402',
      method: 'cash',
      amount: '596.00',
      tip: '0.00',
      status: 'captured',
      capturedAt: '2026-11-22T12:01:00Z',
    },
    {
      n: 1403,
      order: 1305,
      provider: 'cash',
      ref: 'cash_seed_1403',
      method: 'cash',
      amount: '724.50',
      tip: '20.00',
      status: 'captured',
      capturedAt: '2026-11-22T11:15:00Z',
    },
    {
      n: 1404,
      order: 1303,
      provider: 'razorpay',
      ref: 'pay_seed_1404',
      method: 'upi_qr',
      amount: '598.00',
      tip: '0.00',
      status: 'pending',
      capturedAt: null,
    },
    {
      n: 1405,
      order: 1301,
      provider: 'stripe',
      ref: 'pi_seed_1405',
      method: 'card',
      amount: '874.00',
      tip: '0.00',
      status: 'pending',
      capturedAt: null,
    },
  ] as const;

  for (const payment of paymentRows) {
    const order = orderRows.find((candidate) => candidate.n === payment.order);
    await db
      .insert(payments)
      .values({
        id: id(payment.n),
        orderId: id(payment.order),
        branchId: order?.branchId ?? BRANCH_1,
        provider: payment.provider,
        providerRef: payment.ref,
        method: payment.method,
        amount: payment.amount,
        tipAmount: payment.tip,
        status: payment.status,
        capturedAt: payment.capturedAt ? at(payment.capturedAt) : null,
      })
      .onConflictDoUpdate({
        target: payments.id,
        set: {
          status: payment.status,
          capturedAt: payment.capturedAt ? at(payment.capturedAt) : null,
        },
      });
  }

  for (const [n, label, amount, paymentN] of [
    [1406, 'Guest 1', '600.00', 1401],
    [1407, 'Guest 2', '596.00', 1402],
  ] as const) {
    await db
      .insert(billSplits)
      .values({
        id: id(n),
        orderId: id(1304),
        label,
        shareAmount: amount,
        paymentId: id(paymentN),
        status: 'paid',
      })
      .onConflictDoUpdate({ target: billSplits.id, set: { status: 'paid' } });
  }

  // ---- Approvals + human help ---------------------------------------------
  await db
    .insert(managerApprovals)
    .values({
      id: id(1501),
      branchId: BRANCH_1,
      orderId: id(1301),
      requestedBy: STAFF_IDS.waiter,
      action: 'void_item',
      payload: { line_id: id(1503), reason: 'guest changed mind' },
      status: 'pending',
    })
    .onConflictDoUpdate({ target: managerApprovals.id, set: { status: 'pending' } });

  await db
    .insert(humanHelpRequests)
    .values({
      id: id(1502),
      branchId: BRANCH_2,
      tableId: id(411),
      orderId: id(1303),
      reason: 'question about allergens',
      status: 'requested',
      requestedAt: at('2026-11-22T12:42:00Z'),
    })
    .onConflictDoUpdate({ target: humanHelpRequests.id, set: { status: 'requested' } });

  // ---- Shifts, time clock, schedules, tips --------------------------------
  await db
    .insert(shifts)
    .values({
      id: id(1601),
      branchId: BRANCH_1,
      staffId: STAFF_IDS.manager,
      openedAt: at('2026-11-22T09:00:00Z'),
      openingFloat: '500.00',
      status: 'open',
    })
    .onConflictDoUpdate({ target: shifts.id, set: { status: 'open' } });

  await db
    .insert(shifts)
    .values({
      id: id(1602),
      branchId: BRANCH_2,
      staffId: STAFF_IDS.manager,
      openedAt: at('2026-11-21T09:00:00Z'),
      closedAt: at('2026-11-21T23:00:00Z'),
      openingFloat: '500.00',
      countedCash: '1487.50',
      expectedCash: '1500.00',
      cashVariance: '-12.50',
      status: 'closed',
    })
    .onConflictDoUpdate({ target: shifts.id, set: { status: 'closed' } });

  for (const [n, staffId, clockIn, clockOut] of [
    [1701, STAFF_IDS.waiter, '2026-11-22T10:00:00Z', null],
    [1702, STAFF_IDS.chef, '2026-11-22T09:30:00Z', null],
  ] as const) {
    await db
      .insert(timeEntries)
      .values({
        id: id(n),
        staffId,
        branchId: BRANCH_1,
        clockIn: at(clockIn),
        clockOut: clockOut ? at(clockOut) : null,
      })
      .onConflictDoUpdate({
        target: timeEntries.id,
        set: { clockOut: clockOut ? at(clockOut) : null },
      });
  }

  await db
    .insert(schedules)
    .values({
      id: id(1801),
      branchId: BRANCH_1,
      staffId: STAFF_IDS.waiter,
      workDate: '2026-11-23',
      startAt: '10:00:00',
      endAt: '18:00:00',
      roleId: ROLE_IDS.waiter,
    })
    .onConflictDoNothing();

  for (const [n, staffId, amount] of [
    [1802, STAFF_IDS.waiter, '45.00'],
    [1803, STAFF_IDS.chef, '25.00'],
  ] as const) {
    await db
      .insert(tipPoolEntries)
      .values({ id: id(n), shiftId: id(1602), staffId, amount })
      .onConflictDoUpdate({ target: tipPoolEntries.id, set: { amount } });
  }

  // ---- Voice sessions + turns ---------------------------------------------
  const sessions = [
    {
      n: 1901,
      branchId: BRANCH_2,
      table: 411,
      locale: 'bn',
      outcome: 'converted',
      turns: 7,
      confidence: '0.923',
      latency: 12400,
      endedAt: '2026-11-22T12:39:00Z',
    },
    {
      n: 1902,
      branchId: BRANCH_2,
      table: 412,
      locale: 'bn',
      outcome: 'abandoned',
      turns: 2,
      confidence: '0.781',
      latency: 4200,
      endedAt: '2026-11-22T12:10:00Z',
    },
    {
      n: 1903,
      branchId: BRANCH_1,
      table: 403,
      locale: 'en',
      outcome: 'handoff',
      turns: 5,
      confidence: '0.856',
      latency: 9800,
      endedAt: '2026-11-22T11:00:00Z',
    },
  ] as const;

  for (const session of sessions) {
    await db
      .insert(voiceSessions)
      .values({
        id: id(session.n),
        branchId: session.branchId,
        tableId: id(session.table),
        locale: session.locale,
        outcome: session.outcome,
        turnCount: session.turns,
        sttConfidenceAvg: session.confidence,
        totalLatencyMs: session.latency,
        startedAt: at('2026-11-22T12:30:00Z'),
        endedAt: at(session.endedAt),
        consentRecording: false,
      })
      .onConflictDoUpdate({
        target: voiceSessions.id,
        set: { outcome: session.outcome, endedAt: at(session.endedAt) },
      });

    await db.delete(voiceTurns).where(sql`${voiceTurns.sessionId} = ${id(session.n)}`);
    await db.insert(voiceTurns).values([
      {
        sessionId: id(session.n),
        turnIdx: 0,
        role: 'guest',
        text:
          session.locale === 'bn' ? 'একটা চিকেন বিরিয়ানি চাই' : 'I would like a chicken biryani',
        intent: 'add_item',
        toolCalls: [{ name: 'add_to_cart', ok: true }],
        sttConfidence: session.confidence,
        latencyMs: { stt: 280, llm: 420, tts: 240 },
        occurredAt: at('2026-11-22T12:31:00Z'),
      },
      {
        sessionId: id(session.n),
        turnIdx: 1,
        role: 'agent',
        text: session.locale === 'bn' ? 'ঝাল কেমন হবে?' : 'How spicy would you like it?',
        intent: 'clarify',
        toolCalls: [],
        sttConfidence: null,
        latencyMs: { stt: 0, llm: 300, tts: 260 },
        occurredAt: at('2026-11-22T12:31:20Z'),
      },
    ]);
  }

  // ---- Platform: audit, webhook, outbox -----------------------------------
  await db.delete(auditLogs).where(sql`${auditLogs.action} like 'seed:%'`);
  await db.insert(auditLogs).values({
    orgId: ORG,
    branchId: BRANCH_2,
    actorId: STAFF_IDS.manager,
    actorRole: 'manager',
    action: 'seed:menu_item.updated',
    entity: 'menu_item',
    entityId: id(604),
    before: { is_available: true },
    after: { is_available: false },
    ip: '127.0.0.1',
  });

  await db
    .insert(webhookEvents)
    .values({
      provider: 'stripe',
      eventId: 'evt_seed_1401',
      payload: {
        id: 'evt_seed_1401',
        type: 'payment_intent.succeeded',
        data: { amount: '600.00' },
      },
    })
    .onConflictDoNothing();

  await db
    .delete(outboxEvents)
    .where(
      and(
        inArray(outboxEvents.eventType, ['menu.published', 'order.placed', 'payment.captured']),
        inArray(outboxEvents.aggregateId, [BRANCH_2, id(1301), id(1401)]),
      ),
    );
  await db.insert(outboxEvents).values([
    {
      branchId: BRANCH_2,
      aggregateType: 'menu_item',
      aggregateId: BRANCH_2,
      eventType: 'menu.published',
      payload: { branch_id: BRANCH_2, menu_version: 2 },
      occurredAt: at('2026-11-22T12:00:00Z'),
    },
    {
      branchId: BRANCH_1,
      aggregateType: 'order',
      aggregateId: id(1301),
      eventType: 'order.placed',
      payload: {
        order_id: id(1301),
        order_no: 'B1-0001',
        table_id: id(401),
        channel: 'qr',
        items: [
          {
            line_id: id(1306),
            name: 'Chicken Biryani',
            qty: 2,
            station: 'grill',
            notes: 'one without onion',
            allergy_callout: null,
            status: 'pending',
          },
        ],
        allergy_flags: [],
        totals: { subtotal: '760.00', tax: '38.00', total: '874.00' },
      },
      occurredAt: at('2026-11-22T12:15:00Z'),
    },
    {
      branchId: BRANCH_1,
      aggregateType: 'payment',
      aggregateId: id(1401),
      eventType: 'payment.captured',
      payload: {
        payment_id: id(1401),
        order_id: id(1304),
        amount: '600.00',
        tip_amount: '50.00',
        method: 'card',
        provider: 'stripe',
      },
      occurredAt: at('2026-11-22T12:00:00Z'),
      publishedAt: at('2026-11-22T12:00:01Z'),
    },
  ]);

  const counts = {
    organizations: await countRows(organizations),
    branches: await countRows(branches),
    staff: await countRows(staffUsers),
    menuItems: await countRows(menuItems),
    tables: await countRows(restaurantTables),
    orders: await countRows(orders),
    payments: await countRows(payments),
    voiceSessions: await countRows(voiceSessions),
    outbox: await countRows(outboxEvents),
  };

  console.log('seed complete', counts);
  console.log(`dev staff password: ${DEV_PASSWORD}`);
}

export async function runSeed(): Promise<void> {
  try {
    await seedData();
    // Drizzle-only tables/columns (cart, print, persona flags) live in extras.
    await import('./seed-extras.js');
  } finally {
    await closeDatabase(db);
  }
}

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  await runSeed();
}
