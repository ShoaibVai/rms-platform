import { Prisma } from '@rms/db';
import { describe, expect, it } from 'vitest';
import { computeIngredientQuantities } from './inventory.consumer.js';

const dec = (value: string): Prisma.Decimal => new Prisma.Decimal(value);

describe('inventory deduction math', () => {
  it('aggregates recipe quantities across lines and menu items', () => {
    const recipes = [
      {
        menuItemId: 'item-biryani',
        items: [
          { ingredientId: 'rice', qtyPerPortion: dec('0.1800') },
          { ingredientId: 'chicken', qtyPerPortion: dec('0.2500') },
        ],
      },
      {
        menuItemId: 'item-korma',
        items: [{ ingredientId: 'chicken', qtyPerPortion: dec('0.2000') }],
      },
    ];
    const totals = computeIngredientQuantities(recipes, [
      { menuItemId: 'item-biryani', qty: 2 },
      { menuItemId: 'item-korma', qty: 1 },
    ]);

    expect(totals.get('rice')?.toFixed(4)).toBe('0.3600');
    expect(totals.get('chicken')?.toFixed(4)).toBe('0.7000');
  });

  it('ignores menu items without a current recipe', () => {
    const totals = computeIngredientQuantities([], [{ menuItemId: 'item-drink', qty: 3 }]);
    expect(totals.size).toBe(0);
  });
});
