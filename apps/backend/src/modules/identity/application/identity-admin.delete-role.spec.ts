import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { NotificationPublisher } from '../../communication/application/notification.publisher';
import { PrismaService } from '../../../prisma/prisma.service';
import { IdentityAccessService } from './identity-access.service';
import { IdentityAdminService } from './identity-admin.service';

describe('IdentityAdminService.deleteRole', () => {
  function setup(role: { id: string; code: string } | null, holders: unknown[] = []) {
    const prisma = {
      role: {
        findUnique: jest.fn().mockResolvedValue(role),
        delete: jest.fn().mockReturnValue('role.delete'),
      },
      userRole: {
        findMany: jest.fn().mockResolvedValue(holders),
        count: jest.fn().mockResolvedValue(holders.length),
        deleteMany: jest.fn().mockReturnValue('userRole.deleteMany'),
      },
      rolePermissionGroup: {
        deleteMany: jest.fn().mockReturnValue('rpg.deleteMany'),
      },
      $transaction: jest.fn().mockResolvedValue([]),
    };
    const identityAccess = { invalidateAll: jest.fn() };
    const service = new IdentityAdminService(
      prisma as unknown as PrismaService,
      identityAccess as unknown as IdentityAccessService,
      {} as NotificationPublisher,
    );
    return { service, prisma, identityAccess };
  }

  it('deletes a custom role with no active holders', async () => {
    const { service, prisma, identityAccess } = setup({ id: 'r1', code: 'TELESALE' });
    await service.deleteRole('r1');
    expect(prisma.userRole.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { roleId: 'r1', user: { deletedAt: null } } }),
    );
    expect(prisma.$transaction).toHaveBeenCalledWith([
      'userRole.deleteMany',
      'rpg.deleteMany',
      'role.delete',
    ]);
    expect(prisma.role.delete).toHaveBeenCalledWith({ where: { id: 'r1' } });
    expect(identityAccess.invalidateAll).toHaveBeenCalled();
  });

  it.each(['SUPER_ADMIN', 'ADMIN', 'USER', 'user'])('refuses built-in role %s', async (code) => {
    const { service, prisma } = setup({ id: 'r1', code });
    await expect(service.deleteRole('r1')).rejects.toBeInstanceOf(BadRequestException);
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('refuses a role still held by users and lists them', async () => {
    const { service, prisma } = setup({ id: 'r1', code: 'TELESALE' }, [
      { user: { id: 'u1', displayName: 'An', email: 'an@x.vn' } },
    ]);
    const err = await service.deleteRole('r1').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ConflictException);
    expect((err as ConflictException).getResponse()).toMatchObject({
      code: 'ROLE_IN_USE',
      userCount: 1,
      users: [{ id: 'u1', displayName: 'An', email: 'an@x.vn' }],
    });
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('404s for an unknown role', async () => {
    const { service } = setup(null);
    await expect(service.deleteRole('nope')).rejects.toBeInstanceOf(NotFoundException);
  });
});
