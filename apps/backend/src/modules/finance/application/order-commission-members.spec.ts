import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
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
import { CreateOrderDto } from './dto/create-order.dto';

type Member = {
  userId: string;
  role: string;
  percent: Prisma.Decimal;
  createdAt: Date;
};

function row(members: Member[]) {
  const d = (v: string) => new Prisma.Decimal(v);
  return {
    id: 'order-1',
    orderNumber: 'ORD-1',
    contractId: 'contract-1',
    customerId: 'cust-1',
    serviceId: 'svc-1',
    stage: 'new',
    channel: 'direct',
    collaboratorId: null,
    value: d('1000'),
    collaboratorPrice: null,
    commissionPercent: null as Prisma.Decimal | null,
    totalNet: d('1000'),
    vatRate: d('10'),
    totalGross: d('1100'),
    currency: 'VND',
    assignedUserId: 'legal-1',
    submitterUserId: 'legal-1',
    reviewerUserId: null,
    approvalStatus: 'none',
    notes: null,
    createdAt: new Date('2026-12-01T00:00:00.000Z'),
    updatedAt: new Date('2026-12-01T00:00:00.000Z'),
    service: { id: 'svc-1', name: 'Svc' },
    collaborator: null,
    commissionMembers: members,
  };
}

const legalUser: AuthUser = {
  id: 'legal-1',
  email: 'l@dyn.local',
  displayName: 'Legal',
  status: 'ACTIVE',
  permissions: ['order.view', 'order.create', 'order.update'],
  roleCodes: ['USER'],
};

const admin: AuthUser = {
  ...legalUser,
  id: 'admin-1',
  permissions: [
    'order.view',
    'order.create',
    'order.update',
    'order.assign',
    'commission.edit',
  ],
  roleCodes: ['ADMIN'],
};

describe('Order commission members', () => {
  let stored = row([]);
  const repo = {
    findById: jest.fn(async () => stored),
    update: jest.fn(async (_id: string, data: Record<string, unknown>) => {
      if (typeof data.assignedUserId === 'string') {
        stored.assignedUserId = data.assignedUserId;
      }
      return stored;
    }),
    create: jest.fn(async () => stored),
    replaceCommissionMembers: jest.fn(),
    countActiveUsers: jest.fn(async (ids: string[]) => ids.length),
    findContract: jest.fn(async () => ({ id: 'contract-1' })),
    findCustomer: jest.fn(async () => ({ id: 'cust-1', ownerId: 'x' })),
    findService: jest.fn(async () => ({ id: 'svc-1', createdByUserId: 'x' })),
  } as unknown as OrderRepository;
  const names = {
    customersById: jest.fn(async () => new Map()),
    usersById: jest.fn(
      async (ids: Array<string | null>) =>
        new Map(
          ids.filter((id): id is string => !!id).map((id) => [id, `U ${id}`]),
        ),
    ),
  } as unknown as EntityNameLookup;
  const service = new OrderApplicationService(
    repo,
    new OrderPolicy(),
    names,
    {} as PaymentRepository,
    {} as ExpenseRepository,
    {} as PrismaService,
    new CustomerPolicy(),
    new ServicePolicy(),
    { notify: jest.fn() } as unknown as NotificationPublisher,
  );

  const member = (userId: string, role: string, percent = '5'): Member => ({
    userId,
    role,
    percent: new Prisma.Decimal(percent),
    createdAt: new Date('2026-12-01T00:00:00.000Z'),
  });

  const createDto = (extra: Partial<CreateOrderDto> = {}): CreateOrderDto =>
    ({
      orderNumber: 'ORD-1',
      contractId: 'contract-1',
      customerId: 'cust-1',
      serviceId: 'svc-1',
      value: 1000,
      totalNet: 1000,
      totalGross: 1100,
      assignedUserId: 'legal-1',
      ...extra,
    }) as CreateOrderDto;

  beforeEach(() => {
    jest.clearAllMocks();
    stored = row([member('legal-1', 'LEGAL')]);
  });

  it('create without commission.edit: assignee is Manager 10%, creator is Legal 5%', async () => {
    await service.create(legalUser, createDto({ assignedUserId: 'boss-1' }));
    const data = (repo.create as jest.Mock).mock.calls[0][0];
    expect(data.commissionMembers.create).toEqual([
      expect.objectContaining({
        userId: 'boss-1',
        role: 'MANAGER',
        percent: new Prisma.Decimal(10),
      }),
      expect.objectContaining({
        userId: 'legal-1',
        role: 'LEGAL',
        percent: new Prisma.Decimal(5),
      }),
    ]);
  });

  it('create without commission.edit cannot send % or members', async () => {
    await expect(
      service.create(legalUser, createDto({ commissionPercent: 50 })),
    ).rejects.toBeInstanceOf(ForbiddenException);
    await expect(
      service.create(
        legalUser,
        createDto({
          commissionMembers: [
            { userId: 'legal-1', role: 'LEGAL', percent: 50 },
          ],
        }),
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(repo.create).not.toHaveBeenCalled();
  });

  it('update without commission.edit cannot change % or members', async () => {
    await expect(
      service.update(legalUser, 'order-1', { commissionPercent: 90 }),
    ).rejects.toBeInstanceOf(ForbiddenException);
    await expect(
      service.update(legalUser, 'order-1', {
        commissionMembers: [{ userId: 'legal-1', role: 'LEGAL', percent: 90 }],
      }),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(repo.update).not.toHaveBeenCalled();
    // Gửi lại đúng giá trị cũ (form sửa đơn) thì không bị chặn.
    await service.update(legalUser, 'order-1', {
      commissionPercent: null,
      notes: 'x',
    });
    expect(repo.update).toHaveBeenCalled();
  });

  it('commission.edit replaces the member list and validates it', async () => {
    await service.update(admin, 'order-1', {
      commissionMembers: [
        { userId: 'fan-1', role: 'FANPAGE', percent: 5 },
        { userId: 'legal-1', role: 'LEGAL', percent: 10 },
        { userId: 'legal-2', role: 'LEGAL' },
        { userId: 'boss-1', role: 'MANAGER' },
      ],
    });
    const [, members] = (repo.replaceCommissionMembers as jest.Mock).mock
      .calls[0];
    expect(
      members.map((m: Member) => [m.userId, m.role, m.percent.toString()]),
    ).toEqual([
      ['fan-1', 'FANPAGE', '5'],
      ['legal-1', 'LEGAL', '10'],
      ['legal-2', 'LEGAL', '5'],
      ['boss-1', 'MANAGER', '10'],
    ]);

    // Mặc định Fanpage 0%; một người được vừa Phụ trách vừa Pháp lý.
    (repo.replaceCommissionMembers as jest.Mock).mockClear();
    await service.update(admin, 'order-1', {
      commissionMembers: [
        { userId: 'fan-1', role: 'FANPAGE' },
        { userId: 'legal-1', role: 'MANAGER' },
        { userId: 'legal-1', role: 'LEGAL' },
      ],
    });
    const [, both] = (repo.replaceCommissionMembers as jest.Mock).mock
      .calls[0];
    expect(
      both.map((m: Member) => [m.userId, m.role, m.percent.toString()]),
    ).toEqual([
      ['fan-1', 'FANPAGE', '0'],
      ['legal-1', 'MANAGER', '10'],
      ['legal-1', 'LEGAL', '5'],
    ]);
    // Nhiều Phụ trách, mỗi người % riêng.
    (repo.replaceCommissionMembers as jest.Mock).mockClear();
    await service.update(admin, 'order-1', {
      commissionMembers: [
        { userId: 'boss-1', role: 'MANAGER' },
        { userId: 'boss-2', role: 'MANAGER', percent: 7 },
        { userId: 'legal-1', role: 'LEGAL' },
      ],
    });
    const [, many] = (repo.replaceCommissionMembers as jest.Mock).mock
      .calls[0];
    expect(
      many.map((m: Member) => [m.userId, m.role, m.percent.toString()]),
    ).toEqual([
      ['boss-1', 'MANAGER', '10'],
      ['boss-2', 'MANAGER', '7'],
      ['legal-1', 'LEGAL', '5'],
    ]);

    await expect(
      service.update(admin, 'order-1', {
        commissionMembers: [{ userId: 'fan-1', role: 'FANPAGE' }],
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      service.update(admin, 'order-1', {
        commissionMembers: [
          { userId: 'fan-1', role: 'FANPAGE' },
          { userId: 'fan-2', role: 'FANPAGE' },
          { userId: 'legal-1', role: 'LEGAL' },
        ],
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('reassigning moves the default Legal share to the new assignee', async () => {
    stored = row([member('fan-1', 'FANPAGE'), member('legal-1', 'LEGAL', '8')]);
    await service.update(admin, 'order-1', { assignedUserId: 'legal-9' });
    const [, members] = (repo.replaceCommissionMembers as jest.Mock).mock
      .calls[0];
    expect(
      members.map((m: Member) => [m.userId, m.role, m.percent.toString()]),
    ).toEqual([
      ['fan-1', 'FANPAGE', '5'],
      ['legal-9', 'LEGAL', '8'],
    ]);
  });

  it('reassigning moves the Manager share, Legal stays with the creator', async () => {
    stored = row([
      member('legal-1', 'MANAGER', '10'),
      member('legal-1', 'LEGAL', '5'),
    ]);
    await service.update(admin, 'order-1', { assignedUserId: 'boss-1' });
    const [, members] = (repo.replaceCommissionMembers as jest.Mock).mock
      .calls[0];
    expect(
      members.map((m: Member) => [m.userId, m.role, m.percent.toString()]),
    ).toEqual([
      ['boss-1', 'MANAGER', '10'],
      ['legal-1', 'LEGAL', '5'],
    ]);
  });

  it('a Legal member who is not the assignee can view the order', async () => {
    stored = row([member('legal-1', 'LEGAL'), member('legal-2', 'LEGAL')]);
    const dto = await service.getById(
      { ...legalUser, id: 'legal-2' },
      'order-1',
    );
    expect(dto.commissionMembers.map((m) => m.userId)).toEqual([
      'legal-1',
      'legal-2',
    ]);
    expect(dto.commissionMembers[1].userName).toBe('U legal-2');
  });
});
