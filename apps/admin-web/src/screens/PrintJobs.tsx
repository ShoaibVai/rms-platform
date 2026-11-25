import type { PrintJob } from '@rms/shared-types';
import {
  Badge,
  Card,
  Skeleton,
  createPrintJobClient,
  printJobStatusTone,
  problemText,
} from '@rms/ui-kit';
import { useQuery } from '@tanstack/react-query';
import { api } from '../api.js';

/** OPS-09 / UI-25: the KOT ledger is read-only here; `worker-kot-print` owns it. */
const printClient = createPrintJobClient(api);

export function PrintJobsPanel({ branchId }: { branchId: string }): JSX.Element {
  const jobs = useQuery({
    queryKey: ['print-jobs', branchId],
    queryFn: () => printClient.list(branchId, 25),
    enabled: Boolean(branchId),
    refetchInterval: 15_000,
  });

  return (
    <Card className="space-y-2 p-4" data-testid="print-jobs-panel">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="m-0 text-sm uppercase tracking-[0.18em] text-muted">Print jobs</h2>
        <span className="text-xs text-muted">KOT ledger · read-only</span>
      </div>

      {jobs.isPending ? <Skeleton lines={3} /> : null}
      {jobs.isError ? (
        <p className="m-0 text-sm text-muted" role="status">
          Print ledger unavailable: {problemText(jobs.error)}
        </p>
      ) : null}
      {jobs.data?.jobs.length === 0 ? (
        <p className="m-0 text-sm text-muted">No print jobs yet.</p>
      ) : null}

      {jobs.data && jobs.data.jobs.length > 0 ? (
        <div className="overflow-x-auto">
          <table className="admin-table" data-testid="print-jobs-table">
            <thead>
              <tr>
                <th>Created</th>
                <th>Job</th>
                <th>Order</th>
                <th>Status</th>
                <th>Attempts</th>
                <th>Error</th>
              </tr>
            </thead>
            <tbody>
              {jobs.data.jobs.map((job) => (
                <tr key={job.id}>
                  <td className="text-xs">{new Date(job.created_at).toLocaleString()}</td>
                  <td className="text-xs">
                    {job.kind}
                    {job.station ? ` · ${job.station}` : ''}
                  </td>
                  <td className="text-xs">{job.order_id ? job.order_id.slice(0, 8) : '—'}</td>
                  <td>
                    <Badge tone={printJobStatusTone(job.status)}>{job.status}</Badge>
                  </td>
                  <td className="text-xs">{job.attempts}</td>
                  <td className="text-xs text-muted">
                    {job.last_error ? <span title={job.last_error}>{summarize(job)}</span> : '—'}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
    </Card>
  );
}

function summarize(job: PrintJob): string {
  const text = job.last_error ?? '';
  return text.length > 60 ? `${text.slice(0, 60)}…` : text;
}
