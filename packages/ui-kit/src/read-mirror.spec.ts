import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it } from 'vitest';
import { ReadMirror } from './read-mirror.js';

const opened: ReadMirror[] = [];

function mirror(): ReadMirror {
  const instance = new ReadMirror(`rms-mirror-test-${crypto.randomUUID()}`);
  opened.push(instance);
  return instance;
}

afterEach(async () => {
  await Promise.all(opened.splice(0).map((instance) => instance.clear()));
});

/**
 * ADR-006 §1: the read mirror is the last-good snapshot that lets an offline
 * cold reload render the menu, floor or open tickets.
 */
describe('ReadMirror', () => {
  it('round-trips structured values', async () => {
    const store = mirror();
    const value = { items: [{ id: 'item-1', qty: 2 }], menu_version: 7 };
    await store.put('menu:branch-1', value);
    await expect(store.get('menu:branch-1')).resolves.toEqual(value);
  });

  it('returns null for a key that was never written', async () => {
    await expect(mirror().get('missing')).resolves.toBeNull();
  });

  it('overwrites and removes a key', async () => {
    const store = mirror();
    await store.put('cart:branch-1', { version: 1 });
    await store.put('cart:branch-1', { version: 2 });
    await expect(store.get('cart:branch-1')).resolves.toEqual({ version: 2 });

    await store.remove('cart:branch-1');
    await expect(store.get('cart:branch-1')).resolves.toBeNull();
  });
});
