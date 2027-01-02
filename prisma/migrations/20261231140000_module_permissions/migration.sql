-- One permission set per module. Additive: nothing is removed from any role.
INSERT INTO "Permission" ("id", "module", "action", "key", "isActive", "createdAt", "updatedAt")
SELECT gen_random_uuid()::text, m, a, m || ':' || a, true, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
FROM (VALUES
    ('DASHBOARD', 'VIEW'),
    ('DATA_IMPORT', 'VIEW'),
    ('BRANCH', 'VIEW'),
    ('BRANCH', 'WRITE'),
    ('USER', 'VIEW'),
    ('USER', 'WRITE'),
    ('ROLE', 'VIEW'),
    ('ROLE', 'WRITE'),
    ('AGENCY', 'VIEW'),
    ('AGENCY', 'WRITE'),
    ('PRODUCT', 'VIEW'),
    ('PRODUCT', 'WRITE'),
    ('INVENTORY', 'VIEW'),
    ('BLENDING', 'VIEW'),
    ('BLENDING', 'WRITE'),
    ('BLENDING', 'APPROVE'),
    ('DISTILLATION', 'VIEW'),
    ('DISTILLATION', 'WRITE'),
    ('DISTILLATION', 'APPROVE'),
    ('PURCHASE_ORDER', 'VIEW'),
    ('PURCHASE_ORDER', 'WRITE'),
    ('PURCHASE_ORDER', 'APPROVE'),
    ('SALES_ORDER', 'VIEW'),
    ('SALES_ORDER', 'WRITE'),
    ('SALES_ORDER', 'APPROVE'),
    ('PURCHASE', 'VIEW'),
    ('PURCHASE', 'WRITE'),
    ('PURCHASE', 'APPROVE'),
    ('SALE', 'VIEW'),
    ('SALE', 'WRITE'),
    ('SALE', 'APPROVE'),
    ('DRCR_NOTE', 'VIEW'),
    ('DRCR_NOTE', 'WRITE'),
    ('DRCR_NOTE', 'APPROVE'),
    ('TRANSACTION', 'VIEW'),
    ('TRANSACTION', 'WRITE'),
    ('TRANSACTION', 'APPROVE'),
    ('ADVANCE', 'VIEW'),
    ('ADVANCE', 'WRITE'),
    ('ACCOUNT_GROUP', 'VIEW'),
    ('ACCOUNT_GROUP', 'WRITE'),
    ('LEDGER_CREATION', 'VIEW'),
    ('LEDGER_CREATION', 'WRITE'),
    ('PRODUCT_LEDGER', 'VIEW'),
    ('LEDGER', 'VIEW'),
    ('LEDGER', 'WRITE'),
    ('JOURNAL', 'VIEW'),
    ('JOURNAL', 'WRITE'),
    ('JOURNAL', 'APPROVE'),
    ('ACCESS_LOG', 'VIEW'),
    ('OUTSTANDING_REPORT', 'VIEW'),
    ('BALANCE_SHEET', 'VIEW'),
    ('PROFIT_AND_LOSS', 'VIEW'),
    ('DAY_BOOK', 'VIEW'),
    ('GSTR1', 'VIEW'),
    ('GST_SUSPENSE_LOG', 'VIEW'),
    ('GST_LEDGER', 'VIEW'),
    ('STOCK_INVENTORY', 'VIEW'),
    ('TRIAL_BALANCE', 'VIEW'),
    ('SETTINGS', 'VIEW'),
    ('SETTINGS', 'WRITE')
) AS p(m, a)
ON CONFLICT ("key") DO NOTHING;

-- Modules that used to share a permission: roles keep what they could already do.
INSERT INTO "RolePermission" ("id", "roleId", "permissionId", "createdAt")
SELECT gen_random_uuid()::text, rp."roleId", new_p."id", CURRENT_TIMESTAMP
FROM (VALUES
    ('PRODUCT:VIEW', 'BLENDING:VIEW'),
    ('PRODUCT:VIEW', 'DISTILLATION:VIEW'),
    ('PRODUCT:VIEW', 'INVENTORY:VIEW'),
    ('PRODUCT:WRITE', 'BLENDING:WRITE'),
    ('PRODUCT:WRITE', 'BLENDING:APPROVE'),
    ('PRODUCT:WRITE', 'DISTILLATION:WRITE'),
    ('PRODUCT:WRITE', 'DISTILLATION:APPROVE'),
    ('PURCHASE:VIEW', 'PURCHASE_ORDER:VIEW'),
    ('SALE:VIEW', 'SALES_ORDER:VIEW'),
    ('PURCHASE:WRITE', 'PURCHASE_ORDER:WRITE'),
    ('SALE:WRITE', 'SALES_ORDER:WRITE'),
    ('PURCHASE:APPROVE', 'PURCHASE_ORDER:APPROVE'),
    ('SALE:APPROVE', 'SALES_ORDER:APPROVE'),
    ('TRANSACTION:VIEW', 'ADVANCE:VIEW'),
    ('TRANSACTION:WRITE', 'ADVANCE:WRITE'),
    ('JOURNAL:VIEW', 'ACCOUNT_GROUP:VIEW'),
    ('JOURNAL:VIEW', 'LEDGER_CREATION:VIEW'),
    ('JOURNAL:WRITE', 'ACCOUNT_GROUP:WRITE'),
    ('JOURNAL:WRITE', 'LEDGER_CREATION:WRITE'),
    ('LEDGER:VIEW', 'PRODUCT_LEDGER:VIEW'),
    ('LEDGER:VIEW', 'GST_LEDGER:VIEW'),
    ('TRIAL_BALANCE:VIEW', 'BALANCE_SHEET:VIEW'),
    ('TRIAL_BALANCE:VIEW', 'PROFIT_AND_LOSS:VIEW')
) AS inherit(old_key, new_key)
JOIN "Permission" old_p ON old_p."key" = inherit.old_key
JOIN "Permission" new_p ON new_p."key" = inherit.new_key
JOIN "RolePermission" rp ON rp."permissionId" = old_p."id"
ON CONFLICT ("roleId", "permissionId") DO NOTHING;

-- The owner role always holds every permission.
INSERT INTO "RolePermission" ("id", "roleId", "permissionId", "createdAt")
SELECT gen_random_uuid()::text, r."id", p."id", CURRENT_TIMESTAMP
FROM "Role" r CROSS JOIN "Permission" p
WHERE r."code" = 'OWNER'
ON CONFLICT ("roleId", "permissionId") DO NOTHING;
