import { describe, expect, it, vi } from 'vitest';
import { startAgentTurn } from './agent.js';
import { buildInstructions } from './prompt.js';
import { upsertCartItemSchema } from './schemas.js';
import { SentenceChunker } from './streaming.js';
import type { AgentMenuSnapshot, AgentToolPort } from './types.js';

const ITEM = '00000000-0000-4000-8000-000000000201';
const SOLD_OUT = '00000000-0000-4000-8000-000000000202';
const MODIFIER = '00000000-0000-4000-8000-000000000301';

const snapshot: AgentMenuSnapshot = {
  branchId: '00000000-0000-4000-8000-000000000011',
  branchName: 'Demo Branch',
  locale: 'en',
  persona: { name: 'Aria', avatar_url: null },
  menuVersion: 1,
  items: [
    {
      id: ITEM,
      name: 'Chicken Biryani',
      price: '640.00',
      dietaryTags: ['halal'],
      allergens: ['dairy'],
      modifiers: [
        {
          id: MODIFIER,
          name: 'Extra raita',
          priceDelta: '40.00',
          allergens: ['dairy'],
          dietaryTags: [],
        },
      ],
      requiredModifierCount: 1,
      soldOut: false,
      station: 'grill',
    },
    {
      id: SOLD_OUT,
      name: 'Beef Biryani',
      price: '720.00',
      dietaryTags: [],
      allergens: [],
      modifiers: [],
      requiredModifierCount: 0,
      soldOut: true,
      station: 'grill',
    },
  ],
};

function port(overrides: Partial<AgentToolPort> = {}): AgentToolPort {
  return {
    browseMenu: vi.fn(async () => ({ items: [], highlight_ids: [] })),
    getCart: vi.fn(async () => ({
      cart_id: '00000000-0000-4000-8000-000000000402',
      guest_session_id: '00000000-0000-4000-8000-000000000401',
      table_id: null,
      status: 'open' as const,
      version: 1,
      items: [],
      filters: { allergens: [] },
      totals: {
        subtotal: '0.00',
        tax: '0.00',
        service_charge: '0.00',
        discount: '0.00',
        total: '0.00',
      },
    })),
    upsertCartItem: vi.fn(async () => port().getCart()),
    removeCartItem: vi.fn(async () => port().getCart()),
    setDietaryAllergies: vi.fn(async () => port().getCart()),
    submitOrder: vi.fn(async () => ({
      order: {
        id: '00000000-0000-4000-8000-000000000501',
        order_no: 'T12-0001',
        status: 'placed' as const,
        channel: 'voice' as const,
        estimated_prep_min: 18,
        total: '640.00',
        currency: 'BDT' as const,
        placed_at: '2026-11-24T12:00:00Z',
      },
      order_events_cursor: 1,
    })),
    escalateToHuman: vi.fn(async () => ({ requested: true as const, reason: 'human_request' })),
    checkAvailability: vi.fn(async () => ({
      menu_item_id: ITEM,
      available: true,
      suggestions: [],
    })),
    suggestItems: vi.fn(async () => ({ items: [] })),
    ...overrides,
  };
}

describe('agent schemas', () => {
  it('excludes 86d items from the dynamic enum', () => {
    const schema = upsertCartItemSchema(snapshot);
    expect(
      schema.safeParse({
        menu_item_id: SOLD_OUT,
        qty: 1,
        modifier_ids: [],
        client_mutation_id: '00000000-0000-4000-8000-000000000601',
      }).success,
    ).toBe(false);
  });

  it('rejects modifiers that do not belong to the item and missing required groups', () => {
    const schema = upsertCartItemSchema(snapshot);
    const base = {
      menu_item_id: ITEM,
      qty: 1,
      client_mutation_id: '00000000-0000-4000-8000-000000000601',
    };
    expect(schema.safeParse({ ...base, modifier_ids: [] }).success).toBe(false);
    expect(
      schema.safeParse({
        ...base,
        modifier_ids: ['00000000-0000-4000-8000-000000000999'],
      }).success,
    ).toBe(false);
    expect(schema.safeParse({ ...base, modifier_ids: [MODIFIER] }).success).toBe(true);
  });

  it('does not put sold-out items into MENU_DATA', () => {
    const prompt = buildInstructions(snapshot);
    const start = prompt.indexOf('<<<MENU_DATA') + '<<<MENU_DATA'.length;
    const end = prompt.indexOf('\nMENU_DATA', start);
    const menuData = prompt.slice(start, end);
    expect(menuData).toContain('Chicken Biryani');
    expect(menuData).not.toContain('Beef Biryani');
    expect(prompt).toContain('SOLD_OUT: Beef Biryani');
  });
});

describe('streaming', () => {
  it('chunks sentences early and flushes the remainder', () => {
    const chunker = new SentenceChunker({ minChars: 5 });
    expect(chunker.push('Your biryani is ')).toEqual([]);
    expect(chunker.push('ready. Would you like')).toEqual(['Your biryani is ready.']);
    expect(chunker.push(' anything else?')).toEqual([]);
    expect(chunker.flush()).toEqual(['Would you like anything else?']);
  });
});

describe('agent tool loop', () => {
  it('runs streamText, executes a dynamic cart tool and finishes', async () => {
    const toolPort = port();
    const { result } = startAgentTurn({
      model: (await import('./fake-model.js')).createFakeRestaurantModel(snapshot.items),
      snapshot,
      messages: [{ role: 'user', content: 'one chicken biryani' }],
      port: toolPort,
    });

    const seen: string[] = [];
    for await (const part of result.stream) {
      seen.push(part.type);
    }

    expect(seen).toContain('tool-call');
    expect(toolPort.upsertCartItem).toHaveBeenCalledOnce();
    const call = vi.mocked(toolPort.upsertCartItem).mock.calls[0]?.[0];
    expect(call?.menuItemId).toBe(ITEM);
  });
});
