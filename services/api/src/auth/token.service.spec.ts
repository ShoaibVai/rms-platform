import { generateKeyPairSync } from 'node:crypto';
import { JwtService } from '@nestjs/jwt';
import { describe, expect, it } from 'vitest';
import { AppConfig } from '../config/app-config.service.js';
import type { Env } from '../config/env.js';
import { ProblemException } from '../platform/problems.js';
import { TokenService } from './token.service.js';

function buildService(): TokenService {
  const { privateKey, publicKey } = generateKeyPairSync('rsa', {
    modulusLength: 2048,
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });

  const env: Env = {
    NODE_ENV: 'test',
    API_PORT: 3000,
    LOG_LEVEL: 'error',
    DATABASE_URL: 'postgresql://unused',
    REDIS_URL: 'redis://unused',
    JWT_PRIVATE_KEY: Buffer.from(privateKey).toString('base64'),
    JWT_PUBLIC_KEY: Buffer.from(publicKey).toString('base64'),
    GUEST_TOKEN_SECRET: 'g'.repeat(48),
    INTERNAL_SERVICE_TOKEN: 'service-token-1234567890',
    JWT_ISSUER: 'rms',
    ACCESS_TOKEN_TTL_SECONDS: 900,
    REFRESH_TOKEN_TTL_SECONDS: 1_209_600,
    IDEMPOTENCY_TTL_SECONDS: 86_400,
    GUEST_RATE_LIMIT_PER_MIN: 60,
    LOGIN_RATE_LIMIT_PER_MIN: 5,
    OUTBOX_RELAY_IN_API: false,
    SOCKET_EMITTER_ENABLED: false,
    OUTBOX_POLL_MS: 200,
    SOCKET_CONSUMER_GROUP: 'api-sockets-test',
    CORS_ORIGINS: 'http://localhost:5173',
    SUPPORT_URL: 'https://rms.example/support',
    PUBLIC_BASE_URL: 'https://rms.local',
  };

  const config = new AppConfig(env);
  return new TokenService(config, new JwtService(TokenService.jwtOptions(config)));
}

const STAFF = '00000000-0000-4000-8000-000000000204';
const ORG = '00000000-0000-4000-8000-000000000001';
const BRANCH = '00000000-0000-4000-8000-000000000011';

describe('TokenService (TEC-09)', () => {
  const tokens = buildService();

  it('signs and verifies a staff access token with verified claims only', async () => {
    const { accessToken, expiresIn } = await tokens.signStaffAccessToken({
      sub: STAFF,
      org_id: ORG,
      branch_ids: [BRANCH],
      role_keys: ['manager'],
    });
    expect(expiresIn).toBe(900);

    const claims = await tokens.verifyStaffAccessToken(accessToken);
    expect(claims).toMatchObject({
      sub: STAFF,
      org_id: ORG,
      branch_ids: [BRANCH],
      role_keys: ['manager'],
      typ: 'staff',
    });
  });

  it('rejects a refresh token used as an access token', async () => {
    const { refreshToken } = await tokens.signRefreshToken(STAFF, ORG);
    await expect(tokens.verifyStaffAccessToken(refreshToken)).rejects.toBeInstanceOf(
      ProblemException,
    );
    const claims = await tokens.verifyRefreshToken(refreshToken);
    expect(claims.typ).toBe('refresh');
  });

  it('round-trips the opaque guest token and binds table scope', () => {
    const sessionId = '00000000-0000-4000-8000-000000000501';
    const tableId = '00000000-0000-4000-8000-000000000401';
    const token = tokens.signGuestToken({
      sessionId,
      orgId: ORG,
      branchId: BRANCH,
      tableId,
    });

    expect(token).not.toContain('eyJhbGci'); // opaque, not a readable JWT
    const claims = tokens.verifyGuestToken(token);
    expect(claims).toMatchObject({
      typ: 'guest',
      sid: sessionId,
      oid: ORG,
      bid: BRANCH,
      tid: tableId,
    });
  });

  it('rejects a tampered guest token', () => {
    const token = tokens.signGuestToken({
      sessionId: '00000000-0000-4000-8000-000000000502',
      orgId: ORG,
      branchId: BRANCH,
      tableId: null,
    });
    const [body, signature] = token.split('.');
    const forgedBody = Buffer.from(
      JSON.stringify({
        v: 1,
        typ: 'guest',
        sid: 'x',
        oid: ORG,
        bid: BRANCH,
        tid: null,
        exp: 9_999_999_999,
      }),
    ).toString('base64url');

    expect(() => tokens.verifyGuestToken(`${forgedBody}.${signature}`)).toThrow(ProblemException);
    expect(body).not.toBe(forgedBody);
  });

  it('compares the internal service token in constant time', () => {
    expect(tokens.verifyServiceToken('service-token-1234567890')).toBe(true);
    expect(tokens.verifyServiceToken('service-token-1234567891')).toBe(false);
    expect(tokens.verifyServiceToken('short')).toBe(false);
  });

  it('hashes refresh tokens rather than storing them', async () => {
    const { refreshToken, tokenHash } = await tokens.signRefreshToken(STAFF, ORG);
    expect(tokenHash).toHaveLength(64);
    expect(tokenHash).toBe(tokens.hashToken(refreshToken));
    expect(refreshToken).not.toBe(tokenHash);
  });
});
