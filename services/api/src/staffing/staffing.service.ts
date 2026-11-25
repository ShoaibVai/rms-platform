import argon2 from 'argon2';
import { randomBytes } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import {
  and,
  asc,
  desc,
  eq,
  gte,
  inArray,
  isNull,
  lte,
  roles,
  schedules,
  shifts,
  staffBranchRoles,
  staffUsers,
  timeEntries,
  tipPoolEntries,
} from '@rms/db/drizzle';
import type { StaffInviteResponse } from '@rms/shared-types';
import { AuditService } from '../audit/audit.service.js';
import { badRequest, conflict, forbidden, notFound } from '../platform/problems.js';
import { TenantService } from '../platform/tenant.service.js';
import type { PutScheduleDto } from './dto/staffing.dto.js';

interface ScheduleRow {
  id: string;
  staff_id: string;
  staff_name: string;
  work_date: string;
  start_at: string;
  end_at: string;
  role: string | null;
}

interface TimeclockRow {
  id: string;
  staff_id: string;
  staff_name: string;
  clock_in: string;
  clock_out: string | null;
  hours: number;
}

function dayKey(date?: string): string {
  if (date) return date;
  return new Date().toISOString().slice(0, 10);
}

/** `time` columns are exposed as 'HH:MM:SS'; the wire contract is 'HH:MM'. */
function clockTime(value: string): string {
  return value.slice(0, 5);
}

/** MGT-06/07: schedules, time clock and payroll preview (hours + tips). */
@Injectable()
export class StaffingService {
  constructor(
    private readonly tenant: TenantService,
    private readonly audit: AuditService,
  ) {}

  async invite(input: {
    orgId: string;
    branchIds: string[];
    actorId: string;
    dto: {
      email: string;
      full_name: string;
      phone?: string | null;
      branch_ids: string[];
      role_id: string;
    };
  }): Promise<StaffInviteResponse> {
    const branchIds = [...new Set(input.dto.branch_ids)];
    if (branchIds.some((branchId) => !input.branchIds.includes(branchId))) {
      throw forbidden('Branch is outside your token scope');
    }
    const temporaryPassword = randomBytes(12).toString('base64url');
    const passwordHash = await argon2.hash(temporaryPassword, { type: argon2.argon2id });

    return this.tenant.drizzleTransactionFor({ orgId: input.orgId, branchIds }, async (tx) => {
      const [role] = await tx
        .select({ id: roles.id, key: roles.key })
        .from(roles)
        .where(and(eq(roles.id, input.dto.role_id), eq(roles.orgId, input.orgId)))
        .limit(1);
      if (!role) throw notFound('Role not found');

      try {
        const [created] = await tx
          .insert(staffUsers)
          .values({
            orgId: input.orgId,
            email: input.dto.email,
            fullName: input.dto.full_name,
            phone: input.dto.phone ?? null,
            passwordHash,
          })
          .returning({
            id: staffUsers.id,
            email: staffUsers.email,
            fullName: staffUsers.fullName,
          });
        if (!created) throw new Error('staff insert returned no row');

        await tx
          .insert(staffBranchRoles)
          .values(
            branchIds.map((branchId) => ({
              staffId: created.id,
              branchId,
              roleId: role.id,
            })),
          )
          .onConflictDoNothing();

        await this.audit.recordDrizzle(tx, {
          orgId: input.orgId,
          actorId: input.actorId,
          actorRole: 'admin',
          action: 'staff.invited',
          entity: 'staff_users',
          entityId: created.id,
          after: {
            email: created.email,
            branches: branchIds,
            role: role.key,
          },
        });

        return {
          staff: {
            id: created.id,
            email: created.email,
            full_name: created.fullName,
            roles: [{ id: role.id, key: role.key }],
          },
          temporary_password: temporaryPassword,
        };
      } catch (error) {
        if (isUniqueViolation(error)) {
          throw conflict(
            'staff-email-taken',
            'Email already in use',
            'That email already belongs to a staff member.',
          );
        }
        throw error;
      }
    });
  }

  async staff(orgId: string): Promise<{
    staff: Array<{ id: string; full_name: string; roles: Array<{ id: string; key: string }> }>;
  }> {
    return this.tenant.drizzleTransactionFor({ orgId, branchIds: [] }, async (tx) => {
      const rows = await tx
        .select({ id: staffUsers.id, fullName: staffUsers.fullName })
        .from(staffUsers)
        .where(eq(staffUsers.orgId, orgId))
        .orderBy(asc(staffUsers.fullName));

      const ids = rows.map((row) => row.id);
      const assignments = ids.length
        ? await tx
            .select({
              staffId: staffBranchRoles.staffId,
              roleId: roles.id,
              roleKey: roles.key,
            })
            .from(staffBranchRoles)
            .innerJoin(roles, eq(staffBranchRoles.roleId, roles.id))
            .where(inArray(staffBranchRoles.staffId, ids))
        : [];

      return {
        staff: rows.map((row) => ({
          id: row.id,
          full_name: row.fullName,
          roles: assignments
            .filter((entry) => entry.staffId === row.id)
            .map((entry) => ({ id: entry.roleId, key: entry.roleKey })),
        })),
      };
    });
  }

  async schedule(
    orgId: string,
    branchId: string,
    from?: string,
    to?: string,
  ): Promise<{ schedule: ScheduleRow[] }> {
    const start = dayKey(from);
    const end = to ?? start;
    if (Number.isNaN(new Date(`${start}T00:00:00.000Z`).getTime())) {
      throw badRequest('Invalid schedule range');
    }
    return this.tenant.drizzleTransactionFor({ orgId, branchIds: [branchId] }, async (tx) => {
      const rows = await tx
        .select({
          id: schedules.id,
          staffId: schedules.staffId,
          staffName: staffUsers.fullName,
          workDate: schedules.workDate,
          startAt: schedules.startAt,
          endAt: schedules.endAt,
          roleKey: roles.key,
        })
        .from(schedules)
        .innerJoin(staffUsers, eq(schedules.staffId, staffUsers.id))
        .leftJoin(roles, eq(schedules.roleId, roles.id))
        .where(
          and(
            eq(schedules.branchId, branchId),
            gte(schedules.workDate, start),
            lte(schedules.workDate, end),
          ),
        )
        .orderBy(asc(schedules.workDate), asc(schedules.startAt));
      return {
        schedule: rows.map((row) => ({
          id: row.id,
          staff_id: row.staffId,
          staff_name: row.staffName,
          work_date: row.workDate,
          start_at: clockTime(row.startAt),
          end_at: clockTime(row.endAt),
          role: row.roleKey ?? null,
        })),
      };
    });
  }

  async putSchedule(input: {
    orgId: string;
    branchId: string;
    staffId: string;
    dto: PutScheduleDto;
  }): Promise<{ schedule: ScheduleRow[] }> {
    const from = input.dto.from;
    const to = input.dto.to;
    if (
      Number.isNaN(new Date(`${from}T00:00:00.000Z`).getTime()) ||
      Number.isNaN(new Date(`${to}T00:00:00.000Z`).getTime())
    ) {
      throw badRequest('Invalid schedule range');
    }
    await this.tenant.drizzleTransactionFor(
      { orgId: input.orgId, branchIds: [input.branchId] },
      async (tx) => {
        await tx
          .delete(schedules)
          .where(
            and(
              eq(schedules.branchId, input.branchId),
              gte(schedules.workDate, from),
              lte(schedules.workDate, to),
            ),
          );
        for (const entry of input.dto.entries) {
          const [staff] = await tx
            .select({ id: staffUsers.id })
            .from(staffUsers)
            .where(and(eq(staffUsers.id, entry.staff_id), eq(staffUsers.orgId, input.orgId)))
            .limit(1);
          if (!staff) throw notFound('Staff member not found');
          await tx.insert(schedules).values({
            branchId: input.branchId,
            staffId: entry.staff_id,
            workDate: entry.work_date,
            startAt: `${entry.start_at}:00`,
            endAt: `${entry.end_at}:00`,
            roleId: entry.role_id ?? null,
          });
        }
        await this.audit.recordDrizzle(tx, {
          orgId: input.orgId,
          branchId: input.branchId,
          actorId: input.staffId,
          actorRole: 'manager',
          action: 'schedule.updated',
          entity: 'schedules',
          entityId: input.branchId,
          after: { from, to, entries: input.dto.entries.length },
        });
      },
    );
    return this.schedule(input.orgId, input.branchId, from, to);
  }

  async timeclock(
    orgId: string,
    branchId: string,
    date?: string,
  ): Promise<{ entries: TimeclockRow[] }> {
    const start = new Date(`${dayKey(date)}T00:00:00.000Z`);
    start.setUTCHours(0, 0, 0, 0);
    const end = new Date(start);
    end.setUTCDate(end.getUTCDate() + 1);
    return this.tenant.drizzleTransactionFor({ orgId, branchIds: [branchId] }, async (tx) => {
      const rows = await tx
        .select({
          id: timeEntries.id,
          staffId: timeEntries.staffId,
          staffName: staffUsers.fullName,
          clockIn: timeEntries.clockIn,
          clockOut: timeEntries.clockOut,
        })
        .from(timeEntries)
        .innerJoin(staffUsers, eq(timeEntries.staffId, staffUsers.id))
        .where(
          and(
            eq(timeEntries.branchId, branchId),
            gte(timeEntries.clockIn, start),
            lte(timeEntries.clockIn, end),
          ),
        )
        .orderBy(asc(timeEntries.clockIn));
      return {
        entries: rows.map((row) => ({
          id: row.id,
          staff_id: row.staffId,
          staff_name: row.staffName,
          clock_in: row.clockIn.toISOString(),
          clock_out: row.clockOut?.toISOString() ?? null,
          hours: hoursBetween(row.clockIn, row.clockOut),
        })),
      };
    });
  }

  async current(
    orgId: string,
    branchId: string,
    staffId: string,
  ): Promise<{ entry_id: string; clock_in: string } | null> {
    return this.tenant.drizzleTransactionFor({ orgId, branchIds: [branchId] }, async (tx) => {
      const [open] = await tx
        .select({ id: timeEntries.id, clockIn: timeEntries.clockIn })
        .from(timeEntries)
        .where(
          and(
            eq(timeEntries.branchId, branchId),
            eq(timeEntries.staffId, staffId),
            isNull(timeEntries.clockOut),
          ),
        )
        .orderBy(desc(timeEntries.clockIn))
        .limit(1);
      return open ? { entry_id: open.id, clock_in: open.clockIn.toISOString() } : null;
    });
  }

  async clock(input: {
    orgId: string;
    branchId: string;
    staffId: string;
    action: 'in' | 'out';
  }): Promise<{ entry_id: string; clock_in: string; clock_out: string | null }> {
    return this.tenant.drizzleTransactionFor(
      { orgId: input.orgId, branchIds: [input.branchId] },
      async (tx) => {
        const [open] = await tx
          .select({ id: timeEntries.id, clockIn: timeEntries.clockIn })
          .from(timeEntries)
          .where(
            and(
              eq(timeEntries.branchId, input.branchId),
              eq(timeEntries.staffId, input.staffId),
              isNull(timeEntries.clockOut),
            ),
          )
          .orderBy(desc(timeEntries.clockIn))
          .limit(1);
        if (input.action === 'in') {
          if (open) {
            return {
              entry_id: open.id,
              clock_in: open.clockIn.toISOString(),
              clock_out: null,
            };
          }
          const [created] = await tx
            .insert(timeEntries)
            .values({
              branchId: input.branchId,
              staffId: input.staffId,
              clockIn: new Date(),
            })
            .returning({ id: timeEntries.id, clockIn: timeEntries.clockIn });
          if (!created) throw new Error('time entry insert returned no row');
          return {
            entry_id: created.id,
            clock_in: created.clockIn.toISOString(),
            clock_out: null,
          };
        }
        if (!open) throw badRequest('No open time entry');
        const [closed] = await tx
          .update(timeEntries)
          .set({ clockOut: new Date() })
          .where(eq(timeEntries.id, open.id))
          .returning({
            id: timeEntries.id,
            clockIn: timeEntries.clockIn,
            clockOut: timeEntries.clockOut,
          });
        if (!closed) throw new Error('time entry update returned no row');
        return {
          entry_id: closed.id,
          clock_in: closed.clockIn.toISOString(),
          clock_out: closed.clockOut?.toISOString() ?? null,
        };
      },
    );
  }

  async payrollPreview(
    orgId: string,
    branchId: string,
    from: string,
    to: string,
  ): Promise<{
    rows: Array<{
      staff_id: string;
      staff_name: string;
      hours: number;
      shifts: number;
      tips: string;
    }>;
    totals: { hours: number; tips: string };
  }> {
    const start = new Date(`${from}T00:00:00.000Z`);
    const end = new Date(`${to}T23:59:59.999Z`);
    if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) {
      throw badRequest('Invalid payroll range');
    }
    return this.tenant.drizzleTransactionFor({ orgId, branchIds: [branchId] }, async (tx) => {
      const entries = await tx
        .select({
          staffId: timeEntries.staffId,
          staffName: staffUsers.fullName,
          clockIn: timeEntries.clockIn,
          clockOut: timeEntries.clockOut,
        })
        .from(timeEntries)
        .innerJoin(staffUsers, eq(timeEntries.staffId, staffUsers.id))
        .where(
          and(
            eq(timeEntries.branchId, branchId),
            gte(timeEntries.clockIn, start),
            lte(timeEntries.clockIn, end),
          ),
        );
      const tips = await tx
        .select({
          staffId: tipPoolEntries.staffId,
          staffName: staffUsers.fullName,
          amount: tipPoolEntries.amount,
        })
        .from(tipPoolEntries)
        .innerJoin(shifts, eq(tipPoolEntries.shiftId, shifts.id))
        .innerJoin(staffUsers, eq(tipPoolEntries.staffId, staffUsers.id))
        .where(
          and(
            eq(shifts.branchId, branchId),
            gte(shifts.openedAt, start),
            lte(shifts.openedAt, end),
          ),
        );

      const map = new Map<string, { name: string; hours: number; shifts: number; tips: number }>();
      for (const entry of entries) {
        const row = map.get(entry.staffId) ?? {
          name: entry.staffName,
          hours: 0,
          shifts: 0,
          tips: 0,
        };
        row.hours += hoursBetween(entry.clockIn, entry.clockOut);
        row.shifts += 1;
        map.set(entry.staffId, row);
      }
      for (const tip of tips) {
        const row = map.get(tip.staffId) ?? {
          name: tip.staffName,
          hours: 0,
          shifts: 0,
          tips: 0,
        };
        row.tips += Number(tip.amount);
        map.set(tip.staffId, row);
      }

      const rows = [...map.entries()]
        .map(([staffId, row]) => ({
          staff_id: staffId,
          staff_name: row.name,
          hours: Number(row.hours.toFixed(2)),
          shifts: row.shifts,
          tips: row.tips.toFixed(2),
        }))
        .sort((a, b) => a.staff_name.localeCompare(b.staff_name));
      return {
        rows,
        totals: {
          hours: Number(rows.reduce((sum, row) => sum + row.hours, 0).toFixed(2)),
          tips: rows.reduce((sum, row) => sum + Number(row.tips), 0).toFixed(2),
        },
      };
    });
  }
}

function hoursBetween(from: Date, to: Date | null): number {
  if (!to) return 0;
  return Math.max(0, (to.getTime() - from.getTime()) / 3_600_000);
}

/** Postgres 23505 (wrapped by DrizzleQueryError) means the email is already taken. */
function isUniqueViolation(error: unknown): boolean {
  let current: unknown = error;
  for (let depth = 0; depth < 4 && typeof current === 'object' && current !== null; depth += 1) {
    if ((current as { code?: unknown }).code === '23505') return true;
    current = (current as { cause?: unknown }).cause;
  }
  return false;
}
