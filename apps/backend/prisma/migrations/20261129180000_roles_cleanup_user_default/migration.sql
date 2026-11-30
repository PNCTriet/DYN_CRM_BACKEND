-- Roles cleanup: keep SUPER_ADMIN, ADMIN, USER.
--   * SALES is renamed to USER (same role row, so existing links survive).
--   * ACCOUNTING, COLLABORATOR, MANAGER, LAWYER, LEGAL_ASSISTANT are removed.
--   * Users who would be left with no role land on USER. Users who also hold a kept role are untouched.
--   * USER gets the documented bundle: crm.full, lead.full, order.create_own, service.full (add-only).
-- Safe on prod: no seed, no wipe, never touches SUPER_ADMIN / ADMIN. Re-runnable: a second run changes nothing.

DO $$
DECLARE
  user_role_id uuid;
  sales_id uuid;
  retired_ids uuid[];
  moved record;
BEGIN
  SELECT id INTO user_role_id FROM "roles" WHERE code = 'USER';
  SELECT id INTO sales_id FROM "roles" WHERE code = 'SALES';

  IF user_role_id IS NULL THEN
    IF sales_id IS NOT NULL THEN
      UPDATE "roles" SET code = 'USER', name = 'User', updated_at = now() WHERE id = sales_id;
      user_role_id := sales_id;
    ELSE
      INSERT INTO "roles" ("id", "code", "name", "created_at", "updated_at")
      VALUES (gen_random_uuid(), 'USER', 'User', now(), now())
      RETURNING id INTO user_role_id;
    END IF;
  ELSIF sales_id IS NOT NULL THEN
    -- Both exist (partial earlier run): fold SALES into USER.
    INSERT INTO "user_roles" ("user_id", "role_id", "created_at", "updated_at")
    SELECT user_id, user_role_id, now(), now() FROM "user_roles" WHERE role_id = sales_id
    ON CONFLICT DO NOTHING;
    DELETE FROM "user_roles" WHERE role_id = sales_id;
    DELETE FROM "role_permission_groups" WHERE role_id = sales_id;
    DELETE FROM "roles" WHERE id = sales_id;
  END IF;

  -- USER permission bundle (add-only, never removes a group an admin added later).
  INSERT INTO "role_permission_groups" ("role_id", "permission_group_id", "created_at", "updated_at")
  SELECT user_role_id, g.id, now(), now()
  FROM "permission_groups" g
  WHERE g.code IN ('crm.full', 'lead.full', 'order.create_own', 'service.full')
  ON CONFLICT DO NOTHING;

  SELECT COALESCE(array_agg(id), ARRAY[]::uuid[]) INTO retired_ids
  FROM "roles"
  WHERE code IN ('ACCOUNTING', 'COLLABORATOR', 'MANAGER', 'LAWYER', 'LEGAL_ASSISTANT');

  IF cardinality(retired_ids) > 0 THEN
    -- Report who changes (visible in migrate deploy output).
    FOR moved IN
      SELECT u.id, u.email, u.display_name, string_agg(r.code, ',' ORDER BY r.code) AS old_roles
      FROM "user_roles" ur
      JOIN "users" u ON u.id = ur.user_id
      JOIN "roles" r ON r.id = ur.role_id
      WHERE ur.role_id = ANY (retired_ids)
      GROUP BY u.id, u.email, u.display_name
    LOOP
      RAISE NOTICE 'roles-cleanup: % (%) %: % -> USER', moved.display_name, moved.email, moved.id, moved.old_roles;
    END LOOP;

    -- Only users left without any kept role get USER.
    INSERT INTO "user_roles" ("user_id", "role_id", "created_at", "updated_at")
    SELECT DISTINCT ur.user_id, user_role_id, now(), now()
    FROM "user_roles" ur
    WHERE ur.role_id = ANY (retired_ids)
      AND NOT EXISTS (
        SELECT 1 FROM "user_roles" k
        WHERE k.user_id = ur.user_id AND NOT (k.role_id = ANY (retired_ids))
      )
    ON CONFLICT DO NOTHING;

    DELETE FROM "user_roles" WHERE role_id = ANY (retired_ids);
    DELETE FROM "role_permission_groups" WHERE role_id = ANY (retired_ids);
    DELETE FROM "roles" WHERE id = ANY (retired_ids);
  END IF;
END $$;
