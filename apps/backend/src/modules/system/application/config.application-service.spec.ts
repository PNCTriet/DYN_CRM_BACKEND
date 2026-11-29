import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { ConfigApplicationService } from './config.application-service';
import { ConfigRepository } from '../infrastructure/prisma/config.repository';
import { AuthUser } from '../../identity/domain/auth-user';

describe('ConfigApplicationService.update permissions', () => {
  const repo = {
    upsert: jest.fn(async (key: string, valueJson: unknown) => ({
      key,
      valueJson,
      createdAt: new Date(),
      updatedAt: new Date(),
    })),
  } as unknown as ConfigRepository;
  const service = new ConfigApplicationService(repo);

  const userWith = (permissions: string[]): AuthUser => ({
    id: 'u1',
    email: 'u@dyn.local',
    displayName: 'U',
    status: 'ACTIVE',
    permissions,
    roleCodes: [],
  });

  const validCustomer = {
    fields: [
      { key: 'note', label: 'Ghi chú', type: 'text', required: false, order: 1, visible: true },
    ],
  };

  beforeEach(() => jest.clearAllMocks());

  it('lets customer.fields.manage write crm.customerFields without config.manage', async () => {
    await service.update(userWith(['customer.fields.manage']), 'crm.customerFields', {
      valueJson: validCustomer,
    });
    expect(repo.upsert).toHaveBeenCalledWith('crm.customerFields', validCustomer);
  });

  it('forbids crm.customerFields with only service.fields.manage', async () => {
    await expect(
      service.update(userWith(['service.fields.manage']), 'crm.customerFields', {
        valueJson: validCustomer,
      }),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(repo.upsert).not.toHaveBeenCalled();
  });

  it('lets service.fields.manage write crm.serviceFields only', async () => {
    await service.update(userWith(['service.fields.manage']), 'crm.serviceFields', {
      valueJson: { fields: [] },
    });
    expect(repo.upsert).toHaveBeenCalledTimes(1);
  });

  it('keeps config.manage for other keys', async () => {
    await expect(
      service.update(userWith(['customer.fields.manage']), 'mail.flags', {
        valueJson: { enabled: true },
      }),
    ).rejects.toBeInstanceOf(ForbiddenException);

    await service.update(userWith(['config.manage']), 'mail.flags', {
      valueJson: { enabled: true },
    });
    expect(repo.upsert).toHaveBeenCalledWith('mail.flags', { enabled: true });
  });

  it('rejects an invalid field definition payload before writing', async () => {
    await expect(
      service.update(userWith(['customer.fields.manage']), 'crm.customerFields', {
        valueJson: { fields: [{ key: 'Bad Key' }] },
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(repo.upsert).not.toHaveBeenCalled();
  });
});
