CREATE TABLE IF NOT EXISTS "UserBranch" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "branchId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "UserBranch_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "UserBranch_userId_branchId_key" ON "UserBranch"("userId", "branchId");
CREATE INDEX IF NOT EXISTS "UserBranch_userId_idx" ON "UserBranch"("userId");
CREATE INDEX IF NOT EXISTS "UserBranch_branchId_idx" ON "UserBranch"("branchId");

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint WHERE conname = 'UserBranch_userId_fkey'
    ) THEN
        ALTER TABLE "UserBranch"
        ADD CONSTRAINT "UserBranch_userId_fkey"
        FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint WHERE conname = 'UserBranch_branchId_fkey'
    ) THEN
        ALTER TABLE "UserBranch"
        ADD CONSTRAINT "UserBranch_branchId_fkey"
        FOREIGN KEY ("branchId") REFERENCES "Branch"("id") ON DELETE CASCADE ON UPDATE CASCADE;
    END IF;
END $$;

INSERT INTO "UserBranch" ("id", "userId", "branchId", "createdAt")
SELECT gen_random_uuid()::text, "id", "branchId", CURRENT_TIMESTAMP
FROM "User"
WHERE "branchId" IS NOT NULL
ON CONFLICT ("userId", "branchId") DO NOTHING;
