# App Config API — FE contract

> **Status: LIVE** · Module: `system` · Swagger tag: `config`  
> Base: `/api/v1/config`

## Permissions

| Method | Path | Permission |
|--------|------|------------|
| GET | `/config` | authenticated (any) |
| GET | `/config/:key` | authenticated (any) |
| PATCH | `/config/:key` | Depends on key (below) |

PATCH permission by key:

| Key | Permission |
|-----|------------|
| `crm.customerFields` | `customer.fields.manage` |
| `crm.serviceFields` | `service.fields.manage` |
| any other key | `config.manage` |

`crm.customerFields` and `crm.serviceFields` are seeded and migrated as `{ "fields": [] }`, so GET does not 404.

---

## Types

```ts
interface AppConfig {
  key: string;
  valueJson: unknown;
  createdAt: string;
  updatedAt: string;
}
```

## GET `/config`

**Query:** optional `key` — if set, returns single-item list or 404.

Response: `{ items: AppConfig[] }`

## PATCH `/config/:key`

Body: `{ valueJson: object | array }` — upserts the key.

### Custom field definitions (`crm.customerFields`, `crm.serviceFields`)

`valueJson` must be:

```ts
{
  fields: Array<{
    key: string;        // snake_case, unique, max 50 chars
    label: string;      // 1..200 chars
    type: "text" | "number" | "date" | "select" | "checkbox";
    required: boolean;
    order: number;      // integer
    visible: boolean;
    options?: string[]; // only when type = "select"
  }>;                   // max 20 items
}
```

Invalid payloads return **400** and nothing is written. The whole list is replaced on each PATCH (last write wins).

Built-in keys are reserved and cannot be defined in the list (400 `Reserved field key`). For `crm.serviceFields`, the reserved key is `licenseExpiryWarnMonths`: it is accepted in a service's `customFields` without a definition (integer 1..24, or `null` to clear). Customer definitions have no built-in keys.
