import { Injectable } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { AppConfig } from '../config/app-config.service.js';
import { unauthorized } from '../platform/problems.js';
import type { GuestTokenPayload, RefreshTokenPayload, StaffTokenPayload } from './auth.types.js';

const GUEST_TOKEN_TTL_SECONDS = 12 * 60 * 60;
const GUEST_TOKEN_VERSION = 1;

function decodeBase64Pem(value: string): string {
  return Buffer.from(value, 'base64').toString('utf8');
}

function base64UrlEncode(value: Buffer | string): string {
  return Buffer.from(value).toString('base64url');
}

/**
 * Token minting and verification (TEC-09).
 *
 * - Staff/admin: RS256 JWT, 15 min, claims `org_id`, `branch_ids`, `role_keys`.
 * - Refresh: RS256 JWT + `typ: refresh`; revocation state lives in `refresh_tokens`.
 * - Guest: opaque HMAC token (table-scoped, no PII), invalid once the table frees.
 * - Internal: shared service token.
 */
@Injectable()
export class TokenService {
  private readonly guestSecret: Buffer;
  private readonly serviceToken: Buffer;

  constructor(
    private readonly config: AppConfig,
    private readonly jwt: JwtService,
  ) {
    this.guestSecret = Buffer.from(config.env.GUEST_TOKEN_SECRET, 'utf8');
    this.serviceToken = Buffer.from(config.env.INTERNAL_SERVICE_TOKEN, 'utf8');
  }

  /** Exposed for the JwtModule so signing and verification share one key pair. */
  static jwtOptions(config: AppConfig): {
    privateKey: string;
    publicKey: string;
    signOptions: { algorithm: 'RS256'; issuer: string; expiresIn: number };
  } {
    return {
      privateKey: decodeBase64Pem(config.env.JWT_PRIVATE_KEY),
      publicKey: decodeBase64Pem(config.env.JWT_PUBLIC_KEY),
      signOptions: {
        algorithm: 'RS256',
        issuer: config.env.JWT_ISSUER,
        expiresIn: config.env.ACCESS_TOKEN_TTL_SECONDS,
      },
    };
  }

  private get accessTtlSeconds(): number {
    return this.config.env.ACCESS_TOKEN_TTL_SECONDS;
  }

  private get refreshTtlSeconds(): number {
    return this.config.env.REFRESH_TOKEN_TTL_SECONDS;
  }

  async signStaffAccessToken(
    payload: Omit<StaffTokenPayload, 'typ'>,
  ): Promise<{ accessToken: string; expiresIn: number }> {
    const accessToken = await this.jwt.signAsync(
      { ...payload, typ: 'staff' },
      { expiresIn: this.accessTtlSeconds },
    );
    return { accessToken, expiresIn: this.accessTtlSeconds };
  }

  async signRefreshToken(
    staffId: string,
    orgId: string,
  ): Promise<{ refreshToken: string; tokenHash: string; expiresAt: Date }> {
    const jti = randomBytes(18).toString('base64url');
    const refreshToken = await this.jwt.signAsync(
      { sub: staffId, org_id: orgId, typ: 'refresh', jti },
      { expiresIn: this.refreshTtlSeconds },
    );
    return {
      refreshToken,
      tokenHash: this.hashToken(refreshToken),
      expiresAt: new Date(Date.now() + this.refreshTtlSeconds * 1000),
    };
  }

  async verifyStaffAccessToken(token: string): Promise<StaffTokenPayload> {
    try {
      const payload = await this.jwt.verifyAsync<StaffTokenPayload>(token);
      if (payload.typ !== 'staff' || !payload.sub || !payload.org_id) {
        throw new Error('unexpected token type');
      }
      if (!Array.isArray(payload.branch_ids) || !Array.isArray(payload.role_keys)) {
        throw new Error('malformed token claims');
      }
      return payload;
    } catch {
      throw unauthorized('Invalid or expired access token');
    }
  }

  async verifyRefreshToken(token: string): Promise<RefreshTokenPayload> {
    try {
      const payload = await this.jwt.verifyAsync<RefreshTokenPayload>(token);
      if (payload.typ !== 'refresh' || !payload.sub || !payload.org_id || !payload.jti) {
        throw new Error('unexpected token type');
      }
      return payload;
    } catch {
      throw unauthorized('Invalid or expired refresh token');
    }
  }

  signGuestToken(input: {
    sessionId: string;
    orgId: string;
    branchId: string;
    tableId: string | null;
  }): string {
    const payload: GuestTokenPayload = {
      typ: 'guest',
      sid: input.sessionId,
      oid: input.orgId,
      bid: input.branchId,
      tid: input.tableId,
      exp: Math.floor(Date.now() / 1000) + GUEST_TOKEN_TTL_SECONDS,
    };
    const body = base64UrlEncode(JSON.stringify({ v: GUEST_TOKEN_VERSION, ...payload }));
    const signature = base64UrlEncode(this.hmac(body));
    return `${body}.${signature}`;
  }

  verifyGuestToken(token: string): GuestTokenPayload {
    const [body, signature] = token.split('.');
    if (!body || !signature) throw unauthorized('Malformed guest session token');

    const expected = this.hmac(body);
    const provided = Buffer.from(signature, 'base64url');
    if (provided.length !== expected.length || !timingSafeEqual(provided, expected)) {
      throw unauthorized('Guest session token signature is invalid');
    }

    try {
      const parsed = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as
        (GuestTokenPayload & { v?: number }) | null;
      if (
        !parsed ||
        parsed.v !== GUEST_TOKEN_VERSION ||
        parsed.typ !== 'guest' ||
        typeof parsed.sid !== 'string' ||
        typeof parsed.oid !== 'string' ||
        typeof parsed.bid !== 'string' ||
        typeof parsed.exp !== 'number'
      ) {
        throw new Error('malformed payload');
      }
      if (parsed.exp * 1000 <= Date.now()) throw unauthorized('Guest session token expired');
      return parsed;
    } catch (error) {
      if (error instanceof Error && error.name === 'ProblemException') throw error;
      throw unauthorized('Malformed guest session token');
    }
  }

  /** Constant-time comparison for the internal service token. */
  verifyServiceToken(token: string): boolean {
    const provided = Buffer.from(token, 'utf8');
    if (provided.length !== this.serviceToken.length) return false;
    return timingSafeEqual(provided, this.serviceToken);
  }

  hashToken(token: string): string {
    return createHash('sha256').update(token).digest('hex');
  }

  randomToken(bytes = 32): string {
    return randomBytes(bytes).toString('base64url');
  }

  private hmac(body: string): Buffer {
    return createHmac('sha256', this.guestSecret).update(body).digest();
  }
}
