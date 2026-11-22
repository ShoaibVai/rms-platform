/** DI tokens shared across modules (avoids stringly-typed injection). */
export const APP_CONFIG = Symbol('APP_CONFIG');
export const PRISMA = Symbol('PRISMA');
export const REDIS = Symbol('REDIS');
export const REDIS_PUBLISHER = Symbol('REDIS_PUBLISHER');
export const REDIS_SUBSCRIBER = Symbol('REDIS_SUBSCRIBER');
export const STREAM_CONSUMER_ID = Symbol('STREAM_CONSUMER_ID');
