import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  Min,
  MinLength,
  ValidateNested,
} from 'class-validator';

export class AssignOrderDto {
  @ApiProperty()
  @IsUUID()
  assignedUserId!: string;
}

export class ChangeOrderStageDto {
  @ApiProperty({ example: 'in_progress' })
  @IsString()
  @MaxLength(50)
  stage!: string;
}

export class ApproveOrderDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  note?: string;
}

/**
 * Lower one unpaid installment of the contract so the plan matches the services left.
 * Give paymentId for a RECORDED payment, scheduleLineId for a schedule line, or both when linked.
 */
export class CancelInstallmentAdjustmentDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID()
  paymentId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsUUID()
  scheduleLineId?: string;

  @ApiProperty({ example: 2000000, description: 'New amount. 0 voids the installment.' })
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  amount!: number;
}

export class CancelOrderDto {
  @ApiProperty({ example: 'Khách không làm hồ sơ GDP nữa' })
  @IsString()
  @MinLength(3)
  @MaxLength(2000)
  reason!: string;

  @ApiPropertyOptional({
    example: 3000000,
    description:
      'Money to give back to the customer. Creates a PENDING expense (payment request) on this order.',
  })
  @IsOptional()
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  refundAmount?: number;

  @ApiPropertyOptional({ description: 'Refund payee. Defaults to the customer name.' })
  @IsOptional()
  @IsString()
  @MaxLength(255)
  refundPayeeName?: string;

  @ApiPropertyOptional({
    description: 'Bank account etc. for the refund, stored as the expense description.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  refundNote?: string;

  @ApiPropertyOptional({ type: [CancelInstallmentAdjustmentDto] })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(100)
  @ValidateNested({ each: true })
  @Type(() => CancelInstallmentAdjustmentDto)
  installmentAdjustments?: CancelInstallmentAdjustmentDto[];
}
