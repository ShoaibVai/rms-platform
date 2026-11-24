import { tool } from 'ai';
import type { ToolSet } from 'ai';
import { z } from 'zod';
import type { AgentMenuSnapshot, AgentToolPort } from './types.js';
import {
  browseMenuSchema,
  checkAvailabilitySchema,
  escalateToHumanSchema,
  removeCartItemSchema,
  setDietaryAllergiesSchema,
  submitOrderSchema,
  suggestItemsSchema,
  upsertCartItemSchema,
} from './schemas.js';

/**
 * Tools are thin wrappers over the server-owned cart/order domain. The model
 * chooses a tool and provides IDs; it never provides prices or totals. The tool
 * set is rebuilt for each turn so 86'd items disappear from the enum.
 */
export function buildToolSet(snapshot: AgentMenuSnapshot, port: AgentToolPort): ToolSet {
  return {
    browseOrHighlightMenu: tool({
      description:
        'Search the branch menu by free text/dietary filter. Returns available items and the ids to highlight on screen.',
      inputSchema: browseMenuSchema(),
      execute: async (input) =>
        port.browseMenu({
          ...(input.query ? { query: input.query } : {}),
          ...(input.category_id ? { categoryId: input.category_id } : {}),
          ...(input.dietary ? { dietary: input.dietary } : {}),
        }),
    }),
    getCart: tool({
      description: 'Read the server-side cart and its totals.',
      inputSchema: z.object({}),
      execute: async () => port.getCart(),
    }),
    upsertCartItem: tool({
      description:
        'Add or update a cart line. The item id must come from MENU_DATA and the modifiers must belong to that item.',
      inputSchema: upsertCartItemSchema(snapshot),
      execute: async (input) =>
        port.upsertCartItem({
          menuItemId: input.menu_item_id,
          qty: input.qty,
          modifierIds: input.modifier_ids,
          notes: input.notes ?? null,
          clientMutationId: input.client_mutation_id,
        }),
    }),
    removeCartItem: tool({
      description: 'Remove a cart line by line_id.',
      inputSchema: removeCartItemSchema,
      execute: async (input) => port.removeCartItem({ lineId: input.line_id }),
    }),
    setDietaryAllergies: tool({
      description:
        'Persist allergy/dietary filters on the cart and future kitchen ticket (CUS-08).',
      inputSchema: setDietaryAllergiesSchema,
      execute: async (input) => port.setDietaryAllergies({ allergens: input.allergens }),
    }),
    submitOrderToKitchen: tool({
      description:
        'Submit the current server-side cart to the kitchen. The server recomputes all prices and validates availability.',
      inputSchema: submitOrderSchema,
      execute: async (input) => port.submitOrder({ confirm: input.confirm }),
    }),
    escalateToHuman: tool({
      description: 'Notify floor staff with the table number and reason (CUS-09).',
      inputSchema: escalateToHumanSchema,
      execute: async (input) =>
        port.escalateToHuman({
          reason: input.reason,
          ...(input.detail ? { detail: input.detail } : {}),
        }),
    }),
    checkAvailability: tool({
      description: 'Check whether a menu item is currently available; returns alternatives if not.',
      inputSchema: checkAvailabilitySchema,
      execute: async (input) => port.checkAvailability({ menuItemId: input.menu_item_id }),
    }),
    suggestItems: tool({
      description: 'Get popular items or pairings for quick replies.',
      inputSchema: suggestItemsSchema,
      execute: async (input) => port.suggestItems({ kind: input.kind }),
    }),
  };
}

export const AGENT_TOOL_NAMES = [
  'browseOrHighlightMenu',
  'getCart',
  'upsertCartItem',
  'removeCartItem',
  'setDietaryAllergies',
  'submitOrderToKitchen',
  'escalateToHuman',
  'checkAvailability',
  'suggestItems',
] as const;
