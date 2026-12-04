import { BadRequestException, ConflictException } from '@nestjs/common';
import {
  ExpenseStatus,
  InvoiceStatus,
  PaymentVerificationStatus,
  Prisma,
} from '@prisma/client';
import { CustomerPolicy } from '../../crm/domain/policies/customer.policy';
import { AuthUser } from '../../identity/domain/auth-user';
import { NotificationPublisher } from '../../communication/application/notification.publisher';
import { ServicePolicy } from '../../service/domain/policies/service.policy';
import { OrderPolicy } from '../domain/policies/order.policy';
import { EntityNameLookup } from '../infrastructure/prisma/entity-name.lookup';
import { ExpenseRepository } from '../infrastructure/prisma/expense.repository';
import { OrderRepository } from '../infrastructure/prisma/order.repository';
import { PaymentRepository } from '../infrastructure/prisma/payment.repository';
import { PrismaService } from '../../../prisma/prisma.service';
import { OrderApplicationService } from './order.application-service';
import { CancelOrderDto } from './dto/order-commands.dto';

const d = (v: string | number) => new Prisma.Decimal(v);

const admin: AuthUser = {
  id: 'admin',
  email: 'a@dyn.local',
  displayName: 'Admin',
  status: 'ACTIVE',
  permissions: ['order.view', 'order.update', 'order.assign', 'order.approve'],
  roleCodes: ['ADMIN'],
};

function orderRow(stage = 'in_progress') {
  return {
    id: 'o2',
    orderNumber: 'DNY1-1',
    contractId: 'c1',
    customerId: 'cust',
    serviceId: 's2',
    stage,
    channel: 'direct',
    collaboratorId: null,
    value: d(3000),
    collaboratorPrice: null,
    commissionPercent: null,
    totalNet: d(3000),
    vatRate: d(10),
    totalGross: d(3300),
    currency: 'VND',
    assignedUserId: 'admin',
    submitterUserId: 'admin',
    reviewerUserId: null,
    approvalStatus: 'none',
    approvalHistory: null,
    notes: null,
    deadline: null,
    zaloGroupLink: null,
    createdAt: new Date('2026-11-01T00:00:00Z'),
    updatedAt: new Date('2026-11-01T00:00:00Z'),
    service: { id: 's2', name: 'GDP' },
    collaborator: null,
  };
}

function setup(opts: { stage?: string } = {}) {
  const stored = orderRow(opts.stage);
  const tx = {
    order: {
      findMany: jest.fn().mockResolvedValue([{ id: 'o1' }, { id: 'o2' }, { id: 'o3' }]),
      update: jest.fn().mockImplementation(async ({ data }) => Object.assign(stored, data)),
    },
    payment: {
      findMany: jest.fn().mockResolvedValue([
        { id: 'p-paid', amount: d(5000), verificationStatus: PaymentVerificationStatus.VERIFIED, scheduleLineId: null },
        { id: 'p-open', amount: d(4000), verificationStatus: PaymentVerificationStatus.RECORDED, scheduleLineId: 'l1' },
      ]),
      update: jest.fn().mockResolvedValue({}),
    },
    paymentScheduleLine: {
      findMany: jest.fn().mockResolvedValue([
        { id: 'l1', amount: d(4000) },
        { id: 'l2', amount: d(1000) },
      ]),
      update: jest.fn().mockResolvedValue({}),
      delete: jest.fn().mockResolvedValue({}),
    },
    expense: {
      findMany: jest.fn().mockResolvedValue([{ id: 'e-pending' }]),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      create: jest.fn().mockResolvedValue({ id: 'e-refund' }),
    },
    vatInvoice: {
      findMany: jest.fn().mockResolvedValue([
        { id: 'v-draft', invoiceNumber: 'D1', status: InvoiceStatus.DRAFT, grossAmount: d(100) },
        { id: 'v-issued', invoiceNumber: 'HD9', status: InvoiceStatus.ISSUED, grossAmount: d(3300) },
      ]),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    customer: {
      findFirst: jest.fn().mockResolvedValue({ displayName: 'Nhà thuốc A', legalName: null }),
    },
  };
  const prisma = {
    $transaction: jest.fn(async (fn: (t: typeof tx) => unknown) => fn(tx)),
  } as unknown as PrismaService;
  const repo = {
    findById: jest.fn(async () => stored),
  } as unknown as OrderRepository;
  const names = {
    customersById: jest.fn(async () => new Map()),
    usersById: jest.fn(async () => new Map()),
  } as unknown as EntityNameLookup;
  const notifications = {
    notify: jest.fn(),
    expenseApproverIds: jest.fn(async () => ['acct']),
  } as unknown as NotificationPublisher;
  const service = new OrderApplicationService(
    repo,
    new OrderPolicy(),
    names,
    {} as PaymentRepository,
    {} as ExpenseRepository,
    prisma,
    new CustomerPolicy(),
    new ServicePolicy(),
    notifications,
  );
  return { service, tx, stored, notifications };
}

describe('OrderApplicationService.cancel', () => {
  it('cancels the order with reason, voids pending expenses and draft VAT, reports issued VAT', async () => {
    const { service, tx, stored } = setup();
    const res = await service.cancel(admin, 'o2', { reason: 'Khách huỷ GDP' });

    expect(stored.stage).toBe('cancelled');
    const data = tx.order.update.mock.calls[0][0].data;
    expect(data.cancelReason).toBe('Khách huỷ GDP');
    expect(data.cancelledByUserId).toBe('admin');
    expect(data.cancelledAt).toBeInstanceOf(Date);
    expect(tx.expense.updateMany.mock.calls[0][0].data).toMatchObject({
      status: ExpenseStatus.REJECTED,
      reviewNote: 'VOIDED',
    });
    expect(tx.vatInvoice.updateMany.mock.calls[0][0]).toMatchObject({
      where: { id: { in: ['v-draft'] } },
      data: { status: InvoiceStatus.CANCELLED },
    });
    expect(res.issuedVatInvoices).toEqual([
      { id: 'v-issued', invoiceNumber: 'HD9', grossAmount: '3300' },
    ]);
    expect(res.refundExpenseId).toBeNull();
    expect(tx.expense.create).not.toHaveBeenCalled();
  });

  it('creates a pending refund request and notifies approvers', async () => {
    const { service, tx, notifications } = setup();
    const res = await service.cancel(admin, 'o2', {
      reason: 'Khách huỷ',
      refundAmount: 2000,
      refundNote: 'VCB 0123',
    });
    const data = tx.expense.create.mock.calls[0][0].data;
    expect(data.status).toBe(ExpenseStatus.PENDING);
    expect(data.amount.toString()).toBe('2000');
    expect(data.payeeName).toBe('Nhà thuốc A');
    expect(data.description).toBe('VCB 0123');
    expect(data.title).toContain('GDP');
    expect(res.refundExpenseId).toBe('e-refund');
    expect(notifications.notify).toHaveBeenCalled();
  });

  it('rejects a refund larger than verified money on the contract', async () => {
    const { service, tx } = setup();
    await expect(
      service.cancel(admin, 'o2', { reason: 'Khách huỷ', refundAmount: 6000 }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(tx.order.update).not.toHaveBeenCalled();
  });

  it('lowers an unpaid installment and its schedule line, voids at zero', async () => {
    const { service, tx } = setup();
    const dto: CancelOrderDto = {
      reason: 'Khách huỷ',
      installmentAdjustments: [
        { paymentId: 'p-open', amount: 2500 },
        { scheduleLineId: 'l2', amount: 0 },
      ],
    };
    await service.cancel(admin, 'o2', dto);
    expect(tx.payment.update).toHaveBeenCalledWith({
      where: { id: 'p-open' },
      data: { amount: d(2500), updatedByUserId: 'admin' },
    });
    expect(tx.paymentScheduleLine.update).toHaveBeenCalledWith({
      where: { id: 'l1' },
      data: { amount: d(2500) },
    });
    expect(tx.paymentScheduleLine.delete).toHaveBeenCalledWith({ where: { id: 'l2' } });
  });

  it('voids a recorded installment set to zero', async () => {
    const { service, tx } = setup();
    await service.cancel(admin, 'o2', {
      reason: 'Khách huỷ',
      installmentAdjustments: [{ paymentId: 'p-open', amount: 0 }],
    });
    expect(tx.payment.update.mock.calls[0][0].data.verificationStatus).toBe(
      PaymentVerificationStatus.VOIDED,
    );
    expect(tx.paymentScheduleLine.update).not.toHaveBeenCalled();
  });

  it('refuses to touch paid installments or raise amounts', async () => {
    const { service } = setup();
    await expect(
      service.cancel(admin, 'o2', {
        reason: 'Khách huỷ',
        installmentAdjustments: [{ paymentId: 'p-paid', amount: 0 }],
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      service.cancel(admin, 'o2', {
        reason: 'Khách huỷ',
        installmentAdjustments: [{ paymentId: 'p-open', amount: 9000 }],
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('cannot cancel twice', async () => {
    const { service } = setup({ stage: 'cancelled' });
    await expect(service.cancel(admin, 'o2', { reason: 'Khách huỷ' })).rejects.toBeInstanceOf(
      ConflictException,
    );
  });
});

describe('OrderApplicationService.changeStage on cancel', () => {
  it('locks a cancelled order and routes cancel through the cancel endpoint', async () => {
    const { service } = setup({ stage: 'cancelled' });
    await expect(service.changeStage(admin, 'o2', { stage: 'done' })).rejects.toBeInstanceOf(
      ConflictException,
    );
    const open = setup();
    await expect(
      open.service.changeStage(admin, 'o2', { stage: 'cancelled' }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });
});
