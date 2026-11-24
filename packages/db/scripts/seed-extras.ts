/**
 * Stage-1 demo extras for the new Drizzle tables. Safe to run twice.
 * The legacy Prisma seed remains the source of the core fixture until the
 * seed is fully ported; this fills the spec-readiness additions.
 */
import './load-env.js';
import { eq, sql } from 'drizzle-orm';
import { createDatabase, closeDatabase } from '../src/client.js';
import { branches, branchMenuOverrides, printJobs } from '../src/schema/index.js';

const id = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const BRANCH_1 = id(11);
const BRANCH_2 = id(12);

const db = createDatabase({
  connectionString: process.env.MIGRATE_DATABASE_URL ?? process.env.DATABASE_URL,
  applicationName: 'rms-seed-extras',
});

try {
  await db
    .update(branches)
    .set({ supportedLocales: ['en', 'bn'], voiceConfigVersion: 1 })
    .where(eq(branches.id, BRANCH_1));

  await db
    .update(branches)
    .set({ supportedLocales: ['bn', 'en'], voiceConfigVersion: 1 })
    .where(eq(branches.id, BRANCH_2));

  // Demo 86 with an audit-friendly timestamp (item 604 is already unavailable).
  await db.update(branchMenuOverrides).set({
    soldOutAt: sql`coalesce(${branchMenuOverrides.soldOutAt}, now())`,
    restoredAt: null,
    reason: 'demo 86 — kitchen countdown',
  }).where(sql`${branchMenuOverrides.branchId} = ${BRANCH_2}::uuid
              and ${branchMenuOverrides.menuItemId} = ${id(604)}::uuid`);

  await db
    .insert(printJobs)
    .values({
      id: id(9001),
      branchId: BRANCH_1,
      orderId: id(1301),
      kind: 'kot_new',
      station: 'grill',
      status: 'printed',
      attempts: 1,
      printerTarget: 'tcp://demo-printer:9100',
      requestedBy: null,
      printedAt: new Date('2026-11-23T12:00:05Z'),
    })
    .onConflictDoNothing();

  console.log('seed extras complete');
} finally {
  await closeDatabase(db);
}
