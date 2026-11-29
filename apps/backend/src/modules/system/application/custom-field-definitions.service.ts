import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import {
  CustomFieldDefinition,
  mergeCustomFieldValues,
  parseFieldDefinitions,
  validateCustomFieldValues,
  withBuiltinDefinitions,
} from '../../../common/custom-fields/custom-fields';
import { ConfigRepository } from '../infrastructure/prisma/config.repository';

@Injectable()
export class CustomFieldDefinitionsService {
  constructor(private readonly configs: ConfigRepository) {}

  /** Stored definitions plus built-in keys (e.g. service licenseExpiryWarnMonths). */
  async getDefinitions(configKey: string): Promise<CustomFieldDefinition[]> {
    const row = await this.configs.findByKey(configKey);
    return withBuiltinDefinitions(configKey, parseFieldDefinitions(row?.valueJson));
  }

  /**
   * Maps the request value to a Prisma JSON write:
   * undefined = leave unchanged, null = clear, object = validated values.
   */
  async toJsonWrite(
    configKey: string,
    values: Record<string, unknown> | null | undefined,
  ): Promise<Prisma.NullableJsonNullValueInput | Prisma.InputJsonValue | undefined> {
    if (values === undefined) return undefined;
    if (values === null) return Prisma.DbNull;
    const definitions = await this.getDefinitions(configKey);
    return validateCustomFieldValues(definitions, values) as Prisma.InputJsonValue;
  }

  /**
   * Update path: validates only the keys sent, then merges into the stored object.
   * Keys not sent keep their value. null on a key removes it. null for all clears everything.
   */
  async mergeWrite(
    configKey: string,
    existing: unknown,
    values: Record<string, unknown> | null | undefined,
  ): Promise<Prisma.NullableJsonNullValueInput | Prisma.InputJsonValue | undefined> {
    if (values === undefined) return undefined;
    if (values === null) return Prisma.DbNull;
    const definitions = await this.getDefinitions(configKey);
    const validated = validateCustomFieldValues(definitions, values);
    return mergeCustomFieldValues(existing, validated) as Prisma.InputJsonValue;
  }
}
