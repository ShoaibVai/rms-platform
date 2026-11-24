import type {
  Cart,
  CartCheckoutResponse,
  VoiceMenuContextItem,
  VoicePersona,
} from '@rms/shared-types';

export interface AgentModifier {
  id: string;
  name: string;
  priceDelta: string;
  allergens: string[];
  dietaryTags: string[];
}

export interface AgentMenuItem {
  id: string;
  name: string;
  price: string;
  dietaryTags: string[];
  allergens: string[];
  modifiers: AgentModifier[];
  requiredModifierCount: number;
  soldOut: boolean;
  station: string;
}

export interface AgentMenuSnapshot {
  branchId: string;
  branchName: string;
  locale: 'en' | 'bn';
  persona: VoicePersona;
  menuVersion: number;
  items: AgentMenuItem[];
}

export interface AgentBrowseResult {
  items: Array<{
    id: string;
    name: string;
    price: string;
    dietary_tags: string[];
    allergens: string[];
  }>;
  highlight_ids: string[];
}

export interface AgentAvailability {
  menu_item_id: string;
  available: boolean;
  suggestions: Array<{ id: string; name: string }>;
}

export interface AgentHandoffResult {
  requested: true;
  reason: string;
}

/**
 * The only boundary between the agent brain and the restaurant domain.
 * `voice-gateway` implements it over `/i` (no DB); `services/api` implements it
 * in-process with Drizzle transactions. The LLM never sees prices or IDs that
 * did not come from this port (ADR-012).
 */
export interface AgentToolPort {
  browseMenu(input: {
    query?: string;
    categoryId?: string;
    dietary?: string[];
  }): Promise<AgentBrowseResult>;
  getCart(): Promise<Cart>;
  upsertCartItem(input: {
    menuItemId: string;
    qty: number;
    modifierIds: string[];
    notes?: string | null;
    clientMutationId: string;
  }): Promise<Cart>;
  removeCartItem(input: { lineId: string }): Promise<Cart>;
  setDietaryAllergies(input: { allergens: string[] }): Promise<Cart>;
  submitOrder(input: { confirm: true }): Promise<CartCheckoutResponse>;
  escalateToHuman(input: { reason: string; detail?: string }): Promise<AgentHandoffResult>;
  checkAvailability(input: { menuItemId: string }): Promise<AgentAvailability>;
  suggestItems(input: { kind?: 'popular' }): Promise<{ items: AgentBrowseResult['items'] }>;
}

export type AgentCart = Cart;
export type AgentOrder = CartCheckoutResponse['order'];

/** A snapshot is built from the effective branch menu, not from a client. */
export function snapshotFromVoiceMenu(input: {
  branchId: string;
  branchName: string;
  locale: 'en' | 'bn';
  persona: VoicePersona;
  menuVersion: number;
  items: VoiceMenuContextItem[];
}): AgentMenuSnapshot {
  return {
    branchId: input.branchId,
    branchName: input.branchName,
    locale: input.locale,
    persona: input.persona,
    menuVersion: input.menuVersion,
    items: input.items.map((item) => ({
      id: item.id,
      name: item.name,
      price: item.price,
      dietaryTags: item.dietary_tags,
      allergens: item.allergens,
      modifiers: item.top_modifiers.map((modifier) => ({
        id: modifier.id,
        name: modifier.name,
        priceDelta: modifier.price_delta,
        allergens: [],
        dietaryTags: [],
      })),
      requiredModifierCount: item.required_modifier_count,
      soldOut: item.sold_out,
      station: 'expo',
    })),
  };
}
