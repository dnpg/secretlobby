-- Step 1: Update all lobby slugs to be the account slug (so each lobby
-- gets a globally unique subdomain based on its account's slug).
-- For accounts with multiple lobbies, append a suffix to avoid collisions.
-- The first (default or oldest) lobby gets the bare account slug;
-- subsequent lobbies get "{account-slug}-{lobby-slug}".
UPDATE "Lobby" l
SET "slug" = sub.new_slug
FROM (
  SELECT
    l2."id",
    CASE
      WHEN ROW_NUMBER() OVER (PARTITION BY l2."accountId" ORDER BY l2."isDefault" DESC, l2."createdAt" ASC) = 1
        THEN a."slug"
      ELSE a."slug" || '-' || l2."slug"
    END AS new_slug
  FROM "Lobby" l2
  JOIN "Account" a ON a."id" = l2."accountId"
) sub
WHERE l."id" = sub."id";

-- Step 1b: Resolve any remaining collisions BEFORE touching the indexes.
-- Step 1 is not collision-free on its own: account "acme-b" with one lobby and
-- account "acme" with a second lobby slugged "b" both land on "acme-b". If that
-- surfaced at step 4 the migration would abort with the old unique constraint
-- already dropped, so the duplicates are resolved here while the schema is
-- still intact.
DO $$
DECLARE
  dup RECORD;
  candidate TEXT;
  n INT;
BEGIN
  FOR dup IN
    SELECT "id", "slug"
    FROM (
      SELECT
        "id",
        "slug",
        ROW_NUMBER() OVER (PARTITION BY "slug" ORDER BY "isDefault" DESC, "createdAt" ASC, "id" ASC) AS rn
      FROM "Lobby"
    ) t
    WHERE t.rn > 1
  LOOP
    n := 2;
    LOOP
      candidate := dup."slug" || '-' || n;
      EXIT WHEN NOT EXISTS (SELECT 1 FROM "Lobby" WHERE "slug" = candidate);
      n := n + 1;
    END LOOP;
    UPDATE "Lobby" SET "slug" = candidate WHERE "id" = dup."id";
  END LOOP;
END $$;

-- Step 2: Drop the composite unique constraint (accountId, slug)
DROP INDEX IF EXISTS "Lobby_accountId_slug_key";

-- Step 3: Drop the now-redundant slug index (will be replaced by unique)
DROP INDEX IF EXISTS "Lobby_slug_idx";

-- Step 4: Add a globally unique constraint on slug
CREATE UNIQUE INDEX "Lobby_slug_key" ON "Lobby"("slug");
