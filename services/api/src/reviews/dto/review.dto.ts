import { IsIn, IsInt, IsOptional, IsString, Max, MaxLength, Min } from 'class-validator';

export class CreateReviewDto {
  @IsInt()
  @Min(1)
  @Max(5)
  rating!: number;

  @IsOptional()
  @IsString()
  @MaxLength(2_000)
  comment?: string;
}

export class UpdateReviewDto {
  @IsOptional()
  @IsIn(['new', 'replied', 'recovered', 'closed'])
  status?: 'new' | 'replied' | 'recovered' | 'closed';

  @IsOptional()
  @IsString()
  @MaxLength(2_000)
  recovery_note?: string | null;
}
