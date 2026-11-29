-- Custom columns: customer values, narrow permissions for field definitions, empty config defaults.
-- Safe on prod: no seed, no wipe. Re-runnable (ON CONFLICT DO NOTHING).

-- Customer custom values (services.custom_fields already exists).
ALTER TABLE "customers" ADD COLUMN "custom_fields" JSONB;

-- Permissions for editing column definitions (per key).
INSERT INTO "permissions" ("id", "code", "description", "created_at", "updated_at")
VALUES
  (gen_random_uuid(), 'customer.fields.manage', 'customer.fields.manage', now(), now()),
  (gen_random_uuid(), 'service.fields.manage', 'service.fields.manage', now(), now())
ON CONFLICT ("code") DO NOTHING;

-- Group bundles both permissions; only ADMIN gets the group here (SUPER_ADMIN has all groups).
INSERT INTO "permission_groups" ("id", "code", "name", "created_at", "updated_at")
VALUES (gen_random_uuid(), 'fields.manage', 'Custom field definitions', now(), now())
ON CONFLICT ("code") DO NOTHING;

INSERT INTO "group_permissions" ("permission_group_id", "permission_id", "created_at", "updated_at")
SELECT g.id, p.id, now(), now()
FROM "permission_groups" g
JOIN "permissions" p ON p.code IN ('customer.fields.manage', 'service.fields.manage')
WHERE g.code = 'fields.manage'
ON CONFLICT DO NOTHING;

INSERT INTO "role_permission_groups" ("role_id", "permission_group_id", "created_at", "updated_at")
SELECT r.id, g.id, now(), now()
FROM "roles" r
JOIN "permission_groups" g ON g.code = 'fields.manage'
WHERE r.code = 'ADMIN'
ON CONFLICT DO NOTHING;

-- Empty definitions so GET /config/:key does not 404 before the first save.
INSERT INTO "app_config" ("key", "value_json", "created_at", "updated_at")
VALUES
  ('crm.customerFields', '{"fields": []}'::jsonb, now(), now()),
  ('crm.serviceFields', '{"fields": []}'::jsonb, now(), now())
ON CONFLICT ("key") DO NOTHING;
