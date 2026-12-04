import { ConflictException } from '@nestjs/common';

/** Stage value the FE and BE use for a cancelled service (order). */
export const CANCELLED_STAGE = 'cancelled';

/** Marker FE reads as "voided" (not a business rejection) on REJECTED expenses. */
export const EXPENSE_VOID_NOTE = 'VOIDED';

export function isCancelledStage(stage: string | null | undefined): boolean {
  const s = (stage ?? '').trim().toLowerCase();
  return s === 'cancelled' || s === 'canceled';
}

/** Throw 409 ORDER_CANCELLED when money or VAT would be added to a cancelled order. */
export function assertOrderNotCancelled(
  order: { stage: string; orderNumber?: string | null },
  action: string,
): void {
  if (!isCancelledStage(order.stage)) return;
  throw new ConflictException({
    message: `Order ${order.orderNumber ?? ''} is cancelled: cannot ${action}`.replace(
      /\s+/g,
      ' ',
    ),
    code: 'ORDER_CANCELLED',
  });
}

/**
 * Payments are recorded on one order of the contract, but belong to the whole contract.
 * Only block when every order of that contract is cancelled.
 */
export function assertContractStillActive(
  siblings: { stage: string }[],
  action: string,
): void {
  if (siblings.length === 0) return;
  if (siblings.some((o) => !isCancelledStage(o.stage))) return;
  throw new ConflictException({
    message: `Every service of this contract is cancelled: cannot ${action}`,
    code: 'CONTRACT_CANCELLED',
  });
}
