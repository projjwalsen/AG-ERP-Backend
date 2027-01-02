import { Router } from "express";
import authRoute from "../modules/auth/auth.routes";
import userRoute from "../modules/user/user.routes";
import rbacRoute from "../modules/rbac/rbac.routes";
import branchRoute from "../modules/branch/branch.routes";
import agencyRoute from "../modules/agency/agency.routes";
import metaRoute from "../modules/meta/meta.routes";
import productRoute from "../modules/product_master/product.routes";
import unitRoute from "../modules/unit/unit.routes";
import inventoryRoute from "../modules/inventory/inventory.routes";
import salesRoute from "../modules/sales/sales.routes";
import purchaseRoute from "../modules/purchase/purchase.routes";
import transactionRoute from "../modules/transaction/transac.routes";
import settingRoute from "../modules/settings/setting.routes";
import productLedgerRoute from "../modules/accounting/productLedger/productLedger.routes";
import financialLedgerRoute from "../modules/accounting/ledger/ledger.routes";
import reportingRoute from "../modules/reports/reporting.routes";
import srv1TrialBalanceRoute from "../modules/reports/trial-balance.routes";
import srv1FinancialStatementsRoute from "../modules/reports/financial-statements.routes";
import srv1APARRoute from "../modules/reports/ap-ar.routes";
import srv1GSTR1Route from "../modules/reports/gstr1.routes";
import dashboardRoute from "../modules/dashboard/kpi.routes";
import importRoute from "../modules/import/import.routes";
import bankRoute from "../modules/bank/bank.routes";
import journalRoute from "../modules/journal/journal.routes";
import accessLogRoute from "../modules/accessLog/accessLog.routes";
import manufacturingRoute from "../modules/manufacturing/manufacturing.routes";
import debitCreditNoteRoute from "../modules/debitCreditNote/debitCreditNote.routes";
import poRoute from "../modules/PurchOrder/po.routes";
import soRoute from "../modules/SalesOrder/so.routes";
import internalSyncRoute from "../modules/internalSync/internalSync.routes";
import { guardBranchParams } from "../core/middleware/branchAccess";

const router = Router();

[
    userRoute,
    rbacRoute,
    branchRoute,
    agencyRoute,
    productRoute,
    inventoryRoute,
    salesRoute,
    purchaseRoute,
    transactionRoute,
    settingRoute,
    productLedgerRoute,
    financialLedgerRoute,
    reportingRoute,
    srv1TrialBalanceRoute,
    srv1FinancialStatementsRoute,
    srv1APARRoute,
    srv1GSTR1Route,
    dashboardRoute,
    importRoute,
    bankRoute,
    journalRoute,
    accessLogRoute,
    manufacturingRoute,
    debitCreditNoteRoute,
    poRoute,
    soRoute,
].forEach(guardBranchParams);

router.use("/auth", authRoute);
router.use("/users", userRoute);
router.use("/meta", metaRoute);
router.use("/rbac", rbacRoute);
router.use("/branches", branchRoute);
router.use("/agencies", agencyRoute);
router.use("/bank", bankRoute);
router.use("/products", productRoute);
router.use("/units", unitRoute);
router.use("/inventory", inventoryRoute);
router.use("/sales", salesRoute);
router.use("/purchases", purchaseRoute);
router.use("/settings", settingRoute);
router.use("/transactions", transactionRoute);
router.use("/product-ledger", productLedgerRoute);
router.use("/ledgers", financialLedgerRoute);
router.use("/reports", reportingRoute);
router.use("/reports/srv1-trial-balance", srv1TrialBalanceRoute);
router.use("/reports", srv1FinancialStatementsRoute);
router.use("/reports/srv1-ap-ar", srv1APARRoute);
router.use("/reports/srv1-gstr1", srv1GSTR1Route);
router.use("/dashboard", dashboardRoute);
router.use("/migration", importRoute);
router.use("/journal", journalRoute);
router.use("/access-logs", accessLogRoute);
router.use("/manufacturing", manufacturingRoute);
router.use("/debit-credit-notes", debitCreditNoteRoute);
router.use("/purchase-orders", poRoute);
router.use("/sales-orders", soRoute);
router.use("/internal-sync", internalSyncRoute);


export default router;
