import { Allow } from 'class-validator';
import { ArrayUnique, IsArray, IsIn } from 'class-validator';
import { PERMISSION_KEYS } from '@rms/shared-types';

export class PutSettingDto {
  @Allow()
  value!: unknown;
}

export class PutRolePermissionsDto {
  @IsArray()
  @ArrayUnique()
  @IsIn(PERMISSION_KEYS as unknown as string[], { each: true })
  permissions!: string[];
}
