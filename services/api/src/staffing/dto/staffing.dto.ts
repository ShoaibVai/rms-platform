export interface ScheduleEntryDto {
  staff_id: string;
  /** `YYYY-MM-DD`. */
  work_date: string;
  /** `HH:MM`. */
  start_at: string;
  /** `HH:MM`. */
  end_at: string;
  role_id?: string;
}

export interface PutScheduleDto {
  /** `YYYY-MM-DD`. */
  from: string;
  /** `YYYY-MM-DD`. */
  to: string;
  entries: ScheduleEntryDto[];
}

export interface ClockDto {
  action: 'in' | 'out';
}

export interface PayrollQueryDto {
  /** `YYYY-MM-DD`. */
  from: string;
  /** `YYYY-MM-DD`. */
  to: string;
}
