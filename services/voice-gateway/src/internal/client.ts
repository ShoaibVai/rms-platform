import { z } from 'zod';
import {
  cartCheckoutResponseSchema,
  cartSchema,
  voiceMenuContextResponseSchema,
  voiceSessionBootstrapResponseSchema,
  voiceSessionEndResponseSchema,
  voiceTurnResponseSchema,
} from '@rms/shared-types';
import type {
  Cart,
  CartCheckoutResponse,
  VoiceFunnelEventRequest,
  VoiceMenuContextResponse,
  VoiceSessionBootstrapResponse,
  VoiceSessionEndRequest,
  VoiceSessionEndResponse,
  VoiceTurnRequest,
  VoiceTurnResponse,
} from '@rms/shared-types';

export class InternalApiError extends Error {
  constructor(
    readonly status: number,
    readonly detail: string,
    readonly body: unknown,
  ) {
    super(`internal api ${status}: ${detail}`);
    this.name = 'InternalApiError';
  }

  get suggestions(): string[] {
    const body = this.body as { suggestions?: unknown } | null;
    return Array.isArray(body?.suggestions)
      ? body.suggestions.filter((value): value is string => typeof value === 'string')
      : [];
  }
}

/**
 * The voice-gateway's only outbound boundary: `/i` with the service token.
 * No ORM, no connection string and no tenant SQL — ADR-005.
 */
export class InternalClient {
  constructor(
    private readonly baseUrl: string,
    private readonly serviceToken: string,
  ) {}

  private async request<S extends z.ZodTypeAny>(
    schema: S,
    path: string,
    options: { method?: string; body?: unknown } = {},
  ): Promise<z.output<S>> {
    const response = await fetch(`${this.baseUrl}${path}`, {
      method: options.method ?? 'GET',
      headers: {
        authorization: `Bearer ${this.serviceToken}`,
        ...(options.body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
      signal: AbortSignal.timeout(10_000),
    });

    const text = await response.text();
    let body: unknown = null;
    try {
      body = text ? JSON.parse(text) : null;
    } catch {
      body = text;
    }

    if (!response.ok) {
      const problem = body as { detail?: string; title?: string } | null;
      throw new InternalApiError(
        response.status,
        problem?.detail ?? problem?.title ?? 'internal api error',
        body,
      );
    }

    const parsed = schema.safeParse(body);
    if (!parsed.success) {
      throw new InternalApiError(
        502,
        `internal api contract mismatch: ${parsed.error.issues
          .map((issue) => issue.path.join('.'))
          .join(', ')}`,
        body,
      );
    }
    return parsed.data;
  }

  bootstrap(guestToken: string, locale?: string): Promise<VoiceSessionBootstrapResponse> {
    return this.request(voiceSessionBootstrapResponseSchema, '/voice/sessions', {
      method: 'POST',
      body: { guest_token: guestToken, ...(locale ? { locale } : {}) },
    });
  }

  menuContext(sessionId: string): Promise<VoiceMenuContextResponse> {
    return this.request(
      voiceMenuContextResponseSchema,
      `/voice/sessions/${sessionId}/menu-context`,
    );
  }

  appendTurn(sessionId: string, turn: VoiceTurnRequest): Promise<VoiceTurnResponse> {
    return this.request(voiceTurnResponseSchema, `/voice/sessions/${sessionId}/turns`, {
      method: 'POST',
      body: turn,
    });
  }

  reportEvent(sessionId: string, event: VoiceFunnelEventRequest): Promise<{ event_id: number }> {
    return this.request(
      z.object({ event_id: z.number().int().nonnegative() }),
      `/voice/sessions/${sessionId}/events`,
      { method: 'POST', body: event },
    );
  }

  endSession(sessionId: string, body: VoiceSessionEndRequest): Promise<VoiceSessionEndResponse> {
    return this.request(voiceSessionEndResponseSchema, `/voice/sessions/${sessionId}/end`, {
      method: 'POST',
      body,
    });
  }

  getCart(guestSessionId: string): Promise<Cart> {
    return this.request(cartSchema, `/cart?guest_session_id=${encodeURIComponent(guestSessionId)}`);
  }

  addItem(input: {
    guestSessionId: string;
    menuItemId: string;
    qty: number;
    modifierIds?: string[];
    notes?: string | null;
  }): Promise<Cart> {
    return this.request(cartSchema, '/cart/items', {
      method: 'POST',
      body: {
        guest_session_id: input.guestSessionId,
        menu_item_id: input.menuItemId,
        qty: input.qty,
        modifier_ids: input.modifierIds ?? [],
        notes: input.notes ?? null,
      },
    });
  }

  patchItem(input: {
    guestSessionId: string;
    lineId: string;
    qty?: number;
    notes?: string | null;
  }): Promise<Cart> {
    return this.request(cartSchema, `/cart/items/${input.lineId}`, {
      method: 'PATCH',
      body: {
        guest_session_id: input.guestSessionId,
        ...(input.qty === undefined ? {} : { qty: input.qty }),
        ...(input.notes === undefined ? {} : { notes: input.notes }),
      },
    });
  }

  removeItem(input: { guestSessionId: string; lineId: string }): Promise<Cart> {
    return this.request(
      cartSchema,
      `/cart/items/${input.lineId}?guest_session_id=${encodeURIComponent(input.guestSessionId)}`,
      { method: 'DELETE' },
    );
  }

  searchMenu(
    guestSessionId: string,
    query: string,
  ): Promise<{ items: Array<Record<string, unknown>> }> {
    return this.request(
      z.object({ items: z.array(z.record(z.unknown())) }),
      `/menu/search?guest_session_id=${encodeURIComponent(guestSessionId)}&q=${encodeURIComponent(query)}`,
    );
  }

  suggestions(guestSessionId: string): Promise<{ items: Array<Record<string, unknown>> }> {
    return this.request(
      z.object({ items: z.array(z.record(z.unknown())) }),
      `/menu/suggestions?guest_session_id=${encodeURIComponent(guestSessionId)}`,
    );
  }

  setFilters(
    guestSessionId: string,
    filters: Record<string, unknown>,
  ): Promise<{ guest_session_id: string; filters: Record<string, unknown> }> {
    return this.request(
      z.object({
        guest_session_id: z.string().uuid(),
        filters: z.record(z.unknown()),
      }),
      '/cart/filters',
      { method: 'POST', body: { guest_session_id: guestSessionId, filters } },
    );
  }

  itemDetail(
    guestSessionId: string,
    itemId: string,
  ): Promise<{ item: Record<string, unknown>; modifier_groups: unknown[] }> {
    return this.request(
      z.object({ item: z.record(z.unknown()), modifier_groups: z.array(z.unknown()) }),
      `/menu/items/${itemId}?guest_session_id=${encodeURIComponent(guestSessionId)}`,
    );
  }

  humanHelp(guestSessionId: string, reason: string): Promise<Record<string, unknown>> {
    return this.request(z.record(z.unknown()), '/human-help', {
      method: 'POST',
      body: { guest_session_id: guestSessionId, reason },
    });
  }

  /**
   * ADR-013 §5: the api reads the durable draft, so the gateway only sends the
   * version it last applied. A stale version is a `409 stale-cart`.
   */
  checkout(input: { guestSessionId: string; cartVersion: number }): Promise<CartCheckoutResponse> {
    return this.request(cartCheckoutResponseSchema, '/cart/checkout', {
      method: 'POST',
      body: {
        guest_session_id: input.guestSessionId,
        cart_version: input.cartVersion,
      },
    });
  }
}
