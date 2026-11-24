import { createInsertSchema, createSelectSchema, createUpdateSchema } from 'drizzle-zod';
import { cartDrafts, cartItems } from './schema/cart.js';
import { menuItems, modifiers } from './schema/menu.js';
import { orders, orderItems } from './schema/ordering.js';
import { printJobs } from './schema/print.js';
import { voiceSessions, voiceTurns } from './schema/voice.js';

/**
 * DB-facing zod schemas generated from Drizzle.
 *
 * These are NOT the wire contracts. `@rms/shared-types` remains canonical for
 * REST/WS/events; these schemas validate DB-shaped rows and power parity tests
 * that keep the two definitions aligned.
 */
export const menuItemSelectSchema = createSelectSchema(menuItems);
export const menuItemInsertSchema = createInsertSchema(menuItems);
export const modifierSelectSchema = createSelectSchema(modifiers);
export const orderSelectSchema = createSelectSchema(orders);
export const orderItemSelectSchema = createSelectSchema(orderItems);
export const cartDraftSelectSchema = createSelectSchema(cartDrafts);
export const cartItemSelectSchema = createSelectSchema(cartItems);
export const printJobSelectSchema = createSelectSchema(printJobs);
export const voiceSessionSelectSchema = createSelectSchema(voiceSessions);
export const voiceTurnSelectSchema = createSelectSchema(voiceTurns);

export { createInsertSchema, createSelectSchema, createUpdateSchema };
