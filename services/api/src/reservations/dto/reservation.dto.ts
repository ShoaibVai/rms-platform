import { Type } from 'class-transformer';
import { IsIn, IsInt, IsOptional, IsString, IsUUID, Min } from 'class-validator';

export class CreateReservationDto {
  @IsOptional()
  @IsUUID()
  guest_id?: string;

  @IsOptional()
  @IsUUID()
  table_id?: string;

  @IsInt()
  @Min(1)
  party_size!: number;

  @IsString()
  slot!: string;

  @IsOptional()
  @IsIn(['qr', 'phone', 'whatsapp', 'walk_in'])
  source?: 'qr' | 'phone' | 'whatsapp' | 'walk_in';
}

export class UpdateReservationDto {
  @IsOptional()
  @IsUUID()
  table_id?: string;

  @IsOptional()
  @IsInt()
  @Min(1)
  party_size?: number;

  @IsOptional()
  @IsString()
  slot?: string;

  @IsOptional()
  @IsIn(['pending', 'confirmed', 'seated', 'no_show', 'cancelled'])
  status?: 'pending' | 'confirmed' | 'seated' | 'no_show' | 'cancelled';
}

export class ReservationListQueryDto {
  @IsOptional()
  @IsString()
  @Type(() => String)
  date?: string;
}
