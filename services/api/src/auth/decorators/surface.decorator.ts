import { SetMetadata } from '@nestjs/common';

/** Which authentication surface a controller belongs to (docs/contracts/01-rest-api.md). */
export type ApiSurface = 'guest' | 'staff' | 'admin' | 'internal';

export const SURFACE_KEY = 'rms:surface';

export const Surface = (surface: ApiSurface): ClassDecorator => SetMetadata(SURFACE_KEY, surface);
