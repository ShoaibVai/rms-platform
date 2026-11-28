import { describe, expect, it } from 'vitest';
import { pickActiveBranch } from './branch.js';

/**
 * Stage 5 branch hardening: a stored branch only wins when it is still inside
 * the token scope. Everything else falls back to the first assigned branch.
 */
describe('pickActiveBranch', () => {
  const branches = ['branch-a', 'branch-b'];

  it('prefers a stored branch that is still in scope', () => {
    expect(pickActiveBranch('branch-b', branches)).toBe('branch-b');
  });

  it('falls back to the first branch when the stored one is outside scope', () => {
    expect(pickActiveBranch('branch-c', branches)).toBe('branch-a');
    expect(pickActiveBranch('branch-c', ['branch-b'])).toBe('branch-b');
  });

  it('falls back when nothing is stored', () => {
    expect(pickActiveBranch(null, branches)).toBe('branch-a');
  });

  it('returns an empty string for a token with no branches', () => {
    expect(pickActiveBranch('branch-a', [])).toBe('');
  });
});
