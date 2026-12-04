import { BadRequestException, ForbiddenException } from '@nestjs/common';
import {
  CustomFieldDefinition,
  assertCanWriteConfigKey,
  mergeCustomFieldValues,
  parseFieldDefinitions,
  requiredPermissionForConfigKey,
  reservedKeysForConfigKey,
  validateCustomFieldValues,
  validateFieldDefinitionsPayload,
  withBuiltinDefinitions,
} from './custom-fields';

const defs: CustomFieldDefinition[] = [
  { key: 'note', label: 'Ghi chú', type: 'text', required: false, order: 1, visible: true },
  { key: 'score', label: 'Điểm', type: 'number', required: false, order: 2, visible: true },
  { key: 'paid', label: 'Đã thu', type: 'checkbox', required: false, order: 3, visible: true },
  { key: 'due', label: 'Hạn', type: 'date', required: false, order: 4, visible: true },
  {
    key: 'tier',
    label: 'Hạng',
    type: 'select',
    required: false,
    order: 5,
    visible: true,
    options: ['A', 'B'],
  },
];

describe('requiredPermissionForConfigKey / assertCanWriteConfigKey', () => {
  it('maps field keys to narrow permissions and other keys to config.manage', () => {
    expect(requiredPermissionForConfigKey('crm.customerFields')).toBe('customer.fields.manage');
    expect(requiredPermissionForConfigKey('crm.serviceFields')).toBe('service.fields.manage');
    expect(requiredPermissionForConfigKey('mail.flags')).toBe('config.manage');
  });

  it('forbids a field key without its permission, even with other config perms', () => {
    expect(() =>
      assertCanWriteConfigKey(['config.manage'], 'crm.customerFields'),
    ).toThrow(ForbiddenException);
    expect(() =>
      assertCanWriteConfigKey(['customer.fields.manage'], 'crm.serviceFields'),
    ).toThrow(ForbiddenException);
  });

  it('allows a field key with its own permission and no config.manage', () => {
    expect(() =>
      assertCanWriteConfigKey(['service.fields.manage'], 'crm.serviceFields'),
    ).not.toThrow();
  });
});

describe('parseFieldDefinitions', () => {
  it('returns [] for missing or malformed value', () => {
    expect(parseFieldDefinitions(null)).toEqual([]);
    expect(parseFieldDefinitions({ fields: 'nope' })).toEqual([]);
  });

  it('skips malformed rows and keeps valid ones', () => {
    const parsed = parseFieldDefinitions({
      fields: [
        { key: 'ok_key', label: 'OK', type: 'text', required: false, order: 1, visible: true },
        { key: 'Bad-Key', label: 'x', type: 'text' },
        { key: 'bad_type', label: 'x', type: 'color' },
        'not-an-object',
      ],
    });
    expect(parsed.map((f) => f.key)).toEqual(['ok_key']);
  });
});

describe('validateFieldDefinitionsPayload', () => {
  const field = (over: Record<string, unknown> = {}) => ({
    key: 'note',
    label: 'Ghi chú',
    type: 'text',
    required: false,
    order: 1,
    visible: true,
    ...over,
  });

  it('accepts an empty list and a valid list', () => {
    expect(() => validateFieldDefinitionsPayload({ fields: [] })).not.toThrow();
    expect(() => validateFieldDefinitionsPayload({ fields: [field()] })).not.toThrow();
  });

  it('rejects a non-object or missing fields array', () => {
    expect(() => validateFieldDefinitionsPayload([])).toThrow(BadRequestException);
    expect(() => validateFieldDefinitionsPayload({})).toThrow(BadRequestException);
  });

  it('rejects more than 50 fields', () => {
    const ok = Array.from({ length: 50 }, (_, i) => field({ key: `f_${i}` }));
    expect(() => validateFieldDefinitionsPayload({ fields: ok })).not.toThrow();
    const fields = Array.from({ length: 51 }, (_, i) => field({ key: `f_${i}` }));
    expect(() => validateFieldDefinitionsPayload({ fields })).toThrow(/At most 50/);
  });

  it('accepts camelCase keys of system columns', () => {
    expect(() =>
      validateFieldDefinitionsPayload({ fields: [field({ key: 'unitPrice' })] }),
    ).not.toThrow();
    expect(() => validateFieldDefinitionsPayload({ fields: [field({ key: '1abc' })] })).toThrow(
      /Invalid field key/,
    );
    expect(() => validateFieldDefinitionsPayload({ fields: [field({ key: 'a-b' })] })).toThrow(
      /Invalid field key/,
    );
  });

  it('rejects bad keys, duplicates, bad type, and non-boolean flags', () => {
    expect(() => validateFieldDefinitionsPayload({ fields: [field({ key: 'Bad Key' })] })).toThrow(
      BadRequestException,
    );
    expect(() =>
      validateFieldDefinitionsPayload({ fields: [field(), field()] }),
    ).toThrow(/Duplicate/);
    expect(() => validateFieldDefinitionsPayload({ fields: [field({ type: 'color' })] })).toThrow(
      BadRequestException,
    );
    expect(() =>
      validateFieldDefinitionsPayload({ fields: [field({ visible: 'yes' })] }),
    ).toThrow(BadRequestException);
  });

  it('allows options only on select', () => {
    expect(() =>
      validateFieldDefinitionsPayload({
        fields: [field({ type: 'select', options: ['A'] })],
      }),
    ).not.toThrow();
    expect(() =>
      validateFieldDefinitionsPayload({ fields: [field({ options: ['A'] })] }),
    ).toThrow(/only allowed for select/);
  });
});

describe('validateCustomFieldValues', () => {
  it('accepts values that match their definitions', () => {
    const values = {
      note: 'hello',
      score: 3.5,
      paid: true,
      due: '2026-12-01',
      tier: 'A',
    };
    expect(validateCustomFieldValues(defs, values)).toEqual(values);
  });

  it('accepts null to clear a single value', () => {
    expect(validateCustomFieldValues(defs, { note: null })).toEqual({ note: null });
  });

  it('accepts null for a key whose definition was removed (cleanup)', () => {
    expect(validateCustomFieldValues(defs, { ghost: null })).toEqual({ ghost: null });
  });

  it('rejects keys that are not defined', () => {
    expect(() => validateCustomFieldValues(defs, { ghost: 'x' })).toThrow(
      /Unknown custom field: ghost/,
    );
  });

  it('rejects wrong types', () => {
    expect(() => validateCustomFieldValues(defs, { score: '3' })).toThrow(BadRequestException);
    expect(() => validateCustomFieldValues(defs, { paid: 'yes' })).toThrow(BadRequestException);
    expect(() => validateCustomFieldValues(defs, { note: 42 })).toThrow(BadRequestException);
  });

  it('rejects impossible dates and select values outside options', () => {
    expect(() => validateCustomFieldValues(defs, { due: '2026-02-31' })).toThrow(
      BadRequestException,
    );
    expect(() => validateCustomFieldValues(defs, { due: '01/12/2026' })).toThrow(
      BadRequestException,
    );
    expect(() => validateCustomFieldValues(defs, { tier: 'C' })).toThrow(BadRequestException);
  });
});

describe('built-in service keys', () => {
  const SERVICE_KEY = 'crm.serviceFields';
  const CUSTOMER_KEY = 'crm.customerFields';

  it('adds licenseExpiryWarnMonths to service definitions only', () => {
    const svc = withBuiltinDefinitions(SERVICE_KEY, []);
    expect(svc.map((d) => d.key)).toEqual(['licenseExpiryWarnMonths']);
    expect(withBuiltinDefinitions(CUSTOMER_KEY, [])).toEqual([]);
  });

  it('ignores a stored definition that reuses a built-in key', () => {
    const stored = [
      { key: 'licenseExpiryWarnMonths', label: 'Dup', type: 'text' as const, required: false, order: 1, visible: true },
      { key: 'requiredDocs', label: 'Tài liệu', type: 'text' as const, required: false, order: 2, visible: true },
    ];
    const merged = withBuiltinDefinitions(SERVICE_KEY, stored);
    expect(merged.filter((d) => d.key === 'licenseExpiryWarnMonths')).toHaveLength(1);
    expect(merged.find((d) => d.key === 'licenseExpiryWarnMonths')?.type).toBe('number');
    expect(merged.map((d) => d.key)).toContain('requiredDocs');
  });

  it('accepts licenseExpiryWarnMonths 1..24 as an integer without a stored definition', () => {
    const svcDefs = withBuiltinDefinitions(SERVICE_KEY, []);
    expect(validateCustomFieldValues(svcDefs, { licenseExpiryWarnMonths: 2 })).toEqual({
      licenseExpiryWarnMonths: 2,
    });
    expect(validateCustomFieldValues(svcDefs, { licenseExpiryWarnMonths: 24 })).toBeDefined();
    expect(validateCustomFieldValues(svcDefs, { licenseExpiryWarnMonths: null })).toEqual({
      licenseExpiryWarnMonths: null,
    });
  });

  it('rejects licenseExpiryWarnMonths out of range or non-integer', () => {
    const svcDefs = withBuiltinDefinitions(SERVICE_KEY, []);
    expect(() => validateCustomFieldValues(svcDefs, { licenseExpiryWarnMonths: 0 })).toThrow(
      BadRequestException,
    );
    expect(() => validateCustomFieldValues(svcDefs, { licenseExpiryWarnMonths: 25 })).toThrow(
      BadRequestException,
    );
    expect(() => validateCustomFieldValues(svcDefs, { licenseExpiryWarnMonths: 2.5 })).toThrow(
      BadRequestException,
    );
    expect(() => validateCustomFieldValues(svcDefs, { licenseExpiryWarnMonths: '2' })).toThrow(
      BadRequestException,
    );
  });

  it('accepts a payload that lists a reserved key (system column show/hide)', () => {
    const payload = {
      fields: [
        { key: 'required_docs', label: 'x', type: 'text', required: false, order: 1, visible: true },
      ],
    };
    expect(() => validateFieldDefinitionsPayload(payload, ['required_docs'])).not.toThrow();
    expect(() =>
      validateFieldDefinitionsPayload({ fields: [payload.fields[0], payload.fields[0]] }, [
        'required_docs',
      ]),
    ).toThrow(/Duplicate/);
  });

  it('accepts the full column list the web app sends for services', () => {
    const fields = [
      { key: 'name', label: 'Tên dịch vụ', type: 'text', required: true, order: 1, visible: true },
      { key: 'code', label: 'Mã', type: 'text', required: false, order: 2, visible: false },
      { key: 'category', label: 'Danh mục', type: 'select', required: true, order: 3, visible: true },
      { key: 'unitPrice', label: 'Đơn giá (VND)', type: 'number', required: false, order: 4, visible: false },
      { key: 'processingDays', label: 'Thời gian xử lý (ngày)', type: 'number', required: true, order: 5, visible: true },
      { key: 'licenseExpiryWarnMonths', label: 'Cảnh báo GP (tháng)', type: 'number', required: true, order: 6, visible: true },
      { key: 'status', label: 'Trạng thái', type: 'select', options: ['active', 'inactive'], required: true, order: 7, visible: true },
      { key: 'requiredDocs', label: 'Hồ sơ yêu cầu', type: 'text', required: false, order: 8, visible: false },
      { key: 'test', label: 'test', type: 'text', required: false, order: 9, visible: true },
    ];
    expect(() =>
      validateFieldDefinitionsPayload({ fields }, reservedKeysForConfigKey(SERVICE_KEY)),
    ).not.toThrow();
    // A stored licenseExpiryWarnMonths entry must not replace the built-in rules.
    const defs = withBuiltinDefinitions(SERVICE_KEY, parseFieldDefinitions({ fields }));
    expect(defs.filter((d) => d.key === 'licenseExpiryWarnMonths')).toEqual([
      expect.objectContaining({ min: 1, max: 24, integer: true }),
    ]);
  });

  it('accepts the full column list the web app sends for customers', () => {
    const fields = [
      { key: 'name', label: 'Tên', type: 'text', required: true, order: 1, visible: true },
      { key: 'createdAt', label: 'Ngày tạo', type: 'date', required: false, order: 2, visible: true },
      { key: 'phone', label: 'SĐT', type: 'text', required: false, order: 3, visible: true },
      { key: 'email', label: 'Email', type: 'text', required: false, order: 4, visible: true },
      { key: 'company', label: 'Công ty', type: 'text', required: false, order: 5, visible: true },
      { key: 'taxCode', label: 'Mã số thuế', type: 'text', required: false, order: 6, visible: true },
      { key: 'address', label: 'Địa chỉ', type: 'text', required: false, order: 7, visible: false },
      { key: 'owner', label: 'Phụ trách', type: 'select', options: ['A'], required: true, order: 8, visible: true },
      { key: 'status', label: 'Trạng thái', type: 'select', options: ['active', 'lead', 'archived'], required: true, order: 9, visible: true },
      { key: 'usedServiceIds', label: 'Dịch vụ đã dùng', type: 'select', required: false, order: 10, visible: true },
      { key: 'channel', label: 'Kênh', type: 'select', options: ['direct'], required: false, order: 11, visible: true },
      { key: 'industry', label: 'Ngành', type: 'select', options: ['Tech'], required: false, order: 12, visible: false },
      { key: 'ghi_chu', label: 'Ghi chú', type: 'text', required: false, order: 13, visible: true },
    ];
    expect(() =>
      validateFieldDefinitionsPayload({ fields }, reservedKeysForConfigKey(CUSTOMER_KEY)),
    ).not.toThrow();
  });

  it('reserves built-in keys for the service config key', () => {
    expect(reservedKeysForConfigKey(SERVICE_KEY)).toEqual(['licenseExpiryWarnMonths']);
    expect(reservedKeysForConfigKey(CUSTOMER_KEY)).toEqual([]);
  });
});

describe('mergeCustomFieldValues', () => {
  it('keeps keys that are not in the change set', () => {
    expect(mergeCustomFieldValues({ note: 'a', score: 1 }, { score: 2 })).toEqual({
      note: 'a',
      score: 2,
    });
  });

  it('removes a key when its change is null', () => {
    expect(mergeCustomFieldValues({ note: 'a', score: 1 }, { note: null })).toEqual({
      score: 1,
    });
  });

  it('starts from empty when existing is null', () => {
    expect(mergeCustomFieldValues(null, { note: 'a' })).toEqual({ note: 'a' });
  });
});
