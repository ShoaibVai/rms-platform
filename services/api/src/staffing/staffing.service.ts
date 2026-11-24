import { Injectable } from '@nestjs/common';
import { AuditService } from '../audit/audit.service.js';
import { badRequest, notFound } from '../platform/problems.js';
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

/** MGT-06/07: schedules, time clock and payroll preview (hours + tips). */
@Injectable()
export class StaffingService {
  constructor(
    private readonly tenant: TenantService,
    private readonly audit: AuditService,
  ) {}

  async staff(orgId: string): Promise<{
    staff: Array<{ id: string; full_name: string; roles: Array<{ id: string; key: string }> }>;
  }> {
    return this.tenant.transactionFor({ orgId, branchIds: [] }, async (tx) => {
      const rows = await tx.staffUser.findMany({
        where: { orgId },
        orderBy: { fullName: 'asc' },
        include: { staffBranchRoles: { include: { role: { select: { id: true, key: true } } } } },
      });
      return {
        staff: rows.map((row) => ({
          id: row.id,
          full_name: row.fullName,
          roles: row.staffBranchRoles.map((entry) => ({
            id: entry.role.id,
            key: entry.role.key,
          })),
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
    const start = from ? new Date(`${from}T00:00:00.000Z`) : new Date();
    const end = to ? new Date(`${to}T00:00:00.000Z`) : new Date(start);
    if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) {
      throw badRequest('Invalid schedule range');
    }
    return this.tenant.transactionFor({ orgId, branchIds: [branchId] }, async (tx) => {
      const rows = await tx.schedule.findMany({
        where: { branchId, workDate: { gte: start, lte: end } },
        orderBy: [{ workDate: 'asc' }, { startAt: 'asc' }],
        include: { staff: { select: { fullName: true } }, role: { select: { key: true } } },
      });
      return {
        schedule: rows.map((row) => ({
          id: row.id,
          staff_id: row.staffId,
          staff_name: row.staff.fullName,
          work_date: row.workDate.toISOString().slice(0, 10),
          start_at: row.startAt.toISOString().slice(11, 16),
          end_at: row.endAt.toISOString().slice(11, 16),
          role: row.role?.key ?? null,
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
    const from = new Date(`${input.dto.from}T00:00:00.000Z`);
    const to = new Date(`${input.dto.to}T00:00:00.000Z`);
    if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime())) {
      throw badRequest('Invalid schedule range');
    }
    await this.tenant.transactionFor(
      { orgId: input.orgId, branchIds: [input.branchId] },
      async (tx) => {
        await tx.schedule.deleteMany({
          where: { branchId: input.branchId, workDate: { gte: from, lte: to } },
        });
        for (const entry of input.dto.entries) {
          const staff = await tx.staffUser.findFirst({
            where: { id: entry.staff_id, orgId: input.orgId },
            select: { id: true },
          });
          if (!staff) throw notFound('Staff member not found');
          await tx.schedule.create({
            data: {
              branchId: input.branchId,
              staffId: entry.staff_id,
              workDate: new Date(`${entry.work_date}T00:00:00.000Z`),
              startAt: new Date(`1970-01-01T${entry.start_at}:00.000Z`),
              endAt: new Date(`1970-01-01T${entry.end_at}:00.000Z`),
              roleId: entry.role_id ?? null,
            },
          });
        }
        await this.audit.record(tx, {
          orgId: input.orgId,
          branchId: input.branchId,
          actorId: input.staffId,
          actorRole: 'manager',
          action: 'schedule.updated',
          entity: 'schedules',
          entityId: input.branchId,
          after: { from: input.dto.from, to: input.dto.to, entries: input.dto.entries.length },
        });
      },
    );
    return this.schedule(input.orgId, input.branchId, input.dto.from, input.dto.to);
  }

  async timeclock(
    orgId: string,
    branchId: string,
    date?: string,
  ): Promise<{ entries: TimeclockRow[] }> {
    const start = date ? new Date(`${date}T00:00:00.000Z`) : new Date();
    start.setUTCHours(0, 0, 0, 0);
    const end = new Date(start);
    end.setUTCDate(end.getUTCDate() + 1);
    return this.tenant.transactionFor({ orgId, branchIds: [branchId] }, async (tx) => {
      const rows = await tx.timeEntry.findMany({
        where: { branchId, clockIn: { gte: start, lt: end } },
        orderBy: { clockIn: 'asc' },
        include: { staff: { select: { fullName: true } } },
      });
      return {
        entries: rows.map((row) => ({
          id: row.id,
          staff_id: row.staffId,
          staff_name: row.staff.fullName,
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
    return this.tenant.transactionFor({ orgId, branchIds: [branchId] }, async (tx) => {
      const open = await tx.timeEntry.findFirst({
        where: { branchId, staffId, clockOut: null },
        orderBy: { clockIn: 'desc' },
      });
      return open ? { entry_id: open.id, clock_in: open.clockIn.toISOString() } : null;
    });
  }

  async clock(input: {
    orgId: string;
    branchId: string;
    staffId: string;
    action: 'in' | 'out';
  }): Promise<{ entry_id: string; clock_in: string; clock_out: string | null }> {
    return this.tenant.transactionFor(
      { orgId: input.orgId, branchIds: [input.branchId] },
      async (tx) => {
        const open = await tx.timeEntry.findFirst({
          where: { branchId: input.branchId, staffId: input.staffId, clockOut: null },
          orderBy: { clockIn: 'desc' },
        });
        if (input.action === 'in') {
          if (open) {
            return {
              entry_id: open.id,
              clock_in: open.clockIn.toISOString(),
              clock_out: null,
            };
          }
          const created = await tx.timeEntry.create({
            data: { branchId: input.branchId, staffId: input.staffId, clockIn: new Date() },
          });
          return {
            entry_id: created.id,
            clock_in: created.clockIn.toISOString(),
            clock_out: null,
          };
        }
        if (!open) throw badRequest('No open time entry');
        const closed = await tx.timeEntry.update({
          where: { id: open.id },
          data: { clockOut: new Date() },
        });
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
    return this.tenant.transactionFor({ orgId, branchIds: [branchId] }, async (tx) => {
      const [entries, tips] = await Promise.all([
        tx.timeEntry.findMany({
          where: { branchId, clockIn: { gte: start, lte: end } },
          include: { staff: { select: { id: true, fullName: true } } },
        }),
        tx.tipPoolEntry.findMany({
          where: { shift: { branchId, openedAt: { gte: start, lte: end } } },
          include: { staff: { select: { id: true, fullName: true } } },
        }),
      ]);

      const map = new Map<string, { name: string; hours: number; shifts: number; tips: number }>();
      for (const entry of entries) {
        const row = map.get(entry.staffId) ?? {
          name: entry.staff.fullName,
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
          name: tip.staff.fullName,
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
