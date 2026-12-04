import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsIn, IsNumber, IsOptional, IsUUID, Max, Min } from 'class-validator';

export const COMMISSION_ROLES = ['FANPAGE', 'LEGAL'] as const;
export type CommissionRole = (typeof COMMISSION_ROLES)[number];
/** % mặc định khi gán người vào đơn. */
export const DEFAULT_COMMISSION_PERCENT = 5;
export const COMMISSION_EDIT_PERMISSION = 'commission.edit';

export class CommissionMemberInputDto {
  @ApiProperty()
  @IsUUID()
  userId!: string;

  @ApiProperty({ enum: COMMISSION_ROLES })
  @IsIn(COMMISSION_ROLES as unknown as string[])
  role!: CommissionRole;

  @ApiPropertyOptional({ default: DEFAULT_COMMISSION_PERCENT, example: 5 })
  @IsOptional()
  @Transform(({ value }) =>
    value === null || value === undefined || value === ''
      ? undefined
      : Number(value),
  )
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(100)
  percent?: number;
}

export class CommissionMemberResponseDto {
  @ApiProperty()
  userId!: string;

  @ApiProperty({ nullable: true })
  userName!: string | null;

  @ApiProperty({ enum: COMMISSION_ROLES })
  role!: string;

  @ApiProperty({ description: 'Decimal string' })
  percent!: string;
}
