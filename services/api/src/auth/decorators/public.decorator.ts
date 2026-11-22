import { SetMetadata } from '@nestjs/common';

export const PUBLIC_ROUTE = 'rms:public';
/** Marks a route as reachable without any authentication (health, webhooks). */
export const Public = (): MethodDecorator & ClassDecorator => SetMetadata(PUBLIC_ROUTE, true);
