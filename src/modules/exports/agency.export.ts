import { formatISTDateOnly } from "../../core/utils/loc.utils";
import { ExportColumn } from "../../core/utils/export.service";
import { money, MONEY_FMT } from "./export-meta";

export const agencyExportColumns: ExportColumn<any>[] = [
    { header: "Agency Name", key: "agencyName", width: 35 },
    { header: "Type", key: "type", width: 15 },
    { header: "GSTIN", key: "gstin", width: 22 },
    { header: "Contact Person", key: "contactPerson", width: 22 },
    { header: "Mobile Number", key: "mobileNumber", width: 16 },
    { header: "Email", key: "email", width: 28 },
    { header: "City", key: "city", width: 16 },
    { header: "State", key: "state", width: 16 },
    { header: "Branch Name", key: "branchName", width: 28 },
    { header: "Branch Code", key: "branchCode", width: 14 },
    { header: "Opening Balance", value: (row) => money(row.openingBalance), width: 16, numFmt: MONEY_FMT },
    { header: "Status", value: (row) => (row.isActive ? "Active" : "Inactive"), width: 12 },
    { header: "Created On", value: (row) => (row.createdAt ? formatISTDateOnly(row.createdAt) : "-"), width: 16 },
];
