import {
  kdsReprintResponseSchema,
  printJobsResponseSchema,
  type KdsReprintResponse,
  type PrintJob,
  type PrintJobsResponse,
} from '@rms/shared-types';
import type { ApiClient } from './api.js';

/**
 * KOT print ledger client (ADR-014, OPS-09/UI-25).
 *
 * The API only *reads* the ledger; `worker-kot-print` owns every transition
 * after `queued`, so a surface polls (or refetches) until the job settles rather
 * than assuming a print succeeded. A printer outage must never block the KDS.
 */

export interface PrintJobClient {
  /** `GET /a/branches/:id/print-jobs` — requires `kds.bump` (chef/expo/manager). */
  list(branchId: string, limit?: number): Promise<PrintJobsResponse>;
  /** `POST /s/kds/tickets/:orderId/reprint` — 202 with the queued job id. */
  reprint(orderId: string): Promise<KdsReprintResponse>;
}

export function createPrintJobClient(api: ApiClient): PrintJobClient {
  return {
    list: async (branchId, limit = 50) =>
      printJobsResponseSchema.parse(
        await api.get(`/a/branches/${encodeURIComponent(branchId)}/print-jobs?limit=${limit}`),
      ),
    reprint: async (orderId) =>
      kdsReprintResponseSchema.parse(
        await api.post(`/s/kds/tickets/${encodeURIComponent(orderId)}/reprint`),
      ),
  };
}

const SETTLED = new Set<PrintJob['status']>(['printed', 'partial', 'failed', 'skipped']);

/** `queued`/`printing` are the in-flight states; the worker owns the rest. */
export function isPrintJobSettled(job: PrintJob): boolean {
  return SETTLED.has(job.status);
}

export function printJobStatusTone(
  status: PrintJob['status'],
): 'neutral' | 'ok' | 'warn' | 'danger' {
  switch (status) {
    case 'queued':
    case 'printing':
    case 'partial':
      return 'warn';
    case 'printed':
      return 'ok';
    case 'failed':
      return 'danger';
    case 'skipped':
      return 'neutral';
  }
}
