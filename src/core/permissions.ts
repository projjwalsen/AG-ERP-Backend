/**
 * Every module that can be granted in Access Control. Keep the keys in step with
 * erp/lib/modules.ts, which holds the labels and the page each module opens.
 */
export const MODULE_ACTIONS: Record<string, string[]> = {
    DASHBOARD: ["VIEW"],
    DATA_IMPORT: ["VIEW"],
    BRANCH: ["VIEW", "WRITE"],
    USER: ["VIEW", "WRITE"],
    ROLE: ["VIEW", "WRITE"],
    AGENCY: ["VIEW", "WRITE"],
    PRODUCT: ["VIEW", "WRITE"],
    INVENTORY: ["VIEW"],
    BLENDING: ["VIEW", "WRITE", "APPROVE"],
    DISTILLATION: ["VIEW", "WRITE", "APPROVE"],
    PURCHASE_ORDER: ["VIEW", "WRITE", "APPROVE"],
    SALES_ORDER: ["VIEW", "WRITE", "APPROVE"],
    PURCHASE: ["VIEW", "WRITE", "APPROVE"],
    SALE: ["VIEW", "WRITE", "APPROVE"],
    DRCR_NOTE: ["VIEW", "WRITE", "APPROVE"],
    TRANSACTION: ["VIEW", "WRITE", "APPROVE"],
    ADVANCE: ["VIEW", "WRITE"],
    ACCOUNT_GROUP: ["VIEW", "WRITE"],
    LEDGER_CREATION: ["VIEW", "WRITE"],
    PRODUCT_LEDGER: ["VIEW"],
    LEDGER: ["VIEW", "WRITE"],
    JOURNAL: ["VIEW", "WRITE", "APPROVE"],
    ACCESS_LOG: ["VIEW"],
    OUTSTANDING_REPORT: ["VIEW"],
    BALANCE_SHEET: ["VIEW"],
    PROFIT_AND_LOSS: ["VIEW"],
    DAY_BOOK: ["VIEW"],
    GSTR1: ["VIEW"],
    GST_SUSPENSE_LOG: ["VIEW"],
    GST_LEDGER: ["VIEW"],
    STOCK_INVENTORY: ["VIEW"],
    TRIAL_BALANCE: ["VIEW"],
    SETTINGS: ["VIEW", "WRITE"],
};

export const ALL_PERMISSIONS = Object.entries(MODULE_ACTIONS).flatMap(([module, actions]) =>
    actions.map((action) => ({ module, action, key: `${module}:${action}` }))
);

/**
 * Modules whose forms and filters need another module's list, for example the
 * product dropdown on a sale. They may read the list without owning the module.
 */
export const LOOKUP_MODULES = {
    branches: ["BRANCH", "USER", "DRCR_NOTE"],
    agencies: [
        "AGENCY", "PURCHASE", "SALE", "PURCHASE_ORDER", "SALES_ORDER",
        "TRANSACTION", "ADVANCE", "DRCR_NOTE",
    ],
    products: [
        "PRODUCT", "INVENTORY", "BLENDING", "DISTILLATION", "PURCHASE", "SALE",
        "PURCHASE_ORDER", "SALES_ORDER", "STOCK_INVENTORY",
    ],
    batches: ["INVENTORY", "SALE", "BLENDING", "DISTILLATION"],
    bankAccounts: ["BRANCH", "TRANSACTION", "ADVANCE", "PURCHASE", "SALE", "DAY_BOOK"],
    ledgerAccounts: ["LEDGER_CREATION", "ACCOUNT_GROUP", "JOURNAL"],
    taxLedgers: ["LEDGER_CREATION", "ACCOUNT_GROUP", "JOURNAL", "PURCHASE", "SALE"],
    expenseLedgers: ["LEDGER_CREATION", "JOURNAL", "BLENDING", "DISTILLATION"],
};
