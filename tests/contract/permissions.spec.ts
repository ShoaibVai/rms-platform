import { describe, expect, it } from 'vitest';
import {
  DEFAULT_ROLE_PERMISSIONS,
  PERMISSION_KEYS,
  ROLES,
  roleHasPermission,
} from '../../packages/shared-types/src/index.js';

describe('RBAC default matrix', () => {
  it('only uses declared permission keys', () => {
    for (const role of ROLES) {
      for (const permission of DEFAULT_ROLE_PERMISSIONS[role]) {
        expect(PERMISSION_KEYS).toContain(permission);
      }
    }
  });

  it('matches the documented decisions for representative roles', () => {
    expect(roleHasPermission('waiter', 'orders.create')).toBe(true);
    expect(roleHasPermission('waiter', 'orders.void')).toBe(false);
    expect(roleHasPermission('chef', 'kds.bump')).toBe(true);
    expect(roleHasPermission('expo', 'kds.bump')).toBe(true);
    expect(roleHasPermission('manager', 'approvals.decide')).toBe(true);
    expect(roleHasPermission('admin', 'rbac.manage')).toBe(true);
    expect(roleHasPermission('owner', 'orders.create')).toBe(false);
  });
});
