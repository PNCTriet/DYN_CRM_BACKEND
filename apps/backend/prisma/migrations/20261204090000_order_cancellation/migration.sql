-- Who cancelled one service (order) of a contract, when, and why. Nullable: existing rows stay null.
ALTER TABLE "orders" ADD COLUMN "cancelled_at" TIMESTAMPTZ(6);
ALTER TABLE "orders" ADD COLUMN "cancelled_by_user_id" UUID;
ALTER TABLE "orders" ADD COLUMN "cancel_reason" TEXT;
