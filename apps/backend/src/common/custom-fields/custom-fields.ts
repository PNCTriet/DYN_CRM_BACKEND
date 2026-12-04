import { BadRequestException, ForbiddenException } from '@nestjs/common';

/** AppConfig keys that hold custom column definitions. */
export const CUSTOMER_FIELDS_CONFIG_KEY = 'crm.customerFields';
export const SERVICE_FIELDS_CONFIG_KEY = 'crm.serviceFields';

/**
 * The FE stores every column of the table here (system columns too, for show/hide and order),
 * so this caps the whole list, not only user-added columns.
 */
export const MAX_CUSTOM_FIELDS = 50;
export const CUSTOM_FIELD_TYPES = [
  'text',
  'number',
  'date',
  'select',
  'checkbox',
] as const;
export type CustomFieldType = (typeof CUSTOM_FIELD_TYPES)[number];

export interface CustomFieldDefinition {
  key: string;
  label: string;
  type: CustomFieldType;
  required: boolean;
  order: number;
  visible: boolean;
  options?: string[];
  /** Only set on built-in definitions (never stored or returned by the config API). */
  min?: number;
  max?: number;
  integer?: boolean;
}

/**
 * Keys the FE sends inside customFields that are not user-defined columns.
 * They are validated like definitions but never stored in the config row.
 */
export const BUILTIN_FIELD_DEFINITIONS: Record<string, CustomFieldDefinition[]> = {
  [SERVICE_FIELDS_CONFIG_KEY]: [
    {
      key: 'licenseExpiryWarnMonths',
      label: 'Cảnh báo hết hạn GP (tháng)',
      type: 'number',
      required: false,
      order: 0,
      visible: false,
      min: 1,
      max: 24,
      integer: true,
    },
  ],
};

/** Built-in keys for a config key. Stored definitions with the same key are ignored. */
export function withBuiltinDefinitions(
  configKey: string,
  definitions: CustomFieldDefinition[],
): CustomFieldDefinition[] {
  const builtins = BUILTIN_FIELD_DEFINITIONS[configKey] ?? [];
  const builtinKeys = new Set(builtins.map((d) => d.key));
  return [...builtins, ...definitions.filter((d) => !builtinKeys.has(d.key))];
}

export function reservedKeysForConfigKey(configKey: string): string[] {
  return (BUILTIN_FIELD_DEFINITIONS[configKey] ?? []).map((d) => d.key);
}

/**
 * snake_case for user-added columns, camelCase for system columns the FE also sends
 * (unitPrice, taxCode, createdAt…).
 */
const FIELD_KEY_PATTERN = /^[A-Za-z][A-Za-z0-9_]{0,49}$/;
const DATE_ONLY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const MAX_TEXT_LENGTH = 2000;
const MAX_LABEL_LENGTH = 200;

function bad(message: string): BadRequestException {
  return new BadRequestException(message);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function isFieldConfigKey(key: string): boolean {
  return key === CUSTOMER_FIELDS_CONFIG_KEY || key === SERVICE_FIELDS_CONFIG_KEY;
}

/** Permission needed to PATCH a config key. Field keys have their own narrow permission. */
export function requiredPermissionForConfigKey(key: string): string {
  if (key === CUSTOMER_FIELDS_CONFIG_KEY) return 'customer.fields.manage';
  if (key === SERVICE_FIELDS_CONFIG_KEY) return 'service.fields.manage';
  return 'config.manage';
}

export function assertCanWriteConfigKey(permissions: string[], key: string): void {
  const required = requiredPermissionForConfigKey(key);
  if (!permissions.includes(required)) {
    throw new ForbiddenException(`Missing permission: ${required}`);
  }
}

/** Read path is tolerant: malformed entries are skipped so one bad row cannot break list/create. */
export function parseFieldDefinitions(valueJson: unknown): CustomFieldDefinition[] {
  if (!isPlainObject(valueJson) || !Array.isArray(valueJson.fields)) return [];
  const result: CustomFieldDefinition[] = [];
  for (const raw of valueJson.fields) {
    if (!isPlainObject(raw)) continue;
    if (typeof raw.key !== 'string' || !FIELD_KEY_PATTERN.test(raw.key)) continue;
    if (!CUSTOM_FIELD_TYPES.includes(raw.type as CustomFieldType)) continue;
    result.push({
      key: raw.key,
      label: typeof raw.label === 'string' ? raw.label : raw.key,
      type: raw.type as CustomFieldType,
      required: raw.required === true,
      order: typeof raw.order === 'number' ? raw.order : 0,
      visible: raw.visible !== false,
      options: Array.isArray(raw.options)
        ? raw.options.filter((o): o is string => typeof o === 'string')
        : undefined,
    });
  }
  return result;
}

/** Write path is strict: PATCH /config/crm.customerFields|crm.serviceFields must pass this. */
export function validateFieldDefinitionsPayload(
  valueJson: unknown,
  reservedKeys: readonly string[] = [],
): void {
  if (!isPlainObject(valueJson) || !Array.isArray(valueJson.fields)) {
    throw bad('valueJson must be { fields: FieldDefinition[] }');
  }
  const fields = valueJson.fields;
  if (fields.length > MAX_CUSTOM_FIELDS) {
    throw bad(`At most ${MAX_CUSTOM_FIELDS} custom fields are allowed`);
  }
  const seen = new Set<string>();
  for (const raw of fields) {
    if (!isPlainObject(raw)) throw bad('Each field definition must be an object');
    const key = raw.key;
    if (typeof key !== 'string' || !FIELD_KEY_PATTERN.test(key)) {
      throw bad(`Invalid field key: ${String(key)} (letters, digits, _; max 50 chars)`);
    }
    if (seen.has(key)) throw bad(`Duplicate field key: ${key}`);
    seen.add(key);
    // Built-in keys (e.g. licenseExpiryWarnMonths) come from the FE column list for show/hide.
    // Accept and store them as sent; withBuiltinDefinitions ignores them on the read path.
    if (reservedKeys.includes(key)) continue;
    if (
      typeof raw.label !== 'string' ||
      raw.label.trim() === '' ||
      raw.label.length > MAX_LABEL_LENGTH
    ) {
      throw bad(`Invalid label for field ${key}`);
    }
    if (!CUSTOM_FIELD_TYPES.includes(raw.type as CustomFieldType)) {
      throw bad(`Invalid type for field ${key}`);
    }
    if (typeof raw.required !== 'boolean' || typeof raw.visible !== 'boolean') {
      throw bad(`required and visible must be boolean for field ${key}`);
    }
    if (typeof raw.order !== 'number' || !Number.isInteger(raw.order)) {
      throw bad(`order must be an integer for field ${key}`);
    }
    if (raw.options !== undefined) {
      if (raw.type !== 'select') {
        throw bad(`options is only allowed for select field ${key}`);
      }
      if (
        !Array.isArray(raw.options) ||
        !raw.options.every((o) => typeof o === 'string')
      ) {
        throw bad(`options must be a string array for field ${key}`);
      }
    }
  }
}

function isValidDateOnly(value: string): boolean {
  if (!DATE_ONLY_PATTERN.test(value)) return false;
  const d = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === value;
}

function isValidValue(def: CustomFieldDefinition, value: unknown): boolean {
  switch (def.type) {
    case 'text':
      return typeof value === 'string' && value.length <= MAX_TEXT_LENGTH;
    case 'number':
      if (typeof value !== 'number' || !Number.isFinite(value)) return false;
      if (def.integer && !Number.isInteger(value)) return false;
      if (def.min !== undefined && value < def.min) return false;
      if (def.max !== undefined && value > def.max) return false;
      return true;
    case 'checkbox':
      return typeof value === 'boolean';
    case 'date':
      return typeof value === 'string' && isValidDateOnly(value);
    case 'select':
      return (
        typeof value === 'string' &&
        (!def.options?.length || def.options.includes(value))
      );
    default:
      return false;
  }
}

/**
 * Keys must exist in the current definitions and values must match the type.
 * null clears a single value. Required flags are not enforced server-side in this phase.
 */
export function validateCustomFieldValues(
  definitions: CustomFieldDefinition[],
  values: Record<string, unknown>,
): Record<string, unknown> {
  const byKey = new Map(definitions.map((d) => [d.key, d]));
  for (const [key, value] of Object.entries(values)) {
    // null always clears, even for a key whose definition was removed (cleanup path).
    if (value === null) continue;
    const def = byKey.get(key);
    if (!def) throw bad(`Unknown custom field: ${key}`);
    if (!isValidValue(def, value)) {
      throw bad(`Invalid value for custom field: ${key}`);
    }
  }
  return values;
}

/**
 * PATCH semantics: only keys in `changes` are touched. null removes that key.
 * Keys absent from `changes` keep their stored value.
 */
export function mergeCustomFieldValues(
  existing: unknown,
  changes: Record<string, unknown>,
): Record<string, unknown> {
  const merged: Record<string, unknown> = isPlainObject(existing) ? { ...existing } : {};
  for (const [key, value] of Object.entries(changes)) {
    if (value === null) {
      delete merged[key];
    } else {
      merged[key] = value;
    }
  }
  return merged;
}
