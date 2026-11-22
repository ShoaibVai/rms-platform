import { IsIn, Matches } from 'class-validator';
import { MONEY_PATTERN, TABLE_STATUSES } from '@rms/shared-types';

export class TablePatchDto {
  @IsIn([...TABLE_STATUSES])
  status!: string;
}

export class CloseShiftDto {
  @Matches(MONEY_PATTERN)
  counted_cash!: string;
}
