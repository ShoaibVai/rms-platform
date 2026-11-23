import type { QrSheetResponse } from '@rms/shared-types';
import { Button, Card, ErrorState, Skeleton } from '@rms/ui-kit';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { api } from '../api.js';
import { useAdmin } from '../state.js';

export function QrSheetScreen(): JSX.Element {
  const { branchId } = useAdmin();
  const [format, setFormat] = useState<'png' | 'pdf'>('png');
  const [copied, setCopied] = useState<string | null>(null);

  const sheet = useQuery({
    queryKey: ['qr-sheet', branchId, format],
    queryFn: () => api.get<QrSheetResponse>(`/a/branches/${branchId}/qr-sheet?format=${format}`),
    enabled: Boolean(branchId),
  });

  if (sheet.isPending) {
    return (
      <div className="admin-shell space-y-4 pt-6">
        <Skeleton lines={4} />
      </div>
    );
  }
  if (sheet.isError || !sheet.data) {
    return (
      <div className="admin-shell pt-6">
        <ErrorState message="QR sheet unavailable." onRetry={() => void sheet.refetch()} />
      </div>
    );
  }

  return (
    <div className="admin-shell space-y-4 pt-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="rms-display m-0 text-3xl">Table QR codes</h1>
          <p className="m-0 text-sm text-muted">
            Print one per table; the code opens the guest PWA.
          </p>
        </div>
        <div className="flex gap-2">
          <button
            type="button"
            className="rms-chip"
            aria-pressed={format === 'png'}
            onClick={() => setFormat('png')}
          >
            PNG
          </button>
          <button
            type="button"
            className="rms-chip"
            aria-pressed={format === 'pdf'}
            onClick={() => setFormat('pdf')}
          >
            PDF
          </button>
        </div>
      </div>

      <Card className="space-y-3 p-4">
        <p className="m-0 text-xs uppercase tracking-[0.18em] text-muted">Sheet</p>
        <a
          className="rms-btn rms-btn--ghost"
          href={sheet.data.url}
          target="_blank"
          rel="noreferrer"
        >
          Open {sheet.data.format.toUpperCase()} sheet
        </a>
      </Card>

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {sheet.data.tables.map((table) => (
          <Card key={table.table_id} className="space-y-2 p-3">
            <div className="flex items-center justify-between">
              <p className="rms-display m-0 text-xl">{table.label}</p>
              <Button
                variant="ghost"
                onClick={() => {
                  void navigator.clipboard
                    ?.writeText(table.qr_url)
                    .then(() => setCopied(table.table_id));
                }}
              >
                {copied === table.table_id ? 'Copied' : 'Copy link'}
              </Button>
            </div>
            <p className="m-0 break-all text-xs text-muted">{table.qr_url}</p>
          </Card>
        ))}
      </div>
      {copied ? (
        <p className="m-0 text-sm text-muted" role="status">
          Link copied.
        </p>
      ) : null}
    </div>
  );
}
