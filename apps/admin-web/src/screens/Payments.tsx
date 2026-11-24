import type {
  BranchPaymentMethod,
  BranchPaymentMethodsResponse,
  PutBranchPaymentMethodsRequest,
} from '@rms/shared-types';
import { Badge, Button, Card, ErrorState, Field, Skeleton, problemText } from '@rms/ui-kit';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { api } from '../api.js';
import { useAdmin } from '../state.js';

/**
 * A.2 (CUS-04): the restaurant owns the payment QR. No gateway - upload the
 * bKash/Nagad/bank QR that guests scan, and staff confirms the transfer.
 */
interface DraftMethod {
  label: string;
  account_name: string;
  account_number: string;
  note: string;
  qr_image: string;
  is_active: boolean;
}

const EMPTY: DraftMethod = {
  label: '',
  account_name: '',
  account_number: '',
  note: '',
  qr_image: '',
  is_active: true,
};

async function fileToDataUrl(file: File): Promise<string> {
  if (!file.type.startsWith('image/')) throw new Error('Choose a PNG, JPEG or WebP image.');
  const bitmap = await createImageBitmap(file);
  const max = 512;
  const scale = Math.min(1, max / Math.max(bitmap.width, bitmap.height));
  const width = Math.max(1, Math.round(bitmap.width * scale));
  const height = Math.max(1, Math.round(bitmap.height * scale));
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext('2d');
  if (!context) throw new Error('Could not read the image.');
  context.drawImage(bitmap, 0, 0, width, height);
  const png = canvas.toDataURL('image/png');
  if (png.length <= 96_000) return png;
  const webp = canvas.toDataURL('image/webp', 0.9);
  if (webp.length <= 96_000) return webp;
  throw new Error('That image is too large even after resizing. Use a smaller QR image.');
}

export function PaymentsScreen(): JSX.Element {
  const { branchId } = useAdmin();
  const queryClient = useQueryClient();
  const [drafts, setDrafts] = useState<DraftMethod[]>([]);
  const [draft, setDraft] = useState<DraftMethod>(EMPTY);
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const methods = useQuery({
    queryKey: ['payment-methods', branchId],
    queryFn: () => api.get<BranchPaymentMethodsResponse>(`/a/branches/${branchId}/payment-methods`),
    enabled: Boolean(branchId),
  });

  useEffect(() => {
    if (!methods.data) return;
    setDrafts(
      (methods.data.methods as BranchPaymentMethod[]).map((method) => ({
        label: method.label,
        account_name: method.account_name ?? '',
        account_number: method.account_number ?? '',
        note: method.note ?? '',
        qr_image: method.qr_image,
        is_active: method.is_active,
      })),
    );
  }, [methods.data]);

  if (methods.isPending) {
    return (
      <div className="admin-shell space-y-4 pt-6">
        <Skeleton lines={4} />
      </div>
    );
  }
  if (methods.isError) {
    return (
      <div className="admin-shell pt-6">
        <ErrorState
          message="Payment QR settings unavailable."
          onRetry={() => void methods.refetch()}
        />
      </div>
    );
  }

  const save = async (): Promise<void> => {
    setBusy(true);
    setMessage(null);
    try {
      const body: PutBranchPaymentMethodsRequest = {
        methods: drafts.map((method, index) => ({
          label: method.label.trim(),
          account_name: method.account_name.trim() || null,
          account_number: method.account_number.trim() || null,
          note: method.note.trim() || null,
          qr_image: method.qr_image,
          is_active: method.is_active,
          sort: index,
        })),
      };
      await api.put(`/a/branches/${branchId}/payment-methods`, body);
      await queryClient.invalidateQueries({ queryKey: ['payment-methods', branchId] });
      setMessage('Payment QR codes saved.');
    } catch (caught) {
      setMessage(problemText(caught));
    } finally {
      setBusy(false);
    }
  };

  const addDraft = (): void => {
    if (!draft.label.trim() || !draft.qr_image) {
      setMessage('A label and a QR image are required.');
      return;
    }
    setDrafts((current) => [...current, draft]);
    setDraft(EMPTY);
    setMessage(null);
  };

  return (
    <div className="admin-shell space-y-6 pt-6">
      <header className="space-y-1">
        <p className="m-0 text-xs uppercase tracking-[0.25em] text-muted">Payments</p>
        <h1 className="rms-display m-0 text-4xl">Payment QR codes</h1>
        <p className="m-0 text-sm text-muted">
          Upload the bKash / Nagad / bank QR your guests should scan. No gateway is used - a waiter
          confirms the transfer before the order closes.
        </p>
      </header>

      {message ? (
        <p className="m-0 text-sm text-muted" role="status">
          {message}
        </p>
      ) : null}

      <Card className="space-y-4 p-4">
        <h2 className="m-0 text-sm uppercase tracking-[0.18em] text-muted">Add a method</h2>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Label (bKash, Nagad, bank)">
            <input
              className="rms-input"
              value={draft.label}
              maxLength={80}
              onChange={(event) => setDraft({ ...draft, label: event.target.value })}
              placeholder="bKash"
            />
          </Field>
          <Field label="Account name">
            <input
              className="rms-input"
              value={draft.account_name}
              maxLength={120}
              onChange={(event) => setDraft({ ...draft, account_name: event.target.value })}
              placeholder="RMS Restaurant"
            />
          </Field>
          <Field label="Account / merchant number">
            <input
              className="rms-input"
              value={draft.account_number}
              maxLength={64}
              onChange={(event) => setDraft({ ...draft, account_number: event.target.value })}
              placeholder="017XXXXXXXX"
            />
          </Field>
          <Field label="Instruction for the guest">
            <input
              className="rms-input"
              value={draft.note}
              maxLength={300}
              onChange={(event) => setDraft({ ...draft, note: event.target.value })}
              placeholder="Scan, pay the exact amount, then tap I have paid"
            />
          </Field>
        </div>

        <div className="flex flex-wrap items-end gap-3">
          <label className="rms-label">
            QR image
            <input
              type="file"
              accept="image/png,image/jpeg,image/webp"
              className="mt-1 block text-sm"
              onChange={(event) => {
                const file = event.target.files?.[0];
                if (!file) return;
                void fileToDataUrl(file)
                  .then((qr_image) => setDraft((current) => ({ ...current, qr_image })))
                  .catch((error: unknown) =>
                    setMessage(error instanceof Error ? error.message : 'Could not read image.'),
                  );
              }}
            />
          </label>
          {draft.qr_image ? (
            <img
              src={draft.qr_image}
              alt="QR preview"
              className="h-28 w-28 rounded-lg border border-line bg-white object-contain p-1"
            />
          ) : null}
          <Button variant="ghost" onClick={addDraft}>
            Add method
          </Button>
        </div>
      </Card>

      <div className="space-y-3">
        {drafts.length === 0 ? (
          <Card className="p-4 text-sm text-muted">
            No payment QR yet. Guests will be asked to pay a waiter until one is added.
          </Card>
        ) : (
          drafts.map((method, index) => (
            <Card
              key={`${method.label}-${index}`}
              className="flex flex-wrap items-center gap-4 p-4"
            >
              <img
                src={method.qr_image}
                alt={`${method.label} QR`}
                className="h-24 w-24 rounded-lg border border-line bg-white object-contain p-1"
              />
              <div className="min-w-[12rem] flex-1">
                <p className="m-0 font-semibold">{method.label}</p>
                <p className="m-0 text-xs text-muted">
                  {[method.account_name, method.account_number].filter(Boolean).join(' · ') ||
                    'No account details'}
                </p>
                {method.note ? <p className="m-0 text-xs text-muted">{method.note}</p> : null}
              </div>
              <Badge tone={method.is_active ? 'ok' : 'neutral'}>
                {method.is_active ? 'active' : 'hidden'}
              </Badge>
              <Button
                variant="ghost"
                onClick={() =>
                  setDrafts((current) =>
                    current.map((entry, position) =>
                      position === index ? { ...entry, is_active: !entry.is_active } : entry,
                    ),
                  )
                }
              >
                {method.is_active ? 'Hide' : 'Show'}
              </Button>
              <Button
                variant="danger"
                onClick={() => setDrafts((current) => current.filter((_, p) => p !== index))}
              >
                Remove
              </Button>
            </Card>
          ))
        )}
      </div>

      <div className="flex items-center gap-2">
        <Button size="lg" disabled={busy} onClick={() => void save()}>
          {busy ? 'Saving.' : 'Save payment QR codes'}
        </Button>
        <Button variant="ghost" onClick={() => void methods.refetch()}>
          Reset
        </Button>
      </div>
    </div>
  );
}
