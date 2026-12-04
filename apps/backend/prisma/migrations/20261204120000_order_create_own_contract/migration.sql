-- Creating an order first creates its contract (POST /contracts needs contract.create).
-- The group order.create_own (given to USER) only had order.* and payment.*, so users with it
-- could open "Tạo đơn" but were blocked. Add contract.view + contract.create to that group.
-- Safe on prod: add-only, no seed, no wipe. Re-runnable (ON CONFLICT DO NOTHING).

INSERT INTO "permissions" ("id", "code", "description", "created_at", "updated_at")
VALUES
  (gen_random_uuid(), 'contract.view', 'contract.view', now(), now()),
  (gen_random_uuid(), 'contract.create', 'contract.create', now(), now())
ON CONFLICT ("code") DO NOTHING;

INSERT INTO "group_permissions" ("permission_group_id", "permission_id", "created_at", "updated_at")
SELECT g.id, p.id, now(), now()
FROM "permission_groups" g
JOIN "permissions" p ON p.code IN ('contract.view', 'contract.create')
WHERE g.code = 'order.create_own'
ON CONFLICT DO NOTHING;
