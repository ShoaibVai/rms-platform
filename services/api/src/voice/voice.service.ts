import { Inject, Injectable } from '@nestjs/common';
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
  GuestQuickRepliesResponse,
  VoiceFunnelEventRequest,
  VoiceMenuContextResponse,
  VoiceSessionBootstrapResponse,
  VoiceSessionEndResponse,
  VoiceTurnRequest,
  VoiceTurnResponse,
} from '@rms/shared-types';
import {
  Decimal,
  and,
  branches,
  desc,
  eq,
  gt,
  guestSessions,
  humanHelpRequests,
  isNull,
  orders,
  restaurantTables,
  sql,
  voiceSessions,
  voiceTurns,
} from '@rms/db/drizzle';
import type { DatabaseClient, Transaction } from '@rms/db/drizzle';
import { AuditService } from '../audit/audit.service.js';
import { TokenService } from '../auth/token.service.js';
import { DATABASE } from '../config/tokens.js';
import { OutboxService } from '../events/outbox.service.js';
import { MenuService } from '../menu/menu.service.js';
import { badRequest, conflict, forbidden, notFound, unauthorized } from '../platform/problems.js';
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

type VoiceSessionRow = typeof voiceSessions.$inferSelect;

function parseOrBadRequest<S extends z.ZodTypeAny>(
  schema: S,
  value: unknown,
  label: string,
): z.output<S> {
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
    @Inject(DATABASE) private readonly db: DatabaseClient,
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

    return this.tenant.drizzleTransactionFor(tenant, async (tx) => {
      // One join instead of three nested Prisma relations; `orders` is a left join so
      // the existence check below stays a single round trip.
      const [session] = await tx
        .select({
          id: guestSessions.id,
          branchId: guestSessions.branchId,
          tableId: guestSessions.tableId,
          token: guestSessions.token,
          locale: guestSessions.locale,
          branchName: branches.name,
          branchIsActive: branches.isActive,
          branchVoiceConfig: branches.voiceConfig,
          branchVoicePersonaName: branches.voicePersonaName,
          branchVoicePersonaAvatarUrl: branches.voicePersonaAvatarUrl,
          branchMenuVersion: branches.menuVersion,
          tableStatus: restaurantTables.status,
          orderId: orders.id,
        })
        .from(guestSessions)
        .innerJoin(branches, eq(branches.id, guestSessions.branchId))
        .leftJoin(restaurantTables, eq(restaurantTables.id, guestSessions.tableId))
        .leftJoin(orders, eq(orders.guestSessionId, guestSessions.id))
        .where(eq(guestSessions.id, claims.sid))
        .limit(1);

      if (!session || session.branchId !== claims.bid || !session.branchIsActive) {
        throw unauthorized('Guest session is no longer valid');
      }
      if (session.token !== this.tokens.hashToken(body.guest_token)) {
        throw unauthorized('Guest session token does not match');
      }
      if (session.tableId !== claims.tid) {
        throw forbidden('Guest session table scope mismatch');
      }
      if (session.orderId !== null && session.tableStatus === 'available') {
        throw unauthorized('Guest session ended: table is available');
      }

      const locale = body.locale ?? session.locale;
      const parsedLocale = localeSchema.safeParse(locale);
      if (!parsedLocale.success) throw badRequest('Unsupported voice locale');
      const config = voiceConfigSchema.safeParse(session.branchVoiceConfig);
      const voiceConfig = config.success ? config.data : {};
      const greeting = this.greetingFor(voiceConfig, parsedLocale.data);
      const persona = this.personaFor(
        {
          voicePersonaName: session.branchVoicePersonaName,
          voicePersonaAvatarUrl: session.branchVoicePersonaAvatarUrl,
        },
        voiceConfig,
      );
      const providers = voiceConfig.providers ?? {};
      const retentionDays = voiceConfig.retention_days ?? VOICE_DEFAULT_RETENTION_DAYS;

      const openSince = new Date(Date.now() - VOICE_SESSION_TTL_SECONDS * 1_000);
      const [open] = await tx
        .select()
        .from(voiceSessions)
        .where(
          and(
            eq(voiceSessions.guestSessionId, session.id),
            eq(voiceSessions.branchId, claims.bid),
            isNull(voiceSessions.endedAt),
            gt(voiceSessions.startedAt, openSince),
          ),
        )
        .orderBy(desc(voiceSessions.startedAt))
        .limit(1);

      let voiceSession: VoiceSessionRow;
      if (open) {
        voiceSession = open;
      } else {
        const [created] = await tx
          .insert(voiceSessions)
          .values({
            branchId: claims.bid,
            tableId: session.tableId,
            guestSessionId: session.id,
            locale: parsedLocale.data,
            consentRecording: false,
          })
          .returning();
        if (!created) throw new Error('voice session insert returned no row');
        voiceSession = created;
      }

      if (open && open.locale !== parsedLocale.data) {
        await tx
          .update(voiceSessions)
          .set({ locale: parsedLocale.data })
          .where(eq(voiceSessions.id, open.id));
      }

      if (!open) {
        await this.audit.recordDrizzle(tx, {
          orgId: claims.oid,
          branchId: claims.bid,
          actorRole: 'service',
          action: 'voice.session_started',
          entity: 'voice_session',
          entityId: voiceSession.id,
        });
        await this.outbox.appendDrizzle(tx, {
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
        branch_name: session.branchName,
        guest_session_id: session.id,
        table_id: voiceSession.tableId,
        locale: parsedLocale.data,
        persona,
        greeting,
        menu_version: Number(session.branchMenuVersion),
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

    return this.tenant.drizzleTransactionFor(
      { orgId: scope.orgId, branchIds: [scope.branchId] },
      (tx) => this.insertTurn(tx, scope.sessionId, body),
    );
  }

  /**
   * `POST /g/agent/turns` (UI-16 text fallback). The WS bridge owns session
   * creation, so this only appends to the guest's **active** session and answers
   * `409 voice-session-required` when there is none — never an implicit session,
   * which would fork the funnel analytics.
   */
  async appendGuestTurn(input: {
    orgId: string;
    branchId: string;
    guestSessionId: string;
    body: unknown;
  }): Promise<VoiceTurnResponse> {
    const body = parseOrBadRequest(voiceTurnRequestSchema, input.body, 'voice turn');
    const openSince = new Date(Date.now() - VOICE_SESSION_TTL_SECONDS * 1_000);

    const turn = await this.tenant.drizzleTransactionFor(
      { orgId: input.orgId, branchIds: [input.branchId] },
      async (tx) => {
        const [session] = await tx
          .select({ id: voiceSessions.id })
          .from(voiceSessions)
          .where(
            and(
              eq(voiceSessions.guestSessionId, input.guestSessionId),
              eq(voiceSessions.branchId, input.branchId),
              isNull(voiceSessions.endedAt),
              gt(voiceSessions.startedAt, openSince),
            ),
          )
          .orderBy(desc(voiceSessions.startedAt))
          .limit(1);
        if (!session) return null;
        return this.insertTurn(tx, session.id, body);
      },
    );

    if (!turn) {
      throw conflict(
        'voice-session-required',
        'No active voice session',
        'Open the voice waiter before posting turns; turns attach to the active session.',
      );
    }
    return turn;
  }

  /** CUS-14 quick replies for the guest PWA (UI-11) and the text fallback. */
  async guestQuickReplies(
    orgId: string,
    branchId: string,
    locale: 'en' | 'bn',
  ): Promise<GuestQuickRepliesResponse> {
    const { items } = await this.menu.getSuggestions(orgId, branchId);
    return {
      replies: items.map((item) => ({
        id: item.id,
        label: item.name[locale] ?? item.name.en ?? item.slug,
        menu_item_id: item.id,
        price: item.price,
      })),
    };
  }

  private async insertTurn(
    tx: Transaction,
    sessionId: string,
    body: VoiceTurnRequest,
  ): Promise<VoiceTurnResponse> {
    const [session] = await tx
      .select({ turnCount: voiceSessions.turnCount })
      .from(voiceSessions)
      .where(eq(voiceSessions.id, sessionId))
      .limit(1);
    if (!session) throw notFound('Voice session not found');

    const turnIdx = session.turnCount;
    await tx.insert(voiceTurns).values({
      sessionId,
      turnIdx,
      role: body.role,
      text: body.text,
      intent: body.intent ?? null,
      toolCalls: body.tool_calls,
      sttConfidence:
        body.stt_confidence === null || body.stt_confidence === undefined
          ? null
          : new Decimal(body.stt_confidence).toFixed(3),
      latencyMs: body.latency_ms,
    });
    await tx
      .update(voiceSessions)
      .set({ turnCount: sql`${voiceSessions.turnCount} + 1` })
      .where(eq(voiceSessions.id, sessionId));
    return { session_id: sessionId, turn_idx: turnIdx };
  }

  async reportEvent(sessionId: string, input: unknown): Promise<{ event_id: number }> {
    const body = parseOrBadRequest(voiceFunnelEventRequestSchema, input, 'voice funnel event');
    const scope = await this.lookup(sessionId);
    if (scope.endedAt) throw badRequest('Voice session has already ended');

    return this.tenant.drizzleTransactionFor(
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

    return this.tenant.drizzleTransactionFor(
      { orgId: scope.orgId, branchIds: [scope.branchId] },
      async (tx) => {
        const endedAt = new Date();
        const [updated] = await tx
          .update(voiceSessions)
          .set({
            outcome: body.outcome,
            turnCount: body.turn_count,
            sttConfidenceAvg:
              body.stt_confidence_avg === null
                ? null
                : new Decimal(body.stt_confidence_avg).toFixed(3),
            totalLatencyMs: body.total_latency_ms,
            endedAt,
          })
          .where(eq(voiceSessions.id, scope.sessionId))
          .returning({ id: voiceSessions.id });
        // Prisma's `update` raised P2025 here; keep the 404 for a vanished session
        // and never commit an audit/outbox row for a row that no longer exists.
        if (!updated) throw notFound('Voice session not found');
        await this.audit.recordDrizzle(tx, {
          orgId: scope.orgId,
          branchId: scope.branchId,
          actorRole: 'service',
          action: 'voice.session_ended',
          entity: 'voice_session',
          entityId: scope.sessionId,
          after: { outcome: body.outcome, turn_count: body.turn_count },
        });
        await this.outbox.appendDrizzle(tx, {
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
    tx: Transaction,
    scope: VoiceSessionScope,
    body: VoiceFunnelEventRequest,
  ): Promise<bigint> {
    if (body.type === 'voice.cart_first_item') {
      return this.outbox.appendDrizzle(tx, {
        aggregateType: 'voice_session',
        aggregateId: scope.sessionId,
        eventType: 'voice.cart_first_item',
        branchId: scope.branchId,
        payload: { session_id: scope.sessionId, menu_item_id: body.menu_item_id },
      });
    }

    if (body.type === 'voice.checkout_intended') {
      return this.outbox.appendDrizzle(tx, {
        aggregateType: 'voice_session',
        aggregateId: scope.sessionId,
        eventType: 'voice.checkout_intended',
        branchId: scope.branchId,
        payload: { session_id: scope.sessionId, cart_total: body.cart_total },
      });
    }

    const eventId = await this.outbox.appendDrizzle(tx, {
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
      const [table] = await tx
        .select({ label: restaurantTables.label })
        .from(restaurantTables)
        .where(eq(restaurantTables.id, scope.tableId))
        .limit(1);
      const [request] = await tx
        .insert(humanHelpRequests)
        .values({
          branchId: scope.branchId,
          tableId: scope.tableId,
          reason: body.reason,
          status: 'requested',
        })
        .returning({ id: humanHelpRequests.id, requestedAt: humanHelpRequests.requestedAt });
      if (!request) throw new Error('human help insert returned no row');
      await this.outbox.appendDrizzle(tx, {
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
    const result = await this.db.execute<{ lookup: unknown }>(
      sql`SELECT rms_voice_session_lookup(${sessionId}::uuid) AS lookup`,
    );
    const parsed = sessionScopeSchema.safeParse(result.rows[0]?.lookup);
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
