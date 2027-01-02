/**
 * Seeds one of each core ERP entity for a fresh/demo database.
 *
 * Prerequisites: schema already applied (db push / migrate).
 * Run: npx tsx src/scripts/seed-demo-data.ts
 *
 * Also ensures OWNER admin exists (same as superuser:seed).
 */
import bcrypt from "bcryptjs";
import {
    AgencyType,
    BranchAccessType,
    DebitCreditNoteSourceType,
    DebitCreditNoteType,
    JournalDirection,
    JournalGroupType,
    PaymentMode,
    PaymentType,
    ProductType,
    ProductUnit,
    SettlementType,
    TransactionDirection,
    TransactionPaymentType,
    VoucherType
} from "@prisma/client";
import { prisma } from "../config/db";
import { ProductService } from "../modules/product_master/product.service";
import { PurchaseService } from "../modules/purchase/purchase.service";
import { SalesService } from "../modules/sales/sales.service";
import { JournalService } from "../modules/journal/journal.service";
import { TransactionService } from "../modules/transaction/transac.service";
import { DebitCreditNoteService } from "../modules/debitCreditNote/debitCreditNote.service";
import { ManufacturingService } from "../modules/manufacturing/manufacturing.service";
import { BankService } from "../modules/bank/bank.service";

const ADMIN = {
    name: "AG Admin",
    email: "admin@ashtavinayaka.com",
    password: "AGERP@2026",
    phone: "9876543210"
};

const defaultPermissions = [
    { module: "USER", action: "WRITE", key: "USER:WRITE" },
    { module: "USER", action: "VIEW", key: "USER:VIEW" },
    { module: "ROLE", action: "WRITE", key: "ROLE:WRITE" },
    { module: "ROLE", action: "VIEW", key: "ROLE:VIEW" },
    { module: "BRANCH", action: "WRITE", key: "BRANCH:WRITE" },
    { module: "BRANCH", action: "VIEW", key: "BRANCH:VIEW" },
    { module: "AGENCY", action: "WRITE", key: "AGENCY:WRITE" },
    { module: "AGENCY", action: "VIEW", key: "AGENCY:VIEW" },
    { module: "PRODUCT", action: "WRITE", key: "PRODUCT:WRITE" },
    { module: "PRODUCT", action: "VIEW", key: "PRODUCT:VIEW" },
    { module: "PURCHASE", action: "WRITE", key: "PURCHASE:WRITE" },
    { module: "PURCHASE", action: "VIEW", key: "PURCHASE:VIEW" },
    { module: "PURCHASE", action: "APPROVE", key: "PURCHASE:APPROVE" },
    { module: "SALE", action: "WRITE", key: "SALE:WRITE" },
    { module: "SALE", action: "VIEW", key: "SALE:VIEW" },
    { module: "SALE", action: "APPROVE", key: "SALE:APPROVE" },
    { module: "TRANSACTION", action: "VIEW", key: "TRANSACTION:VIEW" },
    { module: "TRANSACTION", action: "WRITE", key: "TRANSACTION:WRITE" },
    { module: "TRANSACTION", action: "APPROVE", key: "TRANSACTION:APPROVE" },
    { module: "LEDGER", action: "VIEW", key: "LEDGER:VIEW" },
    { module: "LEDGER", action: "WRITE", key: "LEDGER:WRITE" },
    { module: "JOURNAL", action: "WRITE", key: "JOURNAL:WRITE" },
    { module: "JOURNAL", action: "VIEW", key: "JOURNAL:VIEW" },
    { module: "JOURNAL", action: "APPROVE", key: "JOURNAL:APPROVE" },
    { module: "ACCESS_LOG", action: "VIEW", key: "ACCESS_LOG:VIEW" },
    { module: "DRCR_NOTE", action: "WRITE", key: "DRCR_NOTE:WRITE" },
    { module: "DRCR_NOTE", action: "VIEW", key: "DRCR_NOTE:VIEW" },
    { module: "DRCR_NOTE", action: "APPROVE", key: "DRCR_NOTE:APPROVE" },
    { module: "OUTSTANDING_REPORT", action: "VIEW", key: "OUTSTANDING_REPORT:VIEW" },
    { module: "GSTR1", action: "VIEW", key: "GSTR1:VIEW" },
    { module: "DAY_BOOK", action: "VIEW", key: "DAY_BOOK:VIEW" },
    { module: "TRIAL_BALANCE", action: "VIEW", key: "TRIAL_BALANCE:VIEW" },
    { module: "GST_SUSPENSE_LOG", action: "VIEW", key: "GST_SUSPENSE_LOG:VIEW" },
    { module: "STOCK_INVENTORY", action: "VIEW", key: "STOCK_INVENTORY:VIEW" }
];

async function ensureAdmin() {
    for (const permission of defaultPermissions) {
        await prisma.permission.upsert({
            where: { key: permission.key },
            update: { module: permission.module, action: permission.action, isActive: true },
            create: { ...permission, isActive: true }
        });
    }

    const role = await prisma.role.upsert({
        where: { code: "OWNER" },
        update: { name: "Owner", isActive: true, isDefault: false },
        create: { name: "Owner", code: "OWNER", isActive: true, isDefault: false }
    });

    const permissions = await prisma.permission.findMany({ where: { isActive: true } });
    for (const permission of permissions) {
        const existing = await prisma.rolePermission.findFirst({
            where: { roleId: role.id, permissionId: permission.id }
        });
        if (!existing) {
            await prisma.rolePermission.create({
                data: { roleId: role.id, permissionId: permission.id }
            });
        }
    }

    const passwordHash = await bcrypt.hash(ADMIN.password, 10);
    let user = await prisma.user.findUnique({ where: { email: ADMIN.email } });
    if (!user) {
        user = await prisma.user.create({
            data: {
                name: ADMIN.name,
                email: ADMIN.email,
                password: passwordHash,
                phone: ADMIN.phone,
                branchAccessType: BranchAccessType.ALL,
                isActive: true,
                status: "ACTIVE"
            }
        });
    } else {
        user = await prisma.user.update({
            where: { id: user.id },
            data: {
                password: passwordHash,
                branchAccessType: BranchAccessType.ALL,
                isActive: true,
                status: "ACTIVE"
            }
        });
    }

    const userRole = await prisma.userRole.findFirst({
        where: { userId: user.id, roleId: role.id }
    });
    if (!userRole) {
        await prisma.userRole.create({ data: { userId: user.id, roleId: role.id } });
    }

    return user;
}

async function ensureBranch() {
    const code = "DEMO-MH";
    const existing = await prisma.branch.findFirst({
        where: { OR: [{ code }, { name: { equals: "Demo Maharashtra Branch", mode: "insensitive" } }] }
    });
    if (existing) return existing;

    return prisma.branch.create({
        data: {
            name: "Demo Maharashtra Branch",
            code,
            gstin: "27AAKCA0034H1Z0",
            stateCode: "27",
            addressLine1: "Survey No 222, Hedavali",
            city: "Khopoli",
            state: "Maharashtra",
            pinCode: "410203",
            email: "demo@ashtavinayaka.com",
            phnNumber: "9876543210",
            isActive: true
        }
    });
}

async function main() {
    console.log("Seeding demo data...");

    const actor = await ensureAdmin();
    console.log(`Admin: ${actor.email} / ${ADMIN.password}`);

    const branch = await ensureBranch();
    console.log(`Branch: ${branch.name} (${branch.code})`);

    // Bank account
    let bank = await prisma.bankAccount.findFirst({
        where: { branchId: branch.id, accountNumber: "123456789012" }
    });
    if (!bank) {
        const createdBank = await BankService.createBankAccount(actor, {
            branchId: branch.id,
            accountNumber: "123456789012",
            ifscCode: "HDFC0001234",
            bankName: "HDFC Bank",
            bankBranchName: "Khopoli"
        });
        bank = await prisma.bankAccount.findUnique({
            where: { id: createdBank.id }
        });
    }
    console.log(`Bank account: ${bank.bankName} ${bank.accountNumber}`);

    // Agency (BOTH = vendor + client)
    let agency = await prisma.agency.findFirst({
        where: { name: { equals: "Demo Trading Co", mode: "insensitive" } }
    });
    if (!agency) {
        agency = await prisma.agency.create({
            data: {
                name: "Demo Trading Co",
                type: AgencyType.BOTH,
                gstin: "27AABCD1234E1Z5",
                contactPerson: "Demo Contact",
                mobileNumber: "9876543211",
                email: "demo.agency@example.com",
                addressLine1: "Plot 1, MIDC",
                city: "Pune",
                state: "Maharashtra",
                stateCode: "27",
                pinCode: "411001",
                panNo: "AABCD1234E",
                isActive: true
            }
        });
        await prisma.agencyBranch.upsert({
            where: {
                agencyId_branchId: { agencyId: agency.id, branchId: branch.id }
            },
            update: {},
            create: { agencyId: agency.id, branchId: branch.id }
        }).catch(async () => {
            const link = await prisma.agencyBranch.findFirst({
                where: { agencyId: agency!.id, branchId: branch.id }
            });
            if (!link) {
                await prisma.agencyBranch.create({
                    data: { agencyId: agency!.id, branchId: branch.id }
                });
            }
        });
    }
    console.log(`Agency: ${agency.name}`);

    // Products — 2 purchased, 2 manufactured
    const makeProduct = async (payload: {
        name: string;
        productType: ProductType;
        category: string;
    }) => {
        const existing = await prisma.product.findFirst({
            where: { name: { equals: payload.name, mode: "insensitive" } }
        });
        if (existing) return existing;
        return ProductService.createProduct(actor, {
            name: payload.name,
            category: payload.category,
            productType: payload.productType,
            baseUnit: ProductUnit.KG,
            operationalUnit: ProductUnit.KG,
            density: 0.85,
            applicableGST: 18,
            hsnNo: "271019",
            sellPricePerUnit: 100,
            branchIds: [branch.id]
        });
    };

    const purchasedA = await makeProduct({
        name: "Demo Base Oil A",
        productType: ProductType.PURCHASED,
        category: "Raw Material"
    });
    const purchasedB = await makeProduct({
        name: "Demo Base Oil B",
        productType: ProductType.PURCHASED,
        category: "Raw Material"
    });
    const manufacturedA = await makeProduct({
        name: "Demo Blend Grade A",
        productType: ProductType.MANUFACTURED,
        category: "Finished Goods"
    });
    const manufacturedB = await makeProduct({
        name: "Demo Blend Grade B",
        productType: ProductType.MANUFACTURED,
        category: "Finished Goods"
    });
    console.log("Products: 2 purchased + 2 manufactured");

    // Purchase invoice (creates stock batches on approve)
    let purchase = await prisma.purchase.findFirst({
        where: { branchId: branch.id, invoiceNo: "DEMO-PUR-001" }
    });
    if (!purchase) {
        purchase = await PurchaseService.createPurchase(actor, {
            agencyId: agency.id,
            branchId: branch.id,
            invoiceNo: "DEMO-PUR-001",
            invoiceDate: new Date().toISOString(),
            voucherType: VoucherType.PURCHASE,
            remarks: "Demo purchase invoice",
            items: [
                {
                    productId: purchasedA.id,
                    batchNo: "BATCH-A-001",
                    quantity: 1000,
                    unit: ProductUnit.KG,
                    purchasePrice: 80
                },
                {
                    productId: purchasedB.id,
                    batchNo: "BATCH-B-001",
                    quantity: 1000,
                    unit: ProductUnit.KG,
                    purchasePrice: 75
                }
            ]
        });
        await PurchaseService.approvePurchase(actor, purchase.id);
        console.log(`Purchase approved: ${purchase.invoiceNo}`);
    } else {
        console.log(`Purchase exists: ${purchase.invoiceNo}`);
    }

    const batchA = await prisma.inventoryBatch.findFirst({
        where: { branchId: branch.id, productId: purchasedA.id, batchNo: "BATCH-A-001" }
    });
    const batchB = await prisma.inventoryBatch.findFirst({
        where: { branchId: branch.id, productId: purchasedB.id, batchNo: "BATCH-B-001" }
    });
    if (!batchA || !batchB) {
        throw new Error("Purchase batches missing after approve — cannot continue seed.");
    }

    // Sale invoice (consumes purchased stock)
    let sale = await prisma.sale.findFirst({
        where: { branchId: branch.id, invoiceNo: "DEMO-SAL-001" }
    });
    if (!sale) {
        sale = await SalesService.createSale(actor, {
            agencyId: agency.id,
            branchId: branch.id,
            invoiceNo: "DEMO-SAL-001",
            invoiceDate: new Date().toISOString(),
            remarks: "Demo sale invoice",
            bankAccountId: bank.id,
            items: [
                {
                    productId: purchasedA.id,
                    batchId: batchA.id,
                    quantity: 100,
                    unit: ProductUnit.KG,
                    unitPrice: 120
                }
            ]
        });
        await SalesService.approveSale(actor, sale.id);
        console.log(`Sale approved: ${sale.invoiceNo}`);
    } else {
        console.log(`Sale exists: ${sale.invoiceNo}`);
    }

    // Group (journal head) + Secondary (TDS/TCS) + Ledgers (categories)
    let primaryGroup = await prisma.journalHead.findFirst({
        where: { name: { equals: "Demo Duties & Taxes", mode: "insensitive" }, headType: "PARENT" }
    });
    if (!primaryGroup) {
        primaryGroup = await JournalService.createJournalHead(actor, {
            name: "Demo Duties & Taxes",
            headType: "PARENT",
            groupType: JournalGroupType.LIABILITY
        });
    }

    let tdsSubhead = await prisma.journalHead.findFirst({
        where: { name: { equals: "TDS on Purchase", mode: "insensitive" } }
    });
    if (!tdsSubhead) {
        tdsSubhead = await JournalService.createJournalHead(actor, {
            name: "TDS on Purchase",
            headType: "SUBHEAD",
            parentId: primaryGroup.id
        });
    }

    let tcsSubhead = await prisma.journalHead.findFirst({
        where: { name: { equals: "TCS on Sale", mode: "insensitive" } }
    });
    if (!tcsSubhead) {
        tcsSubhead = await JournalService.createJournalHead(actor, {
            name: "TCS on Sale",
            headType: "SUBHEAD",
            parentId: primaryGroup.id
        });
    }

    let tdsCategory = await prisma.journalCategory.findFirst({
        where: { name: { equals: "TDS 0.1%", mode: "insensitive" } }
    });
    if (!tdsCategory) {
        tdsCategory = await JournalService.createJournalCategory(actor, {
            name: "TDS 0.1%",
            journalHeadId: tdsSubhead.id,
            isTdsApplicable: true
        });
    }

    let tcsCategory = await prisma.journalCategory.findFirst({
        where: { name: { equals: "TCS 0.1%", mode: "insensitive" } }
    });
    if (!tcsCategory) {
        tcsCategory = await JournalService.createJournalCategory(actor, {
            name: "TCS 0.1%",
            journalHeadId: tcsSubhead.id,
            isTcsApplicable: true
        });
    }

    let demoCategory = await prisma.journalCategory.findFirst({
        where: { name: { equals: "Demo Expense Ledger", mode: "insensitive" } }
    });
    if (!demoCategory) {
        demoCategory = await JournalService.createJournalCategory(actor, {
            name: "Demo Expense Ledger",
            journalHeadId: primaryGroup.id
        });
    }
    console.log("Groups + TDS/TCS subheads + ledgers (categories) ready");

    // Manual journal
    let journal = await prisma.journal.findFirst({
        where: { branchId: branch.id, remarks: "Demo journal entry" }
    });
    if (!journal) {
        journal = await JournalService.createJournal(actor, {
            branchId: branch.id,
            agencyId: agency.id,
            journalHeadId: primaryGroup.id,
            categoryId: demoCategory.id,
            direction: JournalDirection.OUTWARD,
            amount: 5000,
            paymentMode: PaymentMode.OFFLINE,
            paymentThrough: PaymentType.CASH,
            remarks: "Demo journal entry",
            journalDate: new Date()
        });
        console.log(`Journal created: ${journal.id}`);
    } else {
        console.log(`Journal exists: ${journal.id}`);
    }

    // Transaction (payment against purchase)
    let txn = await prisma.transaction.findFirst({
        where: { branchId: branch.id, importKey: "DEMO-TXN-001" }
    });
    if (!txn) {
        // Suspense avoids outstanding-balance checks on a freshly seeded DB.
        txn = await TransactionService.createTransaction(actor, {
            direction: TransactionDirection.OUTWARD,
            branchId: branch.id,
            agencyId: agency.id,
            amount: 10000,
            settlementType: SettlementType.LUMPSUM,
            suspense: true,
            paymentMode: PaymentMode.OFFLINE,
            paymentType: TransactionPaymentType.NORMAL,
            paymentThrough: PaymentType.BANK_DEPOSIT,
            bankAccountId: bank.id,
            transactionRefNo: "DEMO-REF-001",
            importKey: "DEMO-TXN-001",
            remarks: "Demo lump-sum payment to vendor"
        });
        console.log(`Transaction created: ${txn.transactionNo || txn.id}`);
    } else {
        console.log(`Transaction exists: ${txn.id}`);
    }

    // Credit note against sale
    let note = await prisma.debitCreditNote.findFirst({
        where: { branchId: branch.id, noteNo: "DEMO-CN-001" }
    });
    if (!note) {
        note = await DebitCreditNoteService.createNote(actor, {
            type: DebitCreditNoteType.CREDIT_NOTE,
            sourceType: DebitCreditNoteSourceType.SALE,
            agencyId: agency.id,
            branchId: branch.id,
            saleId: sale.id,
            noteNo: "DEMO-CN-001",
            narration: "Demo credit note",
            taxableAmount: 1000,
            gstPercent: 18,
            particulars: [{ description: "Rate difference", amount: 1000 }]
        });
        console.log(`Credit note created: ${note.noteNo}`);
    } else {
        console.log(`Credit note exists: ${note.noteNo}`);
    }

    // One blending manufacture (uses remaining purchased stock)
    let manufacture = await prisma.productManufacture.findFirst({
        where: { branchId: branch.id, remarks: "Demo blend" }
    });
    if (!manufacture && batchA && batchB) {
        // Refresh batch quantities after sale
        const freshA = await prisma.inventoryBatch.findUnique({ where: { id: batchA.id } });
        const freshB = await prisma.inventoryBatch.findUnique({ where: { id: batchB.id } });
        if (freshA && freshB) {
            manufacture = await ManufacturingService.createManufacture(actor, {
                branchId: branch.id,
                outputProductId: manufacturedA.id,
                outputQuantity: 200,
                outputUnit: ProductUnit.KG,
                overheadCost: 500,
                remarks: "Demo blend",
                items: [
                    {
                        productId: purchasedA.id,
                        batchId: freshA.id,
                        quantity: 120,
                        unit: ProductUnit.KG,
                        density: 0.85
                    },
                    {
                        productId: purchasedB.id,
                        batchId: freshB.id,
                        quantity: 80,
                        unit: ProductUnit.KG,
                        density: 0.85
                    }
                ]
            });
            console.log(`Blending manufacture draft: ${manufacture.id}`);
        }
    } else if (manufacture) {
        console.log(`Manufacture exists: ${manufacture.id}`);
    }

    // Purchase order (one)
    let po = await prisma.purchaseOrder.findFirst({
        where: { branchId: branch.id, poNo: { contains: "DEMO" } }
    });
    if (!po) {
        po = await prisma.purchaseOrder.create({
            data: {
                poNo: `DEMO-PO-${Date.now().toString().slice(-6)}`,
                agencyId: agency.id,
                branchId: branch.id,
                subtotalAmount: 10000,
                remarks: "Demo purchase order",
                createdById: actor.id,
                    items: {
                    create: [
                        {
                            productId: purchasedA.id,
                            quantity: 100,
                            unit: ProductUnit.KG,
                            purchasePrice: 80,
                            totalAmount: 8000
                        }
                    ]
                }
            }
        });
        console.log(`Purchase order: ${po.poNo}`);
    }

    console.log("\nDemo seed complete.");
    console.log("Login:", ADMIN.email, "/", ADMIN.password);
    console.log("Branch:", branch.name);
}

main()
    .catch((error) => {
        console.error("Demo seed failed:", error);
        process.exitCode = 1;
    })
    .finally(async () => {
        await prisma.$disconnect();
    });
