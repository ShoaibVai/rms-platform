import { Inject, Injectable } from '@nestjs/common';
import type { Prisma, PrismaClient } from '@prisma/client';
import type { TenantContext } from '@rms/db';
import { withTenantClient } from '@rms/db';
import { PRISMA } from '../config/tokens.js';
import { currentRequestContext } from './request-context.js';
import { forbidden } from './problems.js';

/**
 * Tenant-scoped transactions (ADR-004).
 *
 * Every query against a tenant table must run inside `transaction()` so the
 * `rms.org_id` / `rms.branch_ids` settings come from verified token claims and are
 * transaction-local. A missing tenant is a programming error, not an empty result.
 */
@Injectable()
export class TenantService {
  constructor(@Inject(PRISMA) private readonly prisma: PrismaClient) {}

  get client(): PrismaClient {
    return this.prisma;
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
}
