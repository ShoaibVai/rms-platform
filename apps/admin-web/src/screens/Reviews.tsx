import type { Review } from '@rms/shared-types';
import { Badge, Button, Card, EmptyState, ErrorState, Skeleton, problemText } from '@rms/ui-kit';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { api } from '../api.js';
import { useAdmin } from '../state.js';

const FILTERS = ['', 'new', 'replied', 'recovered', 'closed'] as const;

const TONE: Record<Review['status'], 'neutral' | 'ok' | 'warn' | 'danger'> = {
  new: 'warn',
  replied: 'ok',
  recovered: 'ok',
  closed: 'neutral',
};

/** MGT-13 / UI-38 / SCR-16: unified review inbox with a private recovery flow. */
export function ReviewsScreen(): JSX.Element {
  const { branchId } = useAdmin();
  const queryClient = useQueryClient();
  const [filter, setFilter] = useState('');
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [message, setMessage] = useState<string | null>(null);

  const reviews = useQuery({
    queryKey: ['reviews', branchId, filter],
    queryFn: () =>
      api.get<{ reviews: Review[] }>(
        `/a/branches/${branchId}/reviews${filter ? `?status=${filter}` : ''}`,
      ),
    enabled: Boolean(branchId),
  });

  if (reviews.isPending) {
    return (
      <div className="admin-shell space-y-4 pt-6">
        <Skeleton lines={4} />
      </div>
    );
  }
  if (reviews.isError || !reviews.data) {
    return (
      <div className="admin-shell pt-6">
        <ErrorState message="Reviews unavailable." onRetry={() => void reviews.refetch()} />
      </div>
    );
  }

  const update = async (review: Review, status: Review['status'], note?: string): Promise<void> => {
    setMessage(null);
    try {
      await api.patch(`/a/branches/${branchId}/reviews/${review.id}`, {
        status,
        ...(note !== undefined ? { recovery_note: note || null } : {}),
      });
      setMessage('Review updated.');
      await queryClient.invalidateQueries({ queryKey: ['reviews', branchId] });
    } catch (caught) {
      setMessage(problemText(caught));
    }
  };

  return (
    <div className="admin-shell space-y-5 pt-6">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div className="space-y-1">
          <p className="m-0 text-xs uppercase tracking-[0.25em] text-muted">Reputation</p>
          <h1 className="rms-display m-0 text-4xl">Review inbox</h1>
          <p className="m-0 text-sm text-muted">
            {reviews.data.reviews.length} reviews · negative ones get a private recovery note
          </p>
        </div>
        <div className="flex flex-wrap gap-1" role="group" aria-label="Review status filter">
          {FILTERS.map((value) => (
            <button
              key={value || 'all'}
              type="button"
              className="rms-chip"
              aria-pressed={filter === value}
              onClick={() => setFilter(value)}
            >
              {value || 'all'}
            </button>
          ))}
        </div>
      </header>

      {message ? (
        <p className="m-0 text-sm text-muted" role="status">
          {message}
        </p>
      ) : null}

      {reviews.data.reviews.length === 0 ? (
        <EmptyState
          title="No reviews yet"
          hint="Guests see a one-tap review prompt after payment."
        />
      ) : (
        <div className="space-y-3">
          {reviews.data.reviews.map((review) => (
            <Card key={review.id} className="space-y-3 p-4">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div>
                  <p className="m-0 text-lg" aria-label={`${review.rating} out of 5`}>
                    {'★'.repeat(review.rating)}
                    <span className="text-muted">{'☆'.repeat(5 - review.rating)}</span>
                  </p>
                  <p className="m-0 text-xs text-muted">
                    {review.order_no ?? 'Imported'} · {review.guest_name ?? 'Anonymous'} ·{' '}
                    {review.channel} · {new Date(review.created_at).toLocaleString()}
                  </p>
                  {review.comment ? <p className="m-0 text-sm">“{review.comment}”</p> : null}
                </div>
                <Badge tone={TONE[review.status]}>{review.status}</Badge>
              </div>

              <textarea
                className="rms-textarea"
                rows={2}
                maxLength={2_000}
                placeholder="Private recovery note (not shown to the guest)"
                value={notes[review.id] ?? review.recovery_note ?? ''}
                onChange={(event) =>
                  setNotes((current) => ({ ...current, [review.id]: event.target.value }))
                }
              />

              <div className="flex flex-wrap gap-2">
                <Button
                  variant="ghost"
                  onClick={() => void update(review, 'replied', notes[review.id])}
                >
                  Mark replied
                </Button>
                <Button onClick={() => void update(review, 'recovered', notes[review.id])}>
                  Recovery done
                </Button>
                <Button
                  variant="ghost"
                  onClick={() => void update(review, 'closed', notes[review.id])}
                >
                  Close
                </Button>
              </div>
            </Card>
          ))}
        </div>
      )}
    </div>
  );
}
