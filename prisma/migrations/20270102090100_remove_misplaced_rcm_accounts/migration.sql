-- The RCM accounts belong under Current Liabilities > Duties & Taxes > GST > RCM.
-- A second, empty copy existed under Current Liabilities > RCM and under Indirect Expense.
-- Each row is removed only while nothing has been posted to it or refers to it.
-- Everything is matched by name and position, so this does nothing on a clean database.
-- One DO block, so it is applied completely or not at all.
DO $$
BEGIN
-- 1. Categories that point to a misplaced head.
DELETE FROM "JournalCategory" c
USING "JournalHead" h
LEFT JOIN "JournalHead" p ON p."id" = h."parentId"
LEFT JOIN "JournalHead" g ON g."id" = p."parentId"
WHERE c."journalHeadId" = h."id"
  AND h."name" ~ '^(INPUT|OUTPUT) RCM (CGST|SGST|IGST)$'
  AND c."name" ~ '^(INPUT|OUTPUT) RCM (CGST|SGST|IGST)$'
  AND p."name" = 'RCM' AND g."name" = 'Current Liabilities'
  AND NOT EXISTS (SELECT 1 FROM "Journal" j WHERE c."id" IN (j."categoryId", j."tdsCategoryId", j."tcsCategoryId") OR j."categoryPath"::text LIKE '%' || c."id" || '%')
  AND NOT EXISTS (SELECT 1 FROM "DebitCreditNote" d WHERE d."categoryPath" LIKE '%' || c."id" || '%')
  AND NOT EXISTS (SELECT 1 FROM "Purchase" x WHERE c."id" IN (x."tdsCategoryId", x."tcsCategoryId"))
  AND NOT EXISTS (SELECT 1 FROM "Sale" x WHERE c."id" IN (x."tdsCategoryId", x."tcsCategoryId"));

-- 2. Misplaced heads and ledgers.
CREATE TEMP TABLE "_rcm_old" AS
SELECT h."id" AS head_id, h."ledgerId" AS ledger_id, l."groupId" AS group_id, 1 AS depth
FROM "JournalHead" h
JOIN "JournalHead" p ON p."id" = h."parentId"
JOIN "JournalHead" g ON g."id" = p."parentId"
JOIN "Ledger" l ON l."id" = h."ledgerId"
WHERE h."name" ~ '^(INPUT|OUTPUT) RCM (CGST|SGST|IGST)$' AND p."name" = 'RCM' AND g."name" = 'Current Liabilities'
UNION ALL
SELECT h."id", h."ledgerId", l."groupId", 2
FROM "JournalHead" h
JOIN "JournalHead" p ON p."id" = h."parentId"
JOIN "Ledger" l ON l."id" = h."ledgerId"
WHERE h."name" = 'RCM' AND p."name" = 'Current Liabilities';

INSERT INTO "_rcm_old"
SELECT NULL, l."id", NULL, 3
FROM "Ledger" l
JOIN "LedgerGroup" g ON g."id" = l."groupId"
WHERE l."code" ~ '^(INPUT|OUTPUT)_RCM_(CGST|SGST|IGST)_INDIRECT_EXPENSE_GLOBAL$'
  AND NOT EXISTS (SELECT 1 FROM "JournalHead" h WHERE h."ledgerId" = l."id");

DELETE FROM "JournalHead" h USING "_rcm_old" o
WHERE h."id" = o.head_id AND o.depth = 1
  AND NOT EXISTS (SELECT 1 FROM "Journal" j WHERE j."journalHeadId" = h."id" OR j."categoryPath"::text LIKE '%' || h."id" || '%')
  AND NOT EXISTS (SELECT 1 FROM "JournalCategory" c WHERE c."journalHeadId" = h."id")
  AND NOT EXISTS (SELECT 1 FROM "LedgerEntry" e WHERE e."ledgerId" = h."ledgerId");

DELETE FROM "JournalHead" h USING "_rcm_old" o
WHERE h."id" = o.head_id AND o.depth = 2
  AND NOT EXISTS (SELECT 1 FROM "JournalHead" k WHERE k."parentId" = h."id")
  AND NOT EXISTS (SELECT 1 FROM "Journal" j WHERE j."journalHeadId" = h."id" OR j."categoryPath"::text LIKE '%' || h."id" || '%')
  AND NOT EXISTS (SELECT 1 FROM "JournalCategory" c WHERE c."journalHeadId" = h."id")
  AND NOT EXISTS (SELECT 1 FROM "LedgerEntry" e WHERE e."ledgerId" = h."ledgerId");

DELETE FROM "Ledger" l USING "_rcm_old" o
WHERE l."id" = o.ledger_id
  AND l."openingBalance" = 0 AND l."openingDebit" = 0 AND l."openingCredit" = 0
  AND NOT EXISTS (SELECT 1 FROM "JournalHead" h WHERE h."ledgerId" = l."id")
  AND NOT EXISTS (SELECT 1 FROM "LedgerEntry" e WHERE e."ledgerId" = l."id")
  AND NOT EXISTS (SELECT 1 FROM "PurchaseOrderItem" x WHERE x."ledgerId" = l."id")
  AND NOT EXISTS (SELECT 1 FROM "SalesOrderItem" x WHERE x."ledgerId" = l."id")
  AND NOT EXISTS (SELECT 1 FROM "PurchaseItem" x WHERE x."ledgerId" = l."id")
  AND NOT EXISTS (SELECT 1 FROM "SalesItem" x WHERE x."ledgerId" = l."id");

-- 3. The groups those ledgers were in, children first.
DELETE FROM "LedgerGroup" g USING "_rcm_old" o
WHERE g."id" = o.group_id AND o.depth = 1
  AND g."name" ~ '^(INPUT|OUTPUT) RCM (CGST|SGST|IGST)$'
  AND NOT EXISTS (SELECT 1 FROM "Ledger" l WHERE l."groupId" = g."id")
  AND NOT EXISTS (SELECT 1 FROM "LedgerGroup" k WHERE k."parentId" = g."id")
  AND NOT EXISTS (SELECT 1 FROM "PurchaseOrderItem" x WHERE g."id" IN (x."ledgerGroupId", x."ledgerSubGroupId"))
  AND NOT EXISTS (SELECT 1 FROM "SalesOrderItem" x WHERE g."id" IN (x."ledgerGroupId", x."ledgerSubGroupId"));

DELETE FROM "LedgerGroup" g USING "_rcm_old" o
WHERE g."id" = o.group_id AND o.depth = 2
  AND g."name" = 'RCM'
  AND NOT EXISTS (SELECT 1 FROM "Ledger" l WHERE l."groupId" = g."id")
  AND NOT EXISTS (SELECT 1 FROM "LedgerGroup" k WHERE k."parentId" = g."id")
  AND NOT EXISTS (SELECT 1 FROM "PurchaseOrderItem" x WHERE g."id" IN (x."ledgerGroupId", x."ledgerSubGroupId"))
  AND NOT EXISTS (SELECT 1 FROM "SalesOrderItem" x WHERE g."id" IN (x."ledgerGroupId", x."ledgerSubGroupId"));

DROP TABLE "_rcm_old";
END $$;
