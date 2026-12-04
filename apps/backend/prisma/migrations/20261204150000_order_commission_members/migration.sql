-- Nhiều người hưởng hoa hồng trên một đơn (Chuyên viên Fanpage + Chuyên viên Pháp lý).
-- Thêm quyền commission.edit (nhập % / gán người tính lương), cấp cho nhóm finance.full
-- (Quản trị, Siêu quản trị). Add-only, an toàn trên prod, chạy lại được.

CREATE TABLE IF NOT EXISTS "order_commission_members" (
    "id" UUID NOT NULL,
    "order_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "role" TEXT NOT NULL,
    "percent" DECIMAL(5,2) NOT NULL DEFAULT 5,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    "created_by_user_id" UUID,
    "updated_by_user_id" UUID,
    CONSTRAINT "order_commission_members_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "order_commission_members_order_id_user_id_role_key"
  ON "order_commission_members"("order_id", "user_id", "role");
CREATE INDEX IF NOT EXISTS "order_commission_members_user_id_idx"
  ON "order_commission_members"("user_id");

DO $$ BEGIN
  ALTER TABLE "order_commission_members"
    ADD CONSTRAINT "order_commission_members_order_id_fkey"
    FOREIGN KEY ("order_id") REFERENCES "orders"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- Đơn cũ: người phụ trách thành Chuyên viên Pháp lý, % cũ giữ nguyên, trống thì 5%.
INSERT INTO "order_commission_members" ("id", "order_id", "user_id", "role", "percent", "created_at", "updated_at")
SELECT gen_random_uuid(), o.id, o.assigned_user_id, 'LEGAL', COALESCE(o.commission_percent, 5), now(), now()
FROM "orders" o
ON CONFLICT ("order_id", "user_id", "role") DO NOTHING;

INSERT INTO "permissions" ("id", "code", "description", "created_at", "updated_at")
VALUES (gen_random_uuid(), 'commission.edit', 'commission.edit', now(), now())
ON CONFLICT ("code") DO NOTHING;

INSERT INTO "group_permissions" ("permission_group_id", "permission_id", "created_at", "updated_at")
SELECT g.id, p.id, now(), now()
FROM "permission_groups" g
JOIN "permissions" p ON p.code = 'commission.edit'
WHERE g.code = 'finance.full'
ON CONFLICT DO NOTHING;
