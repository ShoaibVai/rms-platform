import type { KeyObject } from 'node:crypto';
import {
  createHash,
  createHmac,
  createPrivateKey,
  createPublicKey,
  randomBytes,
  sign as cryptoSign,
  timingSafeEqual,
  verify as cryptoVerify,
} from 'node:crypto';
import type { AppConfig } from '../config/app-config.service.js';
import { unauthorized } from '../platform/problems.js';
import type { GuestTokenPayload, RefreshTokenPayload, StaffTokenPayload } from './auth.types.js';

const GUEST_TOKEN_TTL_SECONDS = 12 * 60 * 60;
const GUEST_TOKEN_VERSION = 1;

/** RS256 JWT header. A fixed literal keeps token formatting deterministic. */
const JWT_HEADER = '{"alg":"RS256","typ":"JWT"}';

function decodeBase64Pem(value: string): string {
  return Buffer.from(value, 'base64').toString('utf8');
}

function base64UrlEncode(value: Buffer | string): string {
  return Buffer.from(value).toString('base64url');
}

/** JWT compact serialization is exactly three segments; anything else is malformed. */
function splitJwt(token: string): [string, string, string] {
  const parts = token.split('.');
  if (parts.length !== 3) throw new Error('malformed token');
  return parts as [string, string, string];
}

/**
 * Token minting and verification (TEC-09).
 *
 * - Staff/admin: RS256 JWT, 15 min, claims `org_id`, `branch_ids`, `role_keys`.
 * - Refresh: RS256 JWT + `typ: refresh`; revocation state lives in `refresh_tokens`.
 * - Guest: opaque HMAC token (table-scoped, no PII), invalid once the table frees.
 * - Internal: shared service token.
 *
 * RS256 is implemented directly on `node:crypto` (ADR-010 drops the Nest JWT
 * wrapper): the platform only needs sign/verify with one key pair, and this keeps
 * the crypto surface explicit and dependency-free.
 */
export class TokenService {
  private readonly guestSecret: Buffer;
  private readonly serviceToken: Buffer;
  private readonly privateKey: KeyObject;
  private readonly publicKey: KeyObject;

  constructor(private readonly config: AppConfig) {
    this.guestSecret = Buffer.from(config.env.GUEST_TOKEN_SECRET, 'utf8');
    this.serviceToken = Buffer.from(config.env.INTERNAL_SERVICE_TOKEN, 'utf8');
    this.privateKey = createPrivateKey(decodeBase64Pem(config.env.JWT_PRIVATE_KEY));
    this.publicKey = createPublicKey(decodeBase64Pem(config.env.JWT_PUBLIC_KEY));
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
    const accessToken = this.signJwt({ ...payload, typ: 'staff' }, this.accessTtlSeconds);
    return { accessToken, expiresIn: this.accessTtlSeconds };
  }

  async signRefreshToken(
    staffId: string,
    orgId: string,
  ): Promise<{ refreshToken: string; tokenHash: string; expiresAt: Date }> {
    const jti = randomBytes(18).toString('base64url');
    const refreshToken = this.signJwt(
      { sub: staffId, org_id: orgId, typ: 'refresh', jti },
      this.refreshTtlSeconds,
    );
    return {
      refreshToken,
      tokenHash: this.hashToken(refreshToken),
      expiresAt: new Date(Date.now() + this.refreshTtlSeconds * 1000),
    };
  }

  async verifyStaffAccessToken(token: string): Promise<StaffTokenPayload> {
    try {
      const payload = this.verifyJwt(token) as unknown as StaffTokenPayload;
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
      const payload = this.verifyJwt(token) as unknown as RefreshTokenPayload;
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

  private signJwt(payload: Record<string, unknown>, ttlSeconds: number): string {
    const issuedAt = Math.floor(Date.now() / 1000);
    const claims = {
      iss: this.config.env.JWT_ISSUER,
      iat: issuedAt,
      exp: issuedAt + ttlSeconds,
      ...payload,
    };
    const header = base64UrlEncode(JWT_HEADER);
    const body = base64UrlEncode(JSON.stringify(claims));
    const input = `${header}.${body}`;
    const signature = cryptoSign('RSA-SHA256', Buffer.from(input, 'utf8'), this.privateKey);
    return `${input}.${signature.toString('base64url')}`;
  }

  /** Signature + expiry check; every failure is a generic auth error to the caller. */
  private verifyJwt(token: string): Record<string, unknown> {
    const [encodedHeader, encodedPayload, encodedSignature] = splitJwt(token);

    const header = JSON.parse(Buffer.from(encodedHeader, 'base64url').toString('utf8')) as {
      alg?: unknown;
    };
    if (header.alg !== 'RS256') throw new Error('unexpected signing algorithm');

    const signatureOk = cryptoVerify(
      'RSA-SHA256',
      Buffer.from(`${encodedHeader}.${encodedPayload}`, 'utf8'),
      this.publicKey,
      Buffer.from(encodedSignature, 'base64url'),
    );
    if (!signatureOk) throw new Error('signature mismatch');

    const decoded: unknown = JSON.parse(Buffer.from(encodedPayload, 'base64url').toString('utf8'));
    if (decoded === null || typeof decoded !== 'object') throw new Error('empty payload');
    const payload = decoded as Record<string, unknown>;
    if (typeof payload.exp !== 'number' || payload.exp * 1000 <= Date.now()) {
      throw new Error('expired token');
    }
    return payload;
  }

  private hmac(body: string): Buffer {
    return createHmac('sha256', this.guestSecret).update(body).digest();
  }
}
