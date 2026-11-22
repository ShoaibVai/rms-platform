import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import type { PrismaClient } from '@prisma/client';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import {
  VOICE_DEFAULT_RETENTION_DAYS,
  VOICE_SESSION_TTL_SECONDS,
  localeSchema,
  voiceFunnelEventRequestSchema,
  voiceProviderOverridesSchema,
  voiceSessionBootstrapRequestSchema,
  voiceSessionEndRequestSchema,
  voiceTurnRequestSchema,
} from '@rms/shared-types';
import type {
  VoiceFunnelEventRequest,
  VoiceMenuContextResponse,
  VoiceSessionBootstrapResponse,
  VoiceSessionEndResponse,
  VoiceTurnResponse,
} from '@rms/shared-types';
import { AuditService } from '../audit/audit.service.js';
import { TokenService } from '../auth/token.service.js';
import { PRISMA } from '../config/tokens.js';
import { OutboxService } from '../events/outbox.service.js';
import { MenuService } from '../menu/menu.service.js';
import { badRequest, forbidden, notFound, unauthorized } from '../platform/problems.js';
import { TenantService } from '../platform/tenant.service.js';

const voiceConfigSchema = z
  .object({
    greeting: z.union([z.string(), z.record(z.string())]).optional(),
    persona_name: z.string().min(1).optional(),
    persona_avatar_url: z.string().url().optional(),
    providers: voiceProviderOverridesSchema.optional(),
    retention_days: z.number().int().positive().optional(),
  })
  .passthrough();

const sessionScopeSchema = z.object({
  session_id: z.string().uuid(),
  org_id: z.string().uuid(),
  branch_id: z.string().uuid(),
  guest_session_id: z.string().uuid().nullable(),
  table_id: z.string().uuid().nullable(),
  locale: localeSchema,
  consent_recording: z.boolean(),
  started_at: z.string(),
  ended_at: z.string().nullable(),
  outcome: z.string().nullable(),
  turn_count: z.number().int().nonnegative(),
});

export interface VoiceSessionScope {
  sessionId: string;
  orgId: string;
  branchId: string;
  guestSessionId: string | null;
  tableId: string | null;
  locale: 'en' | 'bn';
  consentRecording: boolean;
  startedAt: string;
  endedAt: string | null;
  outcome: string | null;
  turnCount: number;
}

function parseOrBadRequest<T>(schema: z.ZodType<T>, value: unknown, label: string): T {
  const parsed = schema.safeParse(value);
  if (!parsed.success) {
    throw badRequest(`${label} failed validation`, {
      errors: parsed.error.issues.map((issue) => ({
        path: issue.path.join('.'),
        message: issue.message,
      })),
    });
  }
  return parsed.data;
}

@Injectable()
export class VoiceService {
  constructor(
    @Inject(PRISMA) private readonly prisma: PrismaClient,
    private readonly tokens: TokenService,
    private readonly tenant: TenantService,
    private readonly menu: MenuService,
    private readonly outbox: OutboxService,
    private readonly audit: AuditService,
  ) {}

  /**
   * Verify the guest token, then create or resume the voice session. Provider
   * choice is returned from the branch config so the gateway never branches on
   * a vendor at a call site (ADR-005).
   */
  async bootstrap(input: unknown): Promise<VoiceSessionBootstrapResponse> {
    const body = parseOrBadRequest(
      voiceSessionBootstrapRequestSchema,
      input,
      'voice session bootstrap',
    );
    const claims = this.tokens.verifyGuestToken(body.guest_token);
    const tenant = { orgId: claims.oid, branchIds: [claims.bid] };

    return this.tenant.transactionFor(tenant, async (tx) => {
      const session = await tx.guestSession.findUnique({
        where: { id: claims.sid },
        include: {
          branch: true,
          table: { select: { status: true } },
          orders: { select: { id: true }, take: 1 },
        },
      });
      if (!session || session.branchId !== claims.bid || !session.branch.isActive) {
        throw unauthorized('Guest session is no longer valid');
      }
      if (session.token !== this.tokens.hashToken(body.guest_token)) {
        throw unauthorized('Guest session token does not match');
      }
      if (session.tableId !== claims.tid) {
        throw forbidden('Guest session table scope mismatch');
      }
      if (session.orders.length > 0 && session.table?.status === 'available') {
        throw unauthorized('Guest session ended: table is available');
      }

      const locale = body.locale ?? session.locale;
      const parsedLocale = localeSchema.safeParse(locale);
      if (!parsedLocale.success) throw badRequest('Unsupported voice locale');
      const config = voiceConfigSchema.safeParse(session.branch.voiceConfig);
      const voiceConfig = config.success ? config.data : {};
      const greeting = this.greetingFor(voiceConfig, parsedLocale.data);
      const persona = this.personaFor(session.branch, voiceConfig);
      const providers = voiceConfig.providers ?? {};
      const retentionDays = voiceConfig.retention_days ?? VOICE_DEFAULT_RETENTION_DAYS;

      const open = await tx.voiceSession.findFirst({
        where: {
          guestSessionId: session.id,
          branchId: claims.bid,
          endedAt: null,
          startedAt: { gt: new Date(Date.now() - VOICE_SESSION_TTL_SECONDS * 1_000) },
        },
        orderBy: { startedAt: 'desc' },
      });

      const voiceSession =
        open ??
        (await tx.voiceSession.create({
          data: {
            branchId: claims.bid,
            tableId: session.tableId,
            guestSessionId: session.id,
            locale: parsedLocale.data,
            consentRecording: false,
          },
        }));

      if (open && open.locale !== parsedLocale.data) {
        await tx.voiceSession.update({
          where: { id: open.id },
          data: { locale: parsedLocale.data },
        });
      }

      if (!open) {
        await this.audit.record(tx, {
          orgId: claims.oid,
          branchId: claims.bid,
          actorRole: 'service',
          action: 'voice.session_started',
          entity: 'voice_session',
          entityId: voiceSession.id,
        });
        await this.outbox.append(tx, {
          aggregateType: 'voice_session',
          aggregateId: voiceSession.id,
          eventType: 'voice.session_started',
          branchId: claims.bid,
          payload: {
            session_id: voiceSession.id,
            branch_id: claims.bid,
            locale: parsedLocale.data,
          },
        });
      }

      return {
        session_id: voiceSession.id,
        org_id: claims.oid,
        branch_id: claims.bid,
        branch_name: session.branch.name,
        guest_session_id: session.id,
        table_id: voiceSession.tableId,
        locale: parsedLocale.data,
        persona,
        greeting,
        menu_version: Number(session.branch.menuVersion),
        providers,
        retention_days: retentionDays,
      };
    });
  }

  async menuContext(sessionId: string): Promise<VoiceMenuContextResponse> {
    const scope = await this.lookup(sessionId);
    const menu = await this.menu.getVoiceMenuContext(scope.orgId, scope.branchId, scope.locale);
    return {
      session_id: scope.sessionId,
      branch_id: scope.branchId,
      menu_version: menu.menu_version,
      items: menu.items,
    };
  }

  async appendTurn(sessionId: string, input: unknown): Promise<VoiceTurnResponse> {
    const body = parseOrBadRequest(voiceTurnRequestSchema, input, 'voice turn');
    const scope = await this.lookup(sessionId);
    if (scope.endedAt) throw badRequest('Voice session has already ended');

    return this.tenant.transactionFor(
      { orgId: scope.orgId, branchIds: [scope.branchId] },
      async (tx) => {
        const session = await tx.voiceSession.findUniqueOrThrow({
          where: { id: scope.sessionId },
          select: { turnCount: true },
        });
        const turnIdx = session.turnCount;
        await tx.voiceTurn.create({
          data: {
            sessionId: scope.sessionId,
            turnIdx,
            role: body.role,
            text: body.text,
            intent: body.intent ?? null,
            toolCalls: body.tool_calls as Prisma.InputJsonValue,
            sttConfidence:
              body.stt_confidence === null || body.stt_confidence === undefined
                ? null
                : new Prisma.Decimal(body.stt_confidence.toFixed(3)),
            latencyMs: body.latency_ms as Prisma.InputJsonValue,
          },
        });
        await tx.voiceSession.update({
          where: { id: scope.sessionId },
          data: { turnCount: { increment: 1 } },
        });
        return { session_id: scope.sessionId, turn_idx: turnIdx };
      },
    );
  }

  async reportEvent(sessionId: string, input: unknown): Promise<{ event_id: number }> {
    const body = parseOrBadRequest(voiceFunnelEventRequestSchema, input, 'voice funnel event');
    const scope = await this.lookup(sessionId);
    if (scope.endedAt) throw badRequest('Voice session has already ended');

    return this.tenant.transactionFor(
      { orgId: scope.orgId, branchIds: [scope.branchId] },
      async (tx) => {
        const eventId = await this.appendFunnelEvent(tx, scope, body);
        return { event_id: Number(eventId) };
      },
    );
  }

  async end(sessionId: string, input: unknown): Promise<VoiceSessionEndResponse> {
    const body = parseOrBadRequest(voiceSessionEndRequestSchema, input, 'voice session end');
    const scope = await this.lookup(sessionId);
    if (scope.endedAt) {
      return { session_id: scope.sessionId, ended_at: scope.endedAt };
    }

    return this.tenant.transactionFor(
      { orgId: scope.orgId, branchIds: [scope.branchId] },
      async (tx) => {
        const endedAt = new Date();
        await tx.voiceSession.update({
          where: { id: scope.sessionId },
          data: {
            outcome: body.outcome,
            turnCount: body.turn_count,
            sttConfidenceAvg:
              body.stt_confidence_avg === null
                ? null
                : new Prisma.Decimal(body.stt_confidence_avg.toFixed(3)),
            totalLatencyMs: body.total_latency_ms,
            endedAt,
          },
        });
        await this.audit.record(tx, {
          orgId: scope.orgId,
          branchId: scope.branchId,
          actorRole: 'service',
          action: 'voice.session_ended',
          entity: 'voice_session',
          entityId: scope.sessionId,
          after: {
            outcome: body.outcome,
            turn_count: body.turn_count,
          },
        });
        await this.outbox.append(tx, {
          aggregateType: 'voice_session',
          aggregateId: scope.sessionId,
          eventType: 'voice.session_ended',
          branchId: scope.branchId,
          payload: {
            session_id: scope.sessionId,
            outcome: body.outcome,
            turn_count: body.turn_count,
            stt_confidence_avg: body.stt_confidence_avg,
            total_latency_ms: body.total_latency_ms,
          },
        });
        return { session_id: scope.sessionId, ended_at: endedAt.toISOString() };
      },
    );
  }

  private async appendFunnelEvent(
    tx: Prisma.TransactionClient,
    scope: VoiceSessionScope,
    body: VoiceFunnelEventRequest,
  ): Promise<bigint> {
    if (body.type === 'voice.cart_first_item') {
      return this.outbox.append(tx, {
        aggregateType: 'voice_session',
        aggregateId: scope.sessionId,
        eventType: 'voice.cart_first_item',
        branchId: scope.branchId,
        payload: { session_id: scope.sessionId, menu_item_id: body.menu_item_id },
      });
    }

    if (body.type === 'voice.checkout_intended') {
      return this.outbox.append(tx, {
        aggregateType: 'voice_session',
        aggregateId: scope.sessionId,
        eventType: 'voice.checkout_intended',
        branchId: scope.branchId,
        payload: { session_id: scope.sessionId, cart_total: body.cart_total },
      });
    }

    const eventId = await this.outbox.append(tx, {
      aggregateType: 'voice_session',
      aggregateId: scope.sessionId,
      eventType: 'voice.handoff',
      branchId: scope.branchId,
      payload: { session_id: scope.sessionId, reason: body.reason },
    });

    // CUS-09 / UI-14: a handoff must also reach the staff help room. The table
    // may be null for a takeaway voice session, in which case the funnel event
    // is the only record.
    if (scope.tableId) {
      const table = await tx.restaurantTable.findUnique({
        where: { id: scope.tableId },
        select: { label: true },
      });
      const request = await tx.humanHelpRequest.create({
        data: {
          branchId: scope.branchId,
          tableId: scope.tableId,
          reason: body.reason,
          status: 'requested',
        },
      });
      await this.outbox.append(tx, {
        aggregateType: 'human_help_request',
        aggregateId: request.id,
        eventType: 'human_help.requested',
        branchId: scope.branchId,
        payload: {
          request_id: request.id,
          table_id: scope.tableId,
          table_label: table?.label,
          reason: body.reason,
          requested_at: request.requestedAt.toISOString(),
        },
      });
    }

    return eventId;
  }

  private async lookup(sessionId: string): Promise<VoiceSessionScope> {
    const rows = await this.prisma.$queryRaw<Array<{ lookup: unknown }>>`
      SELECT rms_voice_session_lookup(${sessionId}::uuid) AS lookup
    `;
    const parsed = sessionScopeSchema.safeParse(rows[0]?.lookup);
    if (!parsed.success) throw notFound('Voice session not found');
    return {
      sessionId: parsed.data.session_id,
      orgId: parsed.data.org_id,
      branchId: parsed.data.branch_id,
      guestSessionId: parsed.data.guest_session_id,
      tableId: parsed.data.table_id,
      locale: parsed.data.locale,
      consentRecording: parsed.data.consent_recording,
      startedAt: parsed.data.started_at,
      endedAt: parsed.data.ended_at,
      outcome: parsed.data.outcome,
      turnCount: parsed.data.turn_count,
    };
  }

  private greetingFor(config: z.infer<typeof voiceConfigSchema>, locale: 'en' | 'bn'): string {
    if (typeof config.greeting === 'string' && config.greeting.length > 0) {
      return config.greeting;
    }
    if (config.greeting && typeof config.greeting === 'object') {
      return (
        config.greeting[locale] ??
        config.greeting.en ??
        (locale === 'bn' ? 'স্বাগতম! কী খেতে চান?' : 'Welcome! What can I get you today?')
      );
    }
    return locale === 'bn' ? 'স্বাগতম! কী খেতে চান?' : 'Welcome! What can I get you today?';
  }

  private personaFor(
    branch: {
      voicePersonaName: string | null;
      voicePersonaAvatarUrl: string | null;
    },
    config: z.infer<typeof voiceConfigSchema>,
  ): { name: string; avatar_url: string | null } {
    const name = branch.voicePersonaName ?? config.persona_name ?? 'Aria';
    const avatarCandidate = branch.voicePersonaAvatarUrl ?? config.persona_avatar_url;
    const avatar = z.string().url().safeParse(avatarCandidate);
    return { name, avatar_url: avatar.success ? avatar.data : null };
  }
}
