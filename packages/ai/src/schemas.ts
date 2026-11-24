import { z } from 'zod';
import { uuidSchema } from '@rms/shared-types';
import type { AgentMenuSnapshot } from './types.js';

export const ALLERGENS = [
  'peanuts',
  'tree nuts',
  'dairy',
  'gluten',
  'shellfish',
  'egg',
  'soy',
  'fish',
  'sesame',
] as const;

const availableItems = (snapshot: AgentMenuSnapshot) =>
  snapshot.items.filter((item) => !item.soldOut);

function itemEnum(snapshot: AgentMenuSnapshot) {
  const ids = availableItems(snapshot).map((item) => item.id);
  return ids.length > 0 ? z.enum(ids as [string, ...string[]]) : z.never();
}

export function browseMenuSchema() {
  return z.object({
    query: z.string().min(1).max(200).optional(),
    category_id: uuidSchema.optional(),
    dietary: z.array(z.string().min(1).max(40)).max(8).optional(),
  });
}

export function upsertCartItemSchema(snapshot: AgentMenuSnapshot) {
  return z
    .object({
      menu_item_id: itemEnum(snapshot),
      qty: z.number().int().min(1).max(50),
      modifier_ids: z.array(uuidSchema).max(12).default([]),
      notes: z.string().max(500).nullable().optional(),
      client_mutation_id: uuidSchema,
    })
    .superRefine((input, ctx) => {
      const item = snapshot.items.find((entry) => entry.id === input.menu_item_id);
      if (!item) return; // the enum already excludes unknown/sold-out items

      const validModifiers = new Set(item.modifiers.map((modifier) => modifier.id));
      for (const modifierId of input.modifier_ids) {
        if (validModifiers.size > 0 && !validModifiers.has(modifierId)) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['modifier_ids'],
            message: `modifier ${modifierId} is not valid for ${item.name}`,
          });
        }
      }
      if (item.requiredModifierCount > 0 && input.modifier_ids.length === 0) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['modifier_ids'],
          message: `${item.name} requires at least one modifier`,
        });
      }
    });
}

export const removeCartItemSchema = z.object({ line_id: uuidSchema });

export const setDietaryAllergiesSchema = z.object({
  allergens: z.array(z.string().min(1).max(80)).max(20),
});

export const submitOrderSchema = z.object({
  confirm: z.literal(true),
});

export const escalateToHumanSchema = z.object({
  reason: z
    .enum(['allergen_question', 'order_problem', 'payment_help', 'human_request', 'other'])
    .default('human_request'),
  detail: z.string().max(500).optional(),
});

export const checkAvailabilitySchema = z.object({ menu_item_id: uuidSchema });

export const suggestItemsSchema = z.object({
  kind: z.enum(['popular']).default('popular'),
});

export const agentHistoryMessageSchema = z.object({
  role: z.enum(['user', 'assistant']),
  content: z.string().min(1).max(4_000),
});
