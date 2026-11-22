import { z } from 'zod';
import { uuidSchema } from '@rms/shared-types';
import type { Cart, VoiceToolName } from '@rms/shared-types';
import type { LlmTool } from '../adapters/types.js';
import type { InternalClient } from '../internal/client.js';

export const VOICE_TOOLS: LlmTool[] = [
  {
    name: 'search_menu',
    description: 'Search the branch menu by free text and optional filters.',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string' },
        filters: { type: 'object', additionalProperties: true },
      },
      required: ['query'],
    },
  },
  {
    name: 'add_item',
    description:
      'Add an item to the server-side cart. IDs must come from MENU_DATA or search_menu.',
    parameters: {
      type: 'object',
      properties: {
        menu_item_id: { type: 'string' },
        qty: { type: 'integer', minimum: 1 },
        modifier_ids: { type: 'array', items: { type: 'string' } },
        notes: { type: ['string', 'null'] },
      },
      required: ['menu_item_id', 'qty'],
    },
  },
  {
    name: 'remove_item',
    description: 'Remove a cart line by its line_id.',
    parameters: {
      type: 'object',
      properties: { line_id: { type: 'string' } },
      required: ['line_id'],
    },
  },
  {
    name: 'set_modifier',
    description: 'Replace the modifiers on an existing cart line.',
    parameters: {
      type: 'object',
      properties: {
        line_id: { type: 'string' },
        modifier_ids: { type: 'array', items: { type: 'string' } },
      },
      required: ['line_id', 'modifier_ids'],
    },
  },
  {
    name: 'set_allergy_filter',
    description: 'Stamp allergy/dietary filters on the cart and future order.',
    parameters: {
      type: 'object',
      properties: { allergens: { type: 'array', items: { type: 'string' } } },
      required: ['allergens'],
    },
  },
  {
    name: 'get_cart',
    description: 'Read the current server-side cart and totals.',
    parameters: { type: 'object', properties: {} },
  },
  {
    name: 'check_availability',
    description: 'Check whether a menu item is currently available.',
    parameters: {
      type: 'object',
      properties: { menu_item_id: { type: 'string' } },
      required: ['menu_item_id'],
    },
  },
  {
    name: 'suggest_items',
    description: 'Get popular suggestions or pairings.',
    parameters: {
      type: 'object',
      properties: { kind: { type: 'string', enum: ['popular'] } },
    },
  },
  {
    name: 'request_human',
    description: 'Hand off to a human staff member and notify the floor.',
    parameters: {
      type: 'object',
      properties: { reason: { type: 'string' } },
      required: ['reason'],
    },
  },
  {
    name: 'checkout',
    description: 'Convert the cart into a voice order and hand off to payment.',
    parameters: { type: 'object', properties: {} },
  },
];

const searchSchema = z.object({
  query: z.string().min(1).max(200),
  filters: z.record(z.unknown()).optional(),
});
const addSchema = z.object({
  menu_item_id: uuidSchema,
  qty: z.number().int().positive().max(50),
  modifier_ids: z.array(uuidSchema).max(12).optional(),
  notes: z.string().max(500).nullable().optional(),
});
const removeSchema = z.object({ line_id: uuidSchema });
const setModifierSchema = z.object({
  line_id: uuidSchema,
  modifier_ids: z.array(uuidSchema).max(12),
});
const allergySchema = z.object({ allergens: z.array(z.string().min(1).max(80)).max(20) });
const availabilitySchema = z.object({ menu_item_id: uuidSchema });
const suggestSchema = z.object({ kind: z.enum(['popular']).optional() });
const humanSchema = z.object({ reason: z.string().min(1).max(500) });

const ARG_SCHEMAS: Partial<Record<VoiceToolName, z.ZodTypeAny>> = {
  search_menu: searchSchema,
  add_item: addSchema,
  remove_item: removeSchema,
  set_modifier: setModifierSchema,
  set_allergy_filter: allergySchema,
  check_availability: availabilitySchema,
  suggest_items: suggestSchema,
  request_human: humanSchema,
};

export interface ToolCallbacks {
  onCart: (cart: Cart) => Promise<void>;
  onOrder: (order: { id: string; order_no: string; total: string }) => Promise<void>;
  onHandoff: (reason: string) => Promise<void>;
  onCheckoutIntent: (cartTotal: string) => Promise<void>;
}

export interface ToolOutcome {
  result: unknown;
  ok: boolean;
}

function summarizeCart(cart: Cart): Record<string, unknown> {
  return {
    items: cart.items.map((item) => ({
      line_id: item.line_id,
      menu_item_id: item.menu_item_id,
      name: item.name,
      qty: item.qty,
      unit_price: item.unit_price,
      modifiers: item.modifiers.map((modifier) => modifier.name),
      notes: item.notes,
    })),
    totals: cart.totals,
  };
}

/**
 * Thin tool wrappers over the same `/i` contracts staff use (voice doc §3.2).
 * IDs and totals are always resolved server-side; the LLM only chooses the tool.
 */
export class VoiceToolRouter {
  private allergyFlags: string[] = [];
  private checkedOut = false;

  constructor(
    private readonly client: InternalClient,
    private readonly guestSessionId: string,
    private readonly callbacks: ToolCallbacks,
  ) {}

  get orderPlaced(): boolean {
    return this.checkedOut;
  }

  async execute(name: string, rawArgs: unknown): Promise<ToolOutcome> {
    const schema = ARG_SCHEMAS[name as VoiceToolName];
    let args: Record<string, unknown> = {};
    if (schema) {
      const parsed = schema.safeParse(rawArgs ?? {});
      if (!parsed.success) {
        return {
          ok: false,
          result: {
            error: 'invalid_arguments',
            issues: parsed.error.issues.map((issue) => issue.path.join('.')),
          },
        };
      }
      args = parsed.data as Record<string, unknown>;
    }

    try {
      switch (name) {
        case 'search_menu': {
          const response = await this.client.searchMenu(
            this.guestSessionId,
            String(args.query ?? ''),
          );
          return { ok: true, result: { items: response.items.slice(0, 12) } };
        }
        case 'add_item': {
          const cart = await this.client.addItem({
            guestSessionId: this.guestSessionId,
            menuItemId: String(args.menu_item_id),
            qty: Number(args.qty),
            modifierIds: (args.modifier_ids as string[] | undefined) ?? [],
            notes: (args.notes as string | null | undefined) ?? null,
          });
          await this.callbacks.onCart(cart);
          return { ok: true, result: summarizeCart(cart) };
        }
        case 'remove_item': {
          const cart = await this.client.removeItem({
            guestSessionId: this.guestSessionId,
            lineId: String(args.line_id),
          });
          await this.callbacks.onCart(cart);
          return { ok: true, result: summarizeCart(cart) };
        }
        case 'set_modifier': {
          const cart = await this.client.getCart(this.guestSessionId);
          const line = cart.items.find((item) => item.line_id === args.line_id);
          if (!line) return { ok: false, result: { error: 'line_not_found' } };
          await this.client.removeItem({
            guestSessionId: this.guestSessionId,
            lineId: line.line_id,
          });
          const updated = await this.client.addItem({
            guestSessionId: this.guestSessionId,
            menuItemId: line.menu_item_id,
            qty: line.qty,
            modifierIds: args.modifier_ids as string[],
            notes: line.notes,
          });
          await this.callbacks.onCart(updated);
          return { ok: true, result: summarizeCart(updated) };
        }
        case 'set_allergy_filter': {
          const allergens = args.allergens as string[];
          await this.client.setFilters(this.guestSessionId, { allergens });
          this.allergyFlags = allergens;
          return { ok: true, result: { allergens, stamped: true } };
        }
        case 'get_cart': {
          const cart = await this.client.getCart(this.guestSessionId);
          return { ok: true, result: summarizeCart(cart) };
        }
        case 'check_availability': {
          const detail = await this.client.itemDetail(
            this.guestSessionId,
            String(args.menu_item_id),
          );
          return { ok: true, result: detail.item };
        }
        case 'suggest_items': {
          const response = await this.client.suggestions(this.guestSessionId);
          return { ok: true, result: { items: response.items.slice(0, 8) } };
        }
        case 'request_human': {
          const reason = String(args.reason ?? 'guest requested help');
          await this.client.humanHelp(this.guestSessionId, reason);
          await this.callbacks.onHandoff(reason);
          return { ok: true, result: { requested: true, reason } };
        }
        case 'checkout': {
          const cart = await this.client.getCart(this.guestSessionId);
          if (cart.items.length === 0) return { ok: false, result: { error: 'cart_empty' } };
          await this.callbacks.onCheckoutIntent(cart.totals.total);
          const order = await this.client.checkout({
            guestSessionId: this.guestSessionId,
            items: cart.items.map((item) => ({
              menu_item_id: item.menu_item_id,
              qty: item.qty,
              modifier_ids: item.modifiers.map((modifier) => modifier.id),
              ...(item.notes ? { notes: item.notes } : {}),
            })),
            allergyFlags: this.allergyFlags,
          });
          this.checkedOut = true;
          await this.callbacks.onOrder(order.order);
          return { ok: true, result: order };
        }
        default:
          return { ok: false, result: { error: `unknown_tool:${name}` } };
      }
    } catch (error) {
      const suggestions =
        typeof error === 'object' && error !== null && 'suggestions' in error
          ? (error as { suggestions: unknown }).suggestions
          : undefined;
      return {
        ok: false,
        result: {
          error: error instanceof Error ? error.message : String(error),
          ...(Array.isArray(suggestions) ? { suggestions } : {}),
        },
      };
    }
  }
}
