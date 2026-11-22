import { createParamDecorator } from '@nestjs/common';
import type { ExecutionContext } from '@nestjs/common';
import type { Actor } from '../../platform/request-context.js';
import { currentRequestContext } from '../../platform/request-context.js';
import { unauthorized } from '../../platform/problems.js';

/**
 * Injects the **verified** actor set by the authentication guard. Never read the
 * actor from the request body or headers directly.
 */
export const CurrentActor = createParamDecorator(
  (_data: unknown, _context: ExecutionContext): Actor => {
    const actor = currentRequestContext()?.actor;
    if (!actor) throw unauthorized('No authenticated actor on this route');
    return actor;
  },
);
