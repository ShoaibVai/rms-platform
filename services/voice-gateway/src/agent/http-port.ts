import type {
  AgentAvailability,
  AgentBrowseResult,
  AgentHandoffResult,
  AgentMenuItem,
  AgentToolPort,
} from '@rms/ai';
import type { Cart, CartCheckoutResponse } from '@rms/shared-types';
import type { InternalClient } from '../internal/client.js';

interface RawMenuItem {
  id?: unknown;
  name?: unknown;
  price?: unknown;
  dietary_tags?: unknown;
  allergens?: unknown;
}

function asStrings(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((entry): entry is string => typeof entry === 'string')
    : [];
}

function toBrowseItem(item: RawMenuItem): AgentBrowseResult['items'][number] | null {
  if (
    typeof item.id !== 'string' ||
    typeof item.name !== 'string' ||
    typeof item.price !== 'string'
  ) {
    return null;
  }
  return {
    id: item.id,
    name: item.name,
    price: item.price,
    dietary_tags: asStrings(item.dietary_tags),
    allergens: asStrings(item.allergens),
  };
}

/**
 * Voice-gateway implementation of the agent port. It calls `/i` with the
 * service token and never touches the database (ADR-005/ADR-012).
 */
export class HttpAgentToolPort implements AgentToolPort {
  private allergyFlags: string[] = [];

  constructor(
    private readonly client: InternalClient,
    private readonly guestSessionId: string,
    private readonly menu: AgentMenuItem[],
  ) {}

  async browseMenu(input: {
    query?: string;
    categoryId?: string;
    dietary?: string[];
  }): Promise<AgentBrowseResult> {
    const response = input.query
      ? await this.client.searchMenu(this.guestSessionId, input.query)
      : await this.client.suggestions(this.guestSessionId);
    const items = response.items
      .map((item) => toBrowseItem(item as RawMenuItem))
      .filter((item): item is AgentBrowseResult['items'][number] => item !== null);
    const filtered = input.dietary?.length
      ? items.filter((item) => input.dietary?.every((tag) => item.dietary_tags.includes(tag)))
      : items;
    return {
      items: filtered.slice(0, 12),
      highlight_ids: filtered.slice(0, 4).map((item) => item.id),
    };
  }

  getCart(): Promise<Cart> {
    return this.client.getCart(this.guestSessionId);
  }

  upsertCartItem(input: {
    menuItemId: string;
    qty: number;
    modifierIds: string[];
    notes?: string | null;
    clientMutationId: string;
  }): Promise<Cart> {
    return this.client.addItem({
      guestSessionId: this.guestSessionId,
      menuItemId: input.menuItemId,
      qty: input.qty,
      modifierIds: input.modifierIds,
      notes: input.notes ?? null,
    });
  }

  removeCartItem(input: { lineId: string }): Promise<Cart> {
    return this.client.removeItem({ guestSessionId: this.guestSessionId, lineId: input.lineId });
  }

  async setDietaryAllergies(input: { allergens: string[] }): Promise<Cart> {
    this.allergyFlags = input.allergens;
    await this.client.setFilters(this.guestSessionId, { allergens: input.allergens });
    return this.client.getCart(this.guestSessionId);
  }

  async submitOrder(_input: { confirm: true }): Promise<CartCheckoutResponse> {
    const cart = await this.client.getCart(this.guestSessionId);
    if (cart.items.length === 0) throw new Error('cart_empty');
    return this.client.checkout({
      guestSessionId: this.guestSessionId,
      items: cart.items.map((item) => ({
        menu_item_id: item.menu_item_id,
        qty: item.qty,
        modifier_ids: item.modifiers.map((modifier) => modifier.id),
        ...(item.notes ? { notes: item.notes } : {}),
      })),
      allergyFlags: this.allergyFlags,
    });
  }

  async escalateToHuman(input: { reason: string; detail?: string }): Promise<AgentHandoffResult> {
    await this.client.humanHelp(
      this.guestSessionId,
      input.detail ? `${input.reason}: ${input.detail}` : input.reason,
    );
    return { requested: true, reason: input.reason };
  }

  async checkAvailability(input: { menuItemId: string }): Promise<AgentAvailability> {
    const detail = await this.client.itemDetail(this.guestSessionId, input.menuItemId);
    const available = (detail.item as { is_available?: unknown }).is_available === true;
    const suggestions = available
      ? []
      : this.menu
          .filter((item) => !item.soldOut && item.id !== input.menuItemId)
          .slice(0, 3)
          .map((item) => ({ id: item.id, name: item.name }));
    return { menu_item_id: input.menuItemId, available, suggestions };
  }

  async suggestItems(_input: { kind?: 'popular' }): Promise<{ items: AgentBrowseResult['items'] }> {
    const response = await this.client.suggestions(this.guestSessionId);
    return {
      items: response.items
        .map((item) => toBrowseItem(item as RawMenuItem))
        .filter((item): item is AgentBrowseResult['items'][number] => item !== null)
        .slice(0, 8),
    };
  }
}
