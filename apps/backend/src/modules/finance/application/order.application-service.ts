import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  ExpenseStatus,
  InvoiceStatus,
  PaymentVerificationStatus,
  Prisma,
} from '@prisma/client';
import { PrismaService } from '../../../prisma/prisma.service';
import { CustomerPolicy } from '../../crm/domain/policies/customer.policy';
import { AuthUser } from '../../identity/domain/auth-user';
import { mapDocument } from '../../legal/infrastructure/prisma/document.repository';
import { ServicePolicy } from '../../service/domain/policies/service.policy';
import { parseDateOnly } from '../domain/date-only';
import { OrderPolicy } from '../domain/policies/order.policy';
import {
  CANCELLED_STAGE,
  EXPENSE_VOID_NOTE,
  isCancelledStage,
} from '../domain/order-cancellation';
import { EntityNameLookup } from '../infrastructure/prisma/entity-name.lookup';
import { ExpenseRepository } from '../infrastructure/prisma/expense.repository';
import {
  ContractCustomerConflictError,
  OrderRepository,
} from '../infrastructure/prisma/order.repository';
import { PaymentRepository } from '../infrastructure/prisma/payment.repository';
import { NotificationPublisher } from '../../communication/application/notification.publisher';
import {
  COMMISSION_EDIT_PERMISSION,
  CommissionMemberInputDto,
  DEFAULT_COMMISSION_PERCENT,
  DEFAULT_ROLE_PERCENT,
} from './dto/commission-member.dto';
import { CreateOrderDto } from './dto/create-order.dto';
import { ExpenseResponseDto } from './dto/expense.dto';
import { ListOrdersQueryDto } from './dto/list-orders-query.dto';
import {
  ApproveOrderDto,
  AssignOrderDto,
  CancelOrderDto,
  ChangeOrderStageDto,
} from './dto/order-commands.dto';
import { OrderResponseDto } from './dto/order-response.dto';
import { PaymentResponseDto } from './dto/payment.dto';
import {
  CreatePaymentScheduleDto,
  PaymentScheduleResponseDto,
} from './dto/payment-schedule.dto';
import { UpdateOrderDto } from './dto/update-order.dto';

type OrderRow = NonNullable<Awaited<ReturnType<OrderRepository['findById']>>>;

@Injectable()
export class OrderApplicationService {
  constructor(
    private readonly repo: OrderRepository,
    private readonly policy: OrderPolicy,
    private readonly names: EntityNameLookup,
    private readonly payments: PaymentRepository,
    private readonly expenses: ExpenseRepository,
    private readonly prisma: PrismaService,
    private readonly customers: CustomerPolicy,
    private readonly services: ServicePolicy,
    private readonly notifications: NotificationPublisher,
  ) {}

  async create(user: AuthUser, dto: CreateOrderDto): Promise<OrderResponseDto> {
    if (dto.commissionPercent != null || dto.commissionMembers !== undefined) {
      this.assertCommissionEdit(user);
    }
    await this.assertRefs(dto.contractId, dto.customerId, dto.serviceId);
    const members =
      dto.commissionMembers !== undefined
        ? await this.normalizeMembers(dto.commissionMembers)
        : [
            {
              userId: dto.assignedUserId,
              role: 'MANAGER',
              percent: new Prisma.Decimal(DEFAULT_ROLE_PERCENT.MANAGER),
            },
            {
              userId: dto.submitterUserId ?? user.id,
              role: 'LEGAL',
              percent: new Prisma.Decimal(
                dto.commissionPercent ?? DEFAULT_COMMISSION_PERCENT,
              ),
            },
          ];
    const created = await this.repo.create({
      orderNumber: dto.orderNumber,
      contract: { connect: { id: dto.contractId } },
      customerId: dto.customerId,
      service: { connect: { id: dto.serviceId } },
      value: new Prisma.Decimal(dto.value),
      totalNet: new Prisma.Decimal(dto.totalNet),
      totalGross: new Prisma.Decimal(dto.totalGross),
      vatRate: new Prisma.Decimal(dto.vatRate ?? 10),
      currency: dto.currency ?? 'VND',
      stage: dto.stage ?? 'new',
      assignedUserId: dto.assignedUserId,
      submitterUserId: dto.submitterUserId ?? user.id,
      notes: dto.notes,
      ...(dto.collaboratorId
        ? { collaborator: { connect: { id: dto.collaboratorId } } }
        : {}),
      ...(dto.commissionPercent != null
        ? { commissionPercent: new Prisma.Decimal(dto.commissionPercent) }
        : {}),
      commissionMembers: {
        create: members.map((m) => ({
          ...m,
          createdByUserId: user.id,
          updatedByUserId: user.id,
        })),
      },
      createdByUserId: user.id,
      updatedByUserId: user.id,
    });
    await this.notifyAssignee({
      actorId: user.id,
      assigneeId: created.assignedUserId,
      orderId: created.id,
      orderNumber: created.orderNumber,
    });
    return this.toDtoById(created.id);
  }

  async list(user: AuthUser, query: ListOrdersQueryDto) {
    const page = query.page ?? 1;
    const pageSize = query.pageSize ?? 20;
    const filter = this.policy.listFilter(user.id, user.permissions);
    const [rows, total] = await this.repo.findMany({
      skip: (page - 1) * pageSize,
      take: pageSize,
      assignedUserId: filter.ownerId,
      search: query.search,
      stage: query.stage,
      customerId: query.customerId,
      contractId: query.contractId,
    });
    return {
      items: await this.toDtos(rows),
      total,
      page,
      pageSize,
    };
  }

  async getById(user: AuthUser, id: string): Promise<OrderResponseDto> {
    const record = await this.requireScoped(user, id, 'view');
    return (await this.toDtos([record]))[0];
  }

  /**
   * Aggregate detail for FE order page — 1 RTT instead of order+payments+expenses+schedule(+docs).
   */
  async getDetail(user: AuthUser, id: string) {
    const order = await this.requireScoped(user, id, 'view');
    const [orderDto, schedule, paymentRows, expenseRows, documentRows] =
      await Promise.all([
        this.toDtos([order]).then((items) => items[0]),
        this.repo.getPaymentSchedule(id),
        this.payments.findMany({ skip: 0, take: 200, orderId: id }),
        this.expenses.findMany({ skip: 0, take: 200, orderId: id }),
        this.prisma.documentMetadata.findMany({
          where: { orderId: id, deletedAt: null },
          orderBy: { createdAt: 'desc' },
          take: 100,
        }),
      ]);

    const paymentsList = paymentRows[0];
    const expensesList = expenseRows[0];

    const userIds = expensesList.flatMap((e) => [
      e.requestedByUserId,
      e.reviewedByUserId,
    ]);
    const users = await this.names.usersById(userIds);

    return {
      order: orderDto,
      paymentSchedule: schedule
        ? PaymentScheduleResponseDto.from(schedule)
        : PaymentScheduleResponseDto.empty(id),
      payments: paymentsList.map((p) =>
        PaymentResponseDto.from(p, {
          orderNumber: order.orderNumber,
          customerId: order.customerId,
          customerName: orderDto.customerName,
        }),
      ),
      expenses: expensesList.map((e) =>
        ExpenseResponseDto.from(e, {
          requestedByName: users.get(e.requestedByUserId) ?? null,
          reviewedByName: e.reviewedByUserId
            ? (users.get(e.reviewedByUserId) ?? null)
            : null,
          orderNumber: order.orderNumber,
        }),
      ),
      documents: documentRows.map((d) => mapDocument(d)),
    };
  }

  async update(
    user: AuthUser,
    id: string,
    dto: UpdateOrderDto,
  ): Promise<OrderResponseDto> {
    const existing = await this.requireScoped(user, id, 'update');
    const before = assigneeSnapshot(existing);
    const customerChanging =
      dto.customerId !== undefined && dto.customerId !== existing.customerId;
    const serviceChanging =
      dto.serviceId !== undefined && dto.serviceId !== existing.serviceId;
    const submitterChanging =
      dto.submitterUserId !== undefined &&
      dto.submitterUserId !== existing.submitterUserId;
    const assigneeChanging =
      dto.assignedUserId !== undefined &&
      dto.assignedUserId !== existing.assignedUserId;

    if (customerChanging && dto.customerId) {
      await this.assertCustomerVisible(user, dto.customerId);
    }
    if (serviceChanging && dto.serviceId) {
      await this.assertServiceVisible(user, dto.serviceId);
    }
    if (submitterChanging && dto.submitterUserId) {
      if (this.policy.resolveScope(user.permissions) !== 'ALL') {
        throw new BadRequestException({
          message:
            'submitterUserId can only be changed by a user with order.update at ALL scope',
          code: 'SUBMITTER_IMMUTABLE',
        });
      }
      const submitter = await this.repo.findActiveUser(dto.submitterUserId);
      if (!submitter) {
        throw new BadRequestException('Submitter must be an ACTIVE user');
      }
    }
    if (assigneeChanging) {
      if (!user.permissions.includes('order.assign')) {
        throw new ForbiddenException('Missing permission: order.assign');
      }
    }
    const percentChanging =
      dto.commissionPercent !== undefined &&
      !sameDecimal(dto.commissionPercent, existing.commissionPercent);
    if (percentChanging || dto.commissionMembers !== undefined) {
      this.assertCommissionEdit(user);
    }
    const members =
      dto.commissionMembers !== undefined
        ? await this.normalizeMembers(dto.commissionMembers)
        : undefined;

    const deadline =
      dto.deadline === undefined
        ? undefined
        : dto.deadline === null
          ? null
          : parseDateOnly(dto.deadline);

    try {
      await this.repo.update(
        id,
        {
          ...(dto.collaboratorId !== undefined
            ? dto.collaboratorId === null
              ? { collaborator: { disconnect: true } }
              : { collaborator: { connect: { id: dto.collaboratorId } } }
            : {}),
          ...(dto.value !== undefined
            ? { value: new Prisma.Decimal(dto.value) }
            : {}),
          ...(dto.totalNet !== undefined
            ? { totalNet: new Prisma.Decimal(dto.totalNet) }
            : {}),
          ...(dto.totalGross !== undefined
            ? { totalGross: new Prisma.Decimal(dto.totalGross) }
            : {}),
          ...(dto.vatRate !== undefined
            ? { vatRate: new Prisma.Decimal(dto.vatRate) }
            : {}),
          ...(dto.currency !== undefined ? { currency: dto.currency } : {}),
          ...(dto.notes !== undefined ? { notes: dto.notes } : {}),
          ...(dto.channel !== undefined ? { channel: dto.channel } : {}),
          ...(dto.reviewerUserId !== undefined
            ? { reviewerUserId: dto.reviewerUserId }
            : {}),
          ...(percentChanging && dto.commissionPercent !== undefined
            ? {
                commissionPercent:
                  dto.commissionPercent === null
                    ? null
                    : new Prisma.Decimal(dto.commissionPercent),
              }
            : {}),
          ...(customerChanging && dto.customerId
            ? { customerId: dto.customerId }
            : {}),
          ...(serviceChanging && dto.serviceId
            ? { service: { connect: { id: dto.serviceId } } }
            : {}),
          ...(submitterChanging && dto.submitterUserId
            ? { submitterUserId: dto.submitterUserId }
            : {}),
          ...(assigneeChanging && dto.assignedUserId
            ? { assignedUserId: dto.assignedUserId }
            : {}),
          ...(deadline !== undefined ? { deadline } : {}),
          ...(dto.zaloGroupUrl !== undefined
            ? { zaloGroupLink: dto.zaloGroupUrl }
            : {}),
          updatedByUserId: user.id,
        },
        customerChanging && dto.customerId
          ? {
              contractId: existing.contractId,
              customerId: dto.customerId,
              updatedByUserId: user.id,
            }
          : undefined,
      );
    } catch (error) {
      if (error instanceof ContractCustomerConflictError) {
        throw new ConflictException({
          message:
            'Cannot change customer because the linked contract has other orders for a different customer',
          code: 'CONTRACT_CUSTOMER_CONFLICT',
        });
      }
      throw error;
    }
    if (members) {
      await this.repo.replaceCommissionMembers(id, members, user.id);
    } else if (assigneeChanging && dto.assignedUserId) {
      await this.followAssignee(before, dto.assignedUserId, user.id);
    }
    return this.toDtoById(id);
  }

  async assign(
    user: AuthUser,
    id: string,
    dto: AssignOrderDto,
  ): Promise<OrderResponseDto> {
    const existing = await this.requireScoped(user, id, 'update');
    const before = assigneeSnapshot(existing);
    await this.repo.update(id, {
      assignedUserId: dto.assignedUserId,
      updatedByUserId: user.id,
    });
    if (existing.assignedUserId !== dto.assignedUserId) {
      await this.followAssignee(before, dto.assignedUserId, user.id);
      await this.notifyAssignee({
        actorId: user.id,
        assigneeId: dto.assignedUserId,
        orderId: id,
        orderNumber: existing.orderNumber,
      });
    }
    return this.toDtoById(id);
  }

  async changeStage(
    user: AuthUser,
    id: string,
    dto: ChangeOrderStageDto,
  ): Promise<OrderResponseDto> {
    const existing = await this.requireScoped(user, id, 'update');
    if (isCancelledStage(existing.stage)) {
      throw new ConflictException({
        message: 'Order is cancelled: stage cannot change',
        code: 'ORDER_CANCELLED',
      });
    }
    if (isCancelledStage(dto.stage)) {
      throw new BadRequestException({
        message: 'Use POST /orders/:id/cancel with a reason to cancel an order',
        code: 'USE_CANCEL_ENDPOINT',
      });
    }
    await this.repo.update(id, {
      stage: dto.stage,
      updatedByUserId: user.id,
    });
    return this.toDtoById(id);
  }

  /**
   * Cancel one service (order) of a contract, in one transaction:
   * - mark the order cancelled with reason / who / when (cannot be undone),
   * - void its PENDING expenses and cancel its DRAFT VAT invoices,
   * - optionally create a PENDING refund expense (payment request) for the customer,
   * - optionally lower unpaid installments of the contract (FE sends the new amounts).
   * ISSUED VAT invoices are left alone and returned so the user can adjust them.
   */
  async cancel(user: AuthUser, id: string, dto: CancelOrderDto) {
    const existing = await this.requireScoped(user, id, 'update');
    if (isCancelledStage(existing.stage)) {
      throw new ConflictException({
        message: 'Order is already cancelled',
        code: 'ORDER_CANCELLED',
      });
    }
    const reason = dto.reason.trim();
    if (reason.length < 3) {
      throw new BadRequestException({
        message: 'A cancel reason is required',
        code: 'CANCEL_REASON_REQUIRED',
      });
    }
    const refundAmount = dto.refundAmount ?? 0;
    const now = new Date();

    const result = await this.prisma.$transaction(async (tx) => {
      const siblings = await tx.order.findMany({
        where: { contractId: existing.contractId },
        select: { id: true },
      });
      const groupIds = siblings.map((o) => o.id);

      const payments = await tx.payment.findMany({
        where: { orderId: { in: groupIds } },
        select: {
          id: true,
          amount: true,
          verificationStatus: true,
          scheduleLineId: true,
        },
      });
      const lines = await tx.paymentScheduleLine.findMany({
        where: { schedule: { orderId: { in: groupIds } } },
        select: { id: true, amount: true },
      });

      if (refundAmount > 0) {
        const verified = payments
          .filter(
            (p) => p.verificationStatus === PaymentVerificationStatus.VERIFIED,
          )
          .reduce((sum, p) => sum.plus(p.amount), new Prisma.Decimal(0));
        if (new Prisma.Decimal(refundAmount).greaterThan(verified)) {
          throw new BadRequestException({
            message:
              'Refund is larger than the money collected on this contract',
            code: 'REFUND_TOO_LARGE',
          });
        }
      }

      const adjusted: {
        paymentId: string | null;
        scheduleLineId: string | null;
        amount: string;
      }[] = [];
      for (const adj of dto.installmentAdjustments ?? []) {
        if (!adj.paymentId && !adj.scheduleLineId) {
          throw new BadRequestException({
            message:
              'Each installment adjustment needs paymentId or scheduleLineId',
            code: 'ADJUSTMENT_TARGET_REQUIRED',
          });
        }
        const amount = new Prisma.Decimal(adj.amount);
        const payment = adj.paymentId
          ? payments.find((p) => p.id === adj.paymentId)
          : undefined;
        if (adj.paymentId) {
          if (!payment) {
            throw new BadRequestException({
              message: 'Installment payment is not on this contract',
              code: 'ADJUSTMENT_NOT_IN_CONTRACT',
            });
          }
          if (
            payment.verificationStatus !== PaymentVerificationStatus.RECORDED
          ) {
            throw new BadRequestException({
              message: 'Only unpaid installments can be adjusted',
              code: 'ADJUSTMENT_ALREADY_PAID',
            });
          }
          if (amount.greaterThan(payment.amount)) {
            throw new BadRequestException({
              message: 'Cancelling a service can only lower an installment',
              code: 'ADJUSTMENT_INCREASES',
            });
          }
        }
        const lineId = adj.scheduleLineId ?? payment?.scheduleLineId ?? null;
        const line = lineId ? lines.find((l) => l.id === lineId) : undefined;
        if (adj.scheduleLineId) {
          if (!line) {
            throw new BadRequestException({
              message: 'Schedule line is not on this contract',
              code: 'ADJUSTMENT_NOT_IN_CONTRACT',
            });
          }
          const paidOnLine = payments.some(
            (p) =>
              p.scheduleLineId === line.id &&
              p.verificationStatus === PaymentVerificationStatus.VERIFIED,
          );
          if (paidOnLine) {
            throw new BadRequestException({
              message: 'Only unpaid installments can be adjusted',
              code: 'ADJUSTMENT_ALREADY_PAID',
            });
          }
          if (!payment && amount.greaterThan(line.amount)) {
            throw new BadRequestException({
              message: 'Cancelling a service can only lower an installment',
              code: 'ADJUSTMENT_INCREASES',
            });
          }
        }

        if (payment) {
          await tx.payment.update({
            where: { id: payment.id },
            data: amount.isZero()
              ? {
                  verificationStatus: PaymentVerificationStatus.VOIDED,
                  updatedByUserId: user.id,
                }
              : { amount, updatedByUserId: user.id },
          });
        }
        if (line && !(payment && amount.isZero())) {
          const referenced = payments.some((p) => p.scheduleLineId === line.id);
          if (amount.isZero() && !referenced) {
            await tx.paymentScheduleLine.delete({ where: { id: line.id } });
          } else {
            await tx.paymentScheduleLine.update({
              where: { id: line.id },
              data: { amount },
            });
          }
        }
        adjusted.push({
          paymentId: payment?.id ?? null,
          scheduleLineId: line?.id ?? null,
          amount: amount.toString(),
        });
      }

      const pendingExpenses = await tx.expense.findMany({
        where: { orderId: id, status: ExpenseStatus.PENDING },
        select: { id: true },
      });
      if (pendingExpenses.length > 0) {
        await tx.expense.updateMany({
          where: { id: { in: pendingExpenses.map((e) => e.id) } },
          data: {
            status: ExpenseStatus.REJECTED,
            reviewNote: EXPENSE_VOID_NOTE,
            reviewedByUserId: user.id,
            reviewedAt: now,
            updatedByUserId: user.id,
          },
        });
      }

      const invoices = await tx.vatInvoice.findMany({
        where: {
          orderId: id,
          status: { in: [InvoiceStatus.DRAFT, InvoiceStatus.ISSUED] },
        },
        select: {
          id: true,
          invoiceNumber: true,
          status: true,
          grossAmount: true,
        },
      });
      const drafts = invoices.filter((v) => v.status === InvoiceStatus.DRAFT);
      if (drafts.length > 0) {
        await tx.vatInvoice.updateMany({
          where: { id: { in: drafts.map((v) => v.id) } },
          data: { status: InvoiceStatus.CANCELLED, updatedByUserId: user.id },
        });
      }

      let refundExpenseId: string | null = null;
      if (refundAmount > 0) {
        const customer = await tx.customer.findFirst({
          where: { id: existing.customerId },
          select: { displayName: true, legalName: true },
        });
        const refund = await tx.expense.create({
          data: {
            order: { connect: { id } },
            title: `Hoàn tiền khách - huỷ dịch vụ ${existing.service?.name ?? existing.orderNumber}`,
            amount: new Prisma.Decimal(refundAmount),
            currency: existing.currency,
            payeeName:
              dto.refundPayeeName?.trim() ||
              customer?.displayName ||
              customer?.legalName ||
              null,
            description: dto.refundNote?.trim() || null,
            note: `Huỷ đơn ${existing.orderNumber}: ${reason}`,
            incurredOn: now,
            status: ExpenseStatus.PENDING,
            requestedByUserId: user.id,
            requestedAt: now,
            createdByUserId: user.id,
            updatedByUserId: user.id,
          },
          select: { id: true },
        });
        refundExpenseId = refund.id;
      }

      const history = Array.isArray(existing.approvalHistory)
        ? [...(existing.approvalHistory as unknown[])]
        : [];
      history.push({
        at: now.toISOString(),
        by: user.id,
        status: 'cancelled',
        fromStage: existing.stage,
        note: reason,
        refundAmount: refundAmount > 0 ? String(refundAmount) : null,
      });
      await tx.order.update({
        where: { id },
        data: {
          stage: CANCELLED_STAGE,
          cancelledAt: now,
          cancelledByUserId: user.id,
          cancelReason: reason,
          approvalStatus: 'none',
          pendingTransition: Prisma.DbNull,
          approvalHistory: history as Prisma.InputJsonValue,
          updatedByUserId: user.id,
        },
      });

      return {
        voidedExpenseIds: pendingExpenses.map((e) => e.id),
        cancelledVatDraftIds: drafts.map((v) => v.id),
        issuedVatInvoices: invoices
          .filter((v) => v.status === InvoiceStatus.ISSUED)
          .map((v) => ({
            id: v.id,
            invoiceNumber: v.invoiceNumber,
            grossAmount: v.grossAmount.toString(),
          })),
        refundExpenseId,
        adjustedInstallments: adjusted,
      };
    });

    if (result.refundExpenseId) {
      await this.notifyRefundApprovers(
        user.id,
        result.refundExpenseId,
        existing.orderNumber,
      );
    }
    return { order: await this.toDtoById(id), ...result };
  }

  async approve(
    user: AuthUser,
    id: string,
    dto: ApproveOrderDto,
  ): Promise<OrderResponseDto> {
    await this.requireScoped(user, id, 'update');
    const existing = await this.repo.findById(id);
    const history = Array.isArray(existing?.approvalHistory)
      ? [...(existing!.approvalHistory as unknown[])]
      : [];
    history.push({
      at: new Date().toISOString(),
      by: user.id,
      note: dto.note ?? null,
      status: 'approved',
    });
    await this.repo.update(id, {
      approvalStatus: 'approved',
      reviewerUserId: user.id,
      approvalHistory: history as Prisma.InputJsonValue,
      updatedByUserId: user.id,
    });
    return this.toDtoById(id);
  }

  async getPaymentSchedule(
    user: AuthUser,
    orderId: string,
  ): Promise<PaymentScheduleResponseDto> {
    await this.requireScoped(user, orderId, 'view');
    const schedule = await this.repo.getPaymentSchedule(orderId);
    if (!schedule) return PaymentScheduleResponseDto.empty(orderId);
    return PaymentScheduleResponseDto.from(schedule);
  }

  async createPaymentSchedule(
    user: AuthUser,
    orderId: string,
    dto: CreatePaymentScheduleDto,
  ): Promise<PaymentScheduleResponseDto> {
    await this.requireScoped(user, orderId, 'update');
    const schedule = await this.repo.upsertPaymentSchedule(
      orderId,
      user.id,
      dto.lines.map((l) => ({
        dueDate: l.dueDate ? new Date(l.dueDate) : undefined,
        amount: new Prisma.Decimal(l.amount),
        sortOrder: l.sortOrder,
      })),
    );
    return PaymentScheduleResponseDto.from(schedule);
  }

  private async toDtoById(id: string): Promise<OrderResponseDto> {
    const record = await this.repo.findById(id);
    if (!record) throw new NotFoundException('Order not found');
    return (await this.toDtos([record]))[0];
  }

  private assertCommissionEdit(user: AuthUser) {
    if (!user.permissions.includes(COMMISSION_EDIT_PERMISSION)) {
      throw new ForbiddenException({
        message: `Missing permission: ${COMMISSION_EDIT_PERMISSION}`,
        code: 'COMMISSION_EDIT_FORBIDDEN',
      });
    }
  }

  /**
   * FANPAGE tối đa 1, MANAGER tối đa 1, LEGAL ít nhất 1, không trùng vai trò,
   * người dùng đang hoạt động. Một người được giữ nhiều vai trò khác nhau.
   */
  private async normalizeMembers(input: CommissionMemberInputDto[]) {
    const fanpage = input.filter((m) => m.role === 'FANPAGE');
    const manager = input.filter((m) => m.role === 'MANAGER');
    const legal = input.filter((m) => m.role === 'LEGAL');
    if (fanpage.length > 1) {
      throw new BadRequestException({
        message: 'Only one Fanpage specialist per order',
        code: 'COMMISSION_FANPAGE_MAX_ONE',
      });
    }
    if (manager.length > 1) {
      throw new BadRequestException({
        message: 'Only one manager per order',
        code: 'COMMISSION_MANAGER_MAX_ONE',
      });
    }
    if (legal.length === 0) {
      throw new BadRequestException({
        message: 'At least one Legal specialist is required',
        code: 'COMMISSION_LEGAL_REQUIRED',
      });
    }
    const keys = new Set(input.map((m) => `${m.role}:${m.userId}`));
    if (keys.size !== input.length) {
      throw new BadRequestException({
        message: 'Duplicate commission member',
        code: 'COMMISSION_MEMBER_DUPLICATE',
      });
    }
    const ids = [...new Set(input.map((m) => m.userId))];
    if ((await this.repo.countActiveUsers(ids)) !== ids.length) {
      throw new BadRequestException({
        message: 'Commission members must be ACTIVE users',
        code: 'COMMISSION_MEMBER_INACTIVE',
      });
    }
    return input.map((m) => ({
      userId: m.userId,
      role: m.role,
      percent: new Prisma.Decimal(
        m.percent ?? DEFAULT_ROLE_PERCENT[m.role] ?? DEFAULT_COMMISSION_PERCENT,
      ),
    }));
  }

  /**
   * Đổi người phụ trách: phần Phụ trách (MANAGER) đang thuộc người phụ trách cũ
   * thì chuyển sang người mới, giữ %. Đơn cũ chưa có Phụ trách: nếu chỉ có đúng
   * một Chuyên viên Pháp lý và đó là người phụ trách cũ, chuyển phần đó.
   * Các phần khác giữ nguyên.
   */
  private async followAssignee(
    snapshot: {
      id: string;
      assignedUserId: string;
      members: OrderRow['commissionMembers'];
    },
    newAssigneeId: string,
    actorId: string,
  ) {
    const members = snapshot.members ?? [];
    const managers = members.filter((m) => m.role === 'MANAGER');
    let role: string;
    if (managers.length > 0) {
      if (managers[0].userId !== snapshot.assignedUserId) return;
      role = 'MANAGER';
    } else {
      const legal = members.filter((m) => m.role === 'LEGAL');
      if (legal.length !== 1 || legal[0].userId !== snapshot.assignedUserId)
        return;
      role = 'LEGAL';
    }
    const moving = members.find(
      (m) => m.role === role && m.userId === snapshot.assignedUserId,
    );
    await this.repo.replaceCommissionMembers(
      snapshot.id,
      members
        .filter((m) => !(m.role === role && m.userId === newAssigneeId))
        .map((m) =>
          m === moving
            ? { userId: newAssigneeId, role, percent: m.percent }
            : { userId: m.userId, role: m.role, percent: m.percent },
        ),
      actorId,
    );
  }

  private async toDtos(rows: OrderRow[]): Promise<OrderResponseDto[]> {
    if (rows.length === 0) return [];
    const [customers, users] = await Promise.all([
      this.names.customersById(rows.map((r) => r.customerId)),
      this.names.usersById(
        rows.flatMap((r) => [
          r.assignedUserId,
          r.submitterUserId,
          r.reviewerUserId,
          ...(r.commissionMembers ?? []).map((m) => m.userId),
        ]),
      ),
    ]);
    return rows.map((r) =>
      OrderResponseDto.from(r, {
        customerName: customers.get(r.customerId) ?? null,
        serviceName: r.service?.name ?? null,
        assignedUserName: users.get(r.assignedUserId) ?? null,
        submitterName: users.get(r.submitterUserId) ?? null,
        reviewerName: r.reviewerUserId
          ? (users.get(r.reviewerUserId) ?? null)
          : null,
        collaboratorName: r.collaborator?.displayName ?? null,
        userNames: users,
      }),
    );
  }

  private async assertCustomerVisible(user: AuthUser, customerId: string) {
    const customer = await this.repo.findCustomer(customerId);
    if (!customer) throw new BadRequestException('Customer not found');
    const visible =
      user.permissions.includes('customer.view') &&
      this.customers.canView(user.id, user.permissions, customer);
    if (!visible) throw new NotFoundException('Customer is not visible');
  }

  private async assertServiceVisible(user: AuthUser, serviceId: string) {
    const service = await this.repo.findService(serviceId);
    if (!service) throw new BadRequestException('Service not found');
    const visible =
      user.permissions.includes('service.view') &&
      this.services.canView(user.id, user.permissions, service);
    if (!visible) throw new NotFoundException('Service is not visible');
  }

  private async notifyRefundApprovers(
    actorId: string,
    expenseId: string,
    orderNumber: string,
  ) {
    try {
      const approvers = await this.notifications.expenseApproverIds(actorId);
      await this.notifications.notify({
        recipientUserIds: approvers,
        type: 'expense_pending',
        title: `Yêu cầu duyệt chi: hoàn tiền khách đơn ${orderNumber}`,
        body: orderNumber,
        sourceType: 'expense',
        sourceId: expenseId,
        href: '/expense-approvals',
        dedupeKey: `expense_pending:${expenseId}`,
      });
    } catch {
      // Notification failure must not undo a cancel that already committed.
    }
  }

  private async notifyAssignee(input: {
    actorId: string;
    assigneeId: string;
    orderId: string;
    orderNumber: string;
  }) {
    if (!input.assigneeId || input.assigneeId === input.actorId) return;
    await this.notifications.notify({
      recipientUserIds: [input.assigneeId],
      type: 'task_assigned',
      title: `Đơn ${input.orderNumber} được giao cho bạn`,
      body: input.orderNumber,
      sourceType: 'order',
      sourceId: input.orderId,
      href: `/orders/${input.orderId}`,
      dedupeKey: `task_assigned:${input.orderId}`,
    });
  }

  private async assertRefs(
    contractId: string,
    customerId: string,
    serviceId: string,
  ) {
    const [contract, customer, service] = await Promise.all([
      this.repo.findContract(contractId),
      this.repo.findCustomer(customerId),
      this.repo.findService(serviceId),
    ]);
    if (!contract) throw new BadRequestException('Contract not found');
    if (!customer) throw new BadRequestException('Customer not found');
    if (!service) throw new BadRequestException('Service not found');
  }

  private async requireScoped(
    user: AuthUser,
    id: string,
    mode: 'view' | 'update',
  ) {
    const record = await this.repo.findById(id);
    if (!record) throw new NotFoundException('Order not found');
    const ok =
      mode === 'view'
        ? this.policy.canView(user.id, user.permissions, record)
        : this.policy.canUpdate(user.id, user.permissions, record);
    if (!ok) throw new ForbiddenException('Outside data scope');
    return record;
  }
}

function sameDecimal(
  next: number | null,
  current: Prisma.Decimal | null | undefined,
): boolean {
  if (next === null) return current == null;
  return current != null && current.equals(new Prisma.Decimal(next));
}

function assigneeSnapshot(row: OrderRow) {
  return {
    id: row.id,
    assignedUserId: row.assignedUserId,
    members: [...(row.commissionMembers ?? [])],
  };
}
