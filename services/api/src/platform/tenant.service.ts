import { Inject, Injectable } from '@nestjs/common';
import type { DatabaseClient, TenantContext, Transaction } from '@rms/db/drizzle';
import { withTenant as withDrizzleTenant } from '@rms/db/drizzle';
import { DATABASE } from '../config/tokens.js';
import { currentRequestContext } from './request-context.js';
import { forbidden } from './problems.js';

/**
 * Tenant-scoped transactions (ADR-004, ADR-011).
 *
 * Every query against a tenant table must run inside `drizzleTransactionFor` so the
 * `rms.org_id` / `rms.branch_ids` settings come from verified token claims and are
 * transaction-local. A missing tenant is a programming error, not an empty result.
 */
@Injectable()
export class TenantService {
  constructor(@Inject(DATABASE) private readonly db: DatabaseClient) {}

  /** Drizzle client for non-transactional reads that still need RLS (rare). */
  get drizzle(): DatabaseClient {
    return this.db;
  }

  currentTenant(): TenantContext {
    const tenant = currentRequestContext()?.tenant;
    if (!tenant) throw forbidden('Request is not bound to a tenant');
    return tenant;
  }

  /** `set_config(..., true)` is applied by `withTenant`; there is no other entry point. */
  async drizzleTransactionFor<T>(
    tenant: TenantContext,
    fn: (tx: Transaction) => Promise<T>,
  ): Promise<T> {
    return withDrizzleTenant(this.db, tenant, fn);
  }
}
