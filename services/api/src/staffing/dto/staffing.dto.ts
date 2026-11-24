import { Type } from 'class-transformer';
import {
  IsArray,
  IsIn,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  ValidateNested,
} from 'class-validator';

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const TIME = /^\d{2}:\d{2}$/;

export class ScheduleEntryDto {
  @IsUUID()
  staff_id!: string;

  @Matches(DATE)
  work_date!: string;

  @Matches(TIME)
  start_at!: string;

  @Matches(TIME)
  end_at!: string;

  @IsOptional()
  @IsUUID()
  role_id?: string;
}

export class PutScheduleDto {
  @Matches(DATE)
  from!: string;

  @Matches(DATE)
  to!: string;

  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => ScheduleEntryDto)
  entries!: ScheduleEntryDto[];
}

export class ClockDto {
  @IsIn(['in', 'out'])
  action!: 'in' | 'out';
}

export class PayrollQueryDto {
  @IsString()
  @Matches(DATE)
  from!: string;

  @IsString()
  @Matches(DATE)
  to!: string;
}
