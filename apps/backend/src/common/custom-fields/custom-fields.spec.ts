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

  it('rejects more than 20 fields', () => {
    const fields = Array.from({ length: 21 }, (_, i) => field({ key: `f_${i}` }));
    expect(() => validateFieldDefinitionsPayload({ fields })).toThrow(/At most 20/);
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

  it('rejects a payload that tries to define a reserved key', () => {
    const payload = {
      fields: [
        { key: 'required_docs', label: 'x', type: 'text', required: false, order: 1, visible: true },
      ],
    };
    expect(() => validateFieldDefinitionsPayload(payload, ['required_docs'])).toThrow(
      /Reserved field key/,
    );
    expect(() => validateFieldDefinitionsPayload(payload, [])).not.toThrow();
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
