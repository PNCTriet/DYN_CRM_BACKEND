import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsIn, IsNumber, IsOptional, IsUUID, Max, Min } from 'class-validator';

/** FANPAGE: Chuyên viên Fanpage · MANAGER: Phụ trách · LEGAL: Chuyên viên Pháp lý. */
export const COMMISSION_ROLES = ['FANPAGE', 'MANAGER', 'LEGAL'] as const;
export type CommissionRole = (typeof COMMISSION_ROLES)[number];
/** % mặc định của Chuyên viên Pháp lý (và cột orders.commission_percent cũ). */
export const DEFAULT_COMMISSION_PERCENT = 5;
/** % mặc định theo vai trò khi không gửi percent. */
export const DEFAULT_ROLE_PERCENT: Record<CommissionRole, number> = {
  FANPAGE: 0,
  MANAGER: 10,
  LEGAL: DEFAULT_COMMISSION_PERCENT,
};
export const COMMISSION_EDIT_PERMISSION = 'commission.edit';

export class CommissionMemberInputDto {
  @ApiProperty()
  @IsUUID()
  userId!: string;

  @ApiProperty({ enum: COMMISSION_ROLES })
  @IsIn(COMMISSION_ROLES as unknown as string[])
  role!: CommissionRole;

  @ApiPropertyOptional({
    description: 'Bỏ trống: FANPAGE 0, MANAGER 10, LEGAL 5',
    example: 5,
  })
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
