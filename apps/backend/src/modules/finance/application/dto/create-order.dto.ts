import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { CommissionMemberInputDto } from './commission-member.dto';
import {
  IsArray,
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  ValidateIf,
  ValidateNested,
} from 'class-validator';
import { Transform, Type } from 'class-transformer';

export class CreateOrderDto {
  @ApiProperty({ example: 'ORD-2026-001' })
  @IsString()
  @MaxLength(100)
  orderNumber!: string;

  @ApiProperty()
  @IsUUID()
  contractId!: string;

  @ApiProperty()
  @IsUUID()
  customerId!: string;

  @ApiProperty()
  @IsUUID()
  serviceId!: string;

  @ApiProperty({ example: 10000000 })
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  value!: number;

  @ApiProperty({ example: 10000000 })
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  totalNet!: number;

  @ApiProperty({ example: 11000000 })
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  totalGross!: number;

  @ApiProperty()
  @IsUUID()
  assignedUserId!: string;

  @ApiPropertyOptional({
    description: 'Defaults to current user',
  })
  @IsOptional()
  @IsUUID()
  submitterUserId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID()
  collaboratorId?: string;

  @ApiPropertyOptional({
    description:
      'Staff commission percent for assignedUserId (0–100). Null or omitted on create stores null. Not CTV rate.',
    example: 12.5,
    nullable: true,
  })
  @IsOptional()
  @ValidateIf((_, value) => value !== null)
  @Transform(({ value }) =>
    value === null || value === undefined || value === ''
      ? value
      : Number(value),
  )
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(100)
  commissionPercent?: number | null;

  @ApiPropertyOptional({
    type: [CommissionMemberInputDto],
    description:
      'Người hưởng hoa hồng. Bỏ trống: người phụ trách là Phụ trách (MANAGER) 10%, người tạo là Chuyên viên Pháp lý 5%. Cần quyền commission.edit. FANPAGE tối đa 1 người, MANAGER không giới hạn, LEGAL ít nhất 1 người. % mặc định: FANPAGE 0, MANAGER 10, LEGAL 5.',
  })
  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => CommissionMemberInputDto)
  commissionMembers?: CommissionMemberInputDto[];

  @ApiPropertyOptional({ example: 10, default: 10 })
  @IsOptional()
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  vatRate?: number;

  @ApiPropertyOptional({ example: 'VND', default: 'VND' })
  @IsOptional()
  @IsString()
  @MaxLength(10)
  currency?: string;

  @ApiPropertyOptional({ example: 'new', default: 'new' })
  @IsOptional()
  @IsString()
  @MaxLength(50)
  stage?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(5000)
  notes?: string;
}
