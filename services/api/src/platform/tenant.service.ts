import { Inject, Injectable } from '@nestjs/common';
import type { Prisma, PrismaClient } from '@prisma/client';
import type { DatabaseClient, TenantContext, Transaction } from '@rms/db/drizzle';
import { withTenant as withDrizzleTenant } from '@rms/db/drizzle';
import { withTenantClient } from '@rms/db';
import { DATABASE, PRISMA } from '../config/tokens.js';
import { currentRequestContext } from './request-context.js';
import { forbidden } from './problems.js';

/**
 * Tenant-scoped transactions (ADR-004, ADR-011).
 *
 * Every query against a tenant table must run inside `transaction()` so the
 * `rms.org_id` / `rms.branch_ids` settings come from verified token claims and are
 * transaction-local. A missing tenant is a programming error, not an empty result.
 *
 * `transactionFor` is the Prisma surface still used by unported modules;
 * `drizzleTransactionFor` is the target surface and delegates to `withTenant`.
 */
@Injectable()
export class TenantService {
  constructor(
    @Inject(PRISMA) private readonly prisma: PrismaClient,
    @Inject(DATABASE) private readonly db: DatabaseClient,
  ) {}

  get client(): PrismaClient {
    return this.prisma;
  }

  /** Drizzle client for non-transactional reads that still need RLS (rare). */
  get drizzle(): DatabaseClient {
    return this.db;
  }

  currentTenant(): TenantContext {
    const tenant = currentRequestContext()?.tenant;
    if (!tenant) throw forbidden('Request is not bound to a tenant');
    return tenant;
  }

  async transaction<T>(fn: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
    return this.transactionFor(this.currentTenant(), fn);
  }

  async transactionFor<T>(
    tenant: TenantContext,
    fn: (tx: Prisma.TransactionClient) => Promise<T>,
  ): Promise<T> {
    return withTenantClient(this.prisma, tenant, fn);
  }

  /** Drizzle equivalent: `set_config(..., true)` is applied by `withTenant`. */
  async drizzleTransactionFor<T>(
    tenant: TenantContext,
    fn: (tx: Transaction) => Promise<T>,
  ): Promise<T> {
    return withDrizzleTenant(this.db, tenant, fn);
  }
}
