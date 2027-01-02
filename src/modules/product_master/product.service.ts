import { ProductType, ProductUnit, ProductUsage } from "@prisma/client";
import { ApiError } from "../../core/middleware/errorHandler";
import { prisma } from "../../config/db";
import { assertPositiveDensity, convertKGToLTR } from "../../core/utils/density.utils";
import { ProductLedgerService } from "../accounting/productLedger/productLedger.service";
import {
    assignProductToBranches,
    productBranchInclude,
    readBranchIds,
    replaceProductBranches,
    requireActiveBranches,
} from "../branch/master-branch";

type CreateProductPayload = {
    name: string;
    category: string;
    productType?: ProductType;
    usageType?: ProductUsage;
    description?: string;
    disclaimer?: string;

    hsnNo?: string;
    applicableGST?: number;
    baseUnit: ProductUnit;
    density?: number;

    operationalUnit: ProductUnit;
    minimumStockKG?: number;
    openingStockKG?: number;

    sellPricePerUnit: number;
    branchIds?: string[];
    branches?: Array<string | { branchId: string }>;
    branchId?: string;
}

type UpdateProductPayload = Partial<CreateProductPayload>;

const HSN_REGEX = /^(\d{4}|\d{6}|\d{8})$/;

const assertApplicableGst = (value: unknown) => {
    if (value === undefined || value === null || value === "") return;
    const gst = Number(value);
    if (!Number.isFinite(gst) || gst < 0) {
        throw new ApiError("GST % cannot be negative", 400);
    }
};

export class ProductService {

    static async createProduct(
        actor: any,
        payload: CreateProductPayload
    ) {
        if(!actor?.id){
            throw new ApiError(
                "Unauthorized",
                401
            )
        }
        if(!payload.name || !payload.category || !payload.baseUnit){
            throw new ApiError(
                "Missing required fields: name, category, baseUnit",
                400
            )
        }
        const densityInput = payload.density as number | string | null | undefined;
        const density = densityInput == null || String(densityInput).trim() === ""
            ? 1
            : assertPositiveDensity(densityInput);
        const gstInput = payload.applicableGST as number | string | null | undefined;
        const applicableGST = gstInput == null || String(gstInput).trim() === ""
            ? 18
            : Number(gstInput);
        const normalizedPrice = Number(payload.sellPricePerUnit);
        let sellPriceLTR: number | null = null;

        if (
            density &&
            (payload.baseUnit === ProductUnit.KG || payload.baseUnit === ProductUnit.MT)
        ) {
            const pricePerKG =
                payload.baseUnit === ProductUnit.MT
                    ? normalizedPrice / 1000
                    : normalizedPrice;

            sellPriceLTR =
                Number(
                    (
                        pricePerKG *
                        density
                    ).toFixed(2)
                );
        }
        /**
         * If operational unit is LTR
         * density becomes mandatory
         */
        if (
            ((payload.baseUnit || ProductUnit.KG) === ProductUnit.KG ||
                (payload.baseUnit || ProductUnit.KG) === ProductUnit.MT) &&
            (payload.operationalUnit || "LTR") === "LTR" &&
                !density
        ) {
            throw new ApiError(
                "Density is required for KG to LTR conversion products",
                400
            );
        }

        if (payload.hsnNo && !HSN_REGEX.test(payload.hsnNo)) {
            throw new ApiError(
                "HSN number must be 4, 6, or 8 digits",
                400
            );
        }
        assertApplicableGst(applicableGST);
        /**
         * Delta --> Preview LTR
         */
        const previewLTR = convertKGToLTR(1000, density);

        const productType = payload.productType || ProductType.PURCHASED;
        const usageType = payload.usageType === ProductUsage.WASTAGE
            ? ProductUsage.WASTAGE
            : ProductUsage.NORMAL;

        const branchIds = readBranchIds(payload);
        await requireActiveBranches(prisma, branchIds);

        const product = await prisma.$transaction(async tx => {
            const product = await tx.product.create({
                data: {
                    name: payload.name.trim(),
                    category: payload.category.trim(),
                    productType,
                    usageType,
                    description: payload.description?.trim() || null,
                    disclaimer: payload.disclaimer?.trim() || null,
                    hsnNo: payload.hsnNo,
                    applicableGST,
                    baseUnit: payload.baseUnit || "KG",
                    density,
                    operationalUnit: payload.operationalUnit || "LTR",
                    minimumStockKG: payload.minimumStockKG,
                    openingStockKG: payload.openingStockKG || 0,
                    sellPricePerUnit: normalizedPrice,
                    sellPriceLTR: sellPriceLTR,
                    isActive: true
                },
                select: {
                    id: true,
                    name: true,
                    category: true,
                    productType: true,
                    usageType: true,
                    description: true,
                    disclaimer: true,
                    baseUnit: true,
                    density: true,
                    hsnNo: true,
                    applicableGST: true,
                    operationalUnit: true,
                    minimumStockKG: true,
                    openingStockKG: true,
                    sellPricePerUnit: true,
                    sellPriceLTR: true,
                    isActive: true,
                    createdAt: true,
                }
            });

            await ProductLedgerService.getOrCreateProductLedger(
                product.id,
                tx
            );
            await assignProductToBranches(tx, product.id, branchIds);

            return tx.product.findUniqueOrThrow({
                where: { id: product.id },
                select: {
                    id: true,
                    name: true,
                    category: true,
                    productType: true,
                    usageType: true,
                    description: true,
                    disclaimer: true,
                    baseUnit: true,
                    density: true,
                    hsnNo: true,
                    applicableGST: true,
                    operationalUnit: true,
                    minimumStockKG: true,
                    openingStockKG: true,
                    sellPricePerUnit: true,
                    sellPriceLTR: true,
                    isActive: true,
                    createdAt: true,
                    ...productBranchInclude,
                },
            });
        });

        return {
            ...product,
            conversionPreview: {
                sampleKg: 1000,
                equivalentLtr: previewLTR!,
            }
        }
    }

    /** Filters of the product list. The KPI cards use the same ones. */
    static listWhere(query?: { search?: string; productName?: string; category?: string; branchId?: string }) {
        const search = query?.search?.trim();
        const productName = query?.productName?.trim();
        const category = query?.category?.trim();
        const branchId = query?.branchId?.trim();

        const where = {
            ...(category && {
                category: { contains: category, mode: "insensitive" as const }
            }),
            ...(productName && {
                name: { contains: productName, mode: "insensitive" as const }
            }),
            ...(search && {
                OR: [
                    { name: { contains: search, mode: "insensitive" as const } },
                ]
            }),
            ...(branchId && {
                branches: {
                    some: {
                        branchId,
                        isActive: true,
                    }
                }
            })
        };

        return where;
    }

    static async getAllProducts(
        actor: any,
        query?: {
            search?: string;
            productName?: string;
            category?: string;
            page?: number;
            limit?: number;
            export?: boolean;
            branchId?: string;
        }
    ) {
        if(!actor?.id){
            throw new ApiError(
                "Unauthorized",
                401
            )
        }

        const page     = query?.page  || 1;
        const limit    = query?.limit || 10;
        const skip     = (page - 1) * limit;

        const where = this.listWhere(query);

        const total = await prisma.product.count({
            where,
        });

        const products =
            await prisma.product.findMany({
                where,

                select: {
                    id: true,
                    name: true,
                    category: true,
                    productType: true,
                    usageType: true,
                    description: true,
                    disclaimer: true,
                    baseUnit: true,
                    density: true,
                    hsnNo: true,
                    applicableGST: true,
                    operationalUnit: true,
                    minimumStockKG: true,
                    openingStockKG: true,
                    sellPricePerUnit: true,
                    isActive: true,
                    createdAt: true,
                    ...productBranchInclude,
                    recipeOutputs: {
                        include: {
                            items: {
                                include: {
                                    product: {
                                        select: {
                                            id: true,
                                            name: true,
                                        }
                                    }
                                }
                            }
                        }
                    }
                },

                orderBy: {
                    createdAt: "desc",
                },

                ...(query?.export
                    ? {}
                    : {
                        skip: (page - 1) * limit,
                        take: limit,
                    }),
            });

        return {
            data: products,

            meta: {
                total,

                page: query?.export ? 1 : page,

                limit: query?.export
                    ? total
                    : limit,

                totalPages: query?.export
                    ? 1
                    : Math.ceil(total / limit),

                hasNextPage: query?.export
                    ? false
                    : page < Math.ceil(total / limit),

                hasPrevPage: query?.export
                    ? false
                    : page > 1,
            },
        };
    }

    static async getProductById(
        actor: any,
        productId: string
    ){
        if(!actor?.id){
            throw new ApiError(
                "Unauthorized",
                401
            )
        }

        const product = await prisma.product.findUnique({
            where: {
                id: productId
            },
            select: {
                id: true,
                name: true,
                category: true,
                productType: true,
                usageType: true,
                description: true,
                disclaimer: true,
                baseUnit: true,
                density: true,
                hsnNo: true,
                applicableGST: true,
                operationalUnit: true,
                minimumStockKG: true,
                sellPricePerUnit: true,
                isActive: true,                
                createdAt: true,
                updatedAt: true,
                recipeOutputs: true,
                ...productBranchInclude,
            }
        });

        if(!product){
            throw new ApiError(
                "Product not found",
                404
            )
        }

        const sampleKg = 
        Number(product.minimumStockKG) || 1000;

        const equivalentLtr =
        product.density ? convertKGToLTR(sampleKg, Number(product.density)) : null;

        return {
            ...product,
            conversionPreview: product.density ? {
                formula: "LTR = KG / Density",
                density: Number(product.density),
                sampleKg,
                equivalentLtr: equivalentLtr!,
            } : null
        }
    }

    static async updateProduct(
        actor: any,
        productId: string,
        payload: UpdateProductPayload
    ){
        if(!actor?.id){
            throw new ApiError(
                "Unauthorized",
                401
            )
        }

        const existingProduct = await prisma.product.findUnique({
            where: { id: productId }
        });

        if(!existingProduct){
            throw new ApiError(
                "Product not found",
                404
            )
        }

        const normalizedPrice = payload.sellPricePerUnit !== undefined ? Number(payload.sellPricePerUnit) : undefined;

        if (payload.density != null) assertPositiveDensity(payload.density);
        const baseUnit =
        payload.baseUnit ||
        existingProduct.baseUnit;

        const operationalUnit =
            payload.operationalUnit ||
            existingProduct.operationalUnit;

        const density =
            payload.density ??
            (existingProduct.density == null ? null : Number(existingProduct.density));
        if (density != null) assertPositiveDensity(density);
        if (
            (baseUnit === ProductUnit.KG || baseUnit === ProductUnit.MT) &&
            operationalUnit === ProductUnit.LTR &&
            !density
        ) {
            throw new ApiError(
                "Density is required for KG to LTR conversion products",
                400
            );
        }

        if (payload.hsnNo && !HSN_REGEX.test(payload.hsnNo)) {
            throw new ApiError(
                "HSN number must be 4, 6, or 8 digits",
                400
            );
        }
        assertApplicableGst(payload.applicableGST);

        const branchIds = payload.branchIds || payload.branches || payload.branchId
            ? readBranchIds(payload)
            : null;

        const finalSellPrice =
            normalizedPrice ??
            Number(existingProduct.sellPricePerUnit);

        const finalDensity =
            density ??
            Number(existingProduct.density);

        let sellPriceLTR: number | null = null;

        if (
            finalDensity &&
            (baseUnit === ProductUnit.KG || baseUnit === ProductUnit.MT)
        ) {
            const pricePerKG =
                baseUnit === ProductUnit.MT
                    ? finalSellPrice / 1000
                    : finalSellPrice;

            sellPriceLTR =
                Number(
                    (
                        pricePerKG *
                        finalDensity
                    ).toFixed(2)
                );
        }

        if (branchIds) {
            await prisma.$transaction(async (tx) => {
                await replaceProductBranches(tx, productId, branchIds);
            });
        }

        const updatedProduct = await prisma.product.update({
            where: { id: productId },
            data: {
                name: payload.name?.trim(),
                category: payload.category?.trim(),
                productType: payload.productType,
                ...(payload.usageType
                    ? {
                        usageType: payload.usageType === ProductUsage.WASTAGE
                            ? ProductUsage.WASTAGE
                            : ProductUsage.NORMAL
                    }
                    : {}),
                description: payload.description?.trim() || null,
                disclaimer: payload.disclaimer?.trim() || null,
                baseUnit: payload.baseUnit,
                density: density,
                hsnNo: payload.hsnNo,
                applicableGST: payload.applicableGST,
                operationalUnit: operationalUnit,
                minimumStockKG: payload.minimumStockKG,
                sellPricePerUnit: finalSellPrice,
                sellPriceLTR: sellPriceLTR,
            },
            select: {
                id: true,
                name: true,
                category: true,
                productType: true,
                usageType: true,
                description: true,
                disclaimer: true,
                baseUnit: true,
                density: true,
                hsnNo: true,
                applicableGST: true,
                operationalUnit: true,
                minimumStockKG: true,
                sellPricePerUnit: true,
                sellPriceLTR: true,
                isActive: true,
                createdAt: true,
                updatedAt: true,
                ...productBranchInclude,
            }
        });

        const sampleKg =
        Number(updatedProduct.minimumStockKG) || 1000;

        const equivalentLtr =
            updatedProduct.density
                ? convertKGToLTR(
                    sampleKg,
                    Number(updatedProduct.density)
                )
            : null;

        return {
            ...updatedProduct,
            conversionPreview: updatedProduct.density ? {
                formula: "LTR = KG / Density",
                density: Number(updatedProduct.density),
                sampleKg,
                equivalentLtr: equivalentLtr!,
            } : null
        }

    }

    static async toggleProductStatus(
        actor: any,
        productId: string,
        payload: {
            isActive: boolean;
        }
    ) {
        if(!actor?.id){
            throw new ApiError(
                "Unauthorized",
                401
            )
        }

        if(typeof payload.isActive !== "boolean"){
            throw new ApiError(
                "isActive must be a boolean",
                400
            )
        }
        const existingProduct = await prisma.product.findUnique({
            where: { id: productId }
        });

        if(!existingProduct){
            throw new ApiError(
                "Product not found",
                404
            )
        }

        return prisma.product.update({
            where: { id: productId },
            data: {
                isActive: payload.isActive
            },
            select: {
                id: true,
                name: true,
                category: true,
                isActive: true,
                sellPricePerUnit: true,
                updatedAt: true,
            }
        })
    }

    static async getActiveProducts(
        actor: any,
        query?: { branchId?: string }
    ) {

        if (!actor?.id) {
            throw new ApiError(
                "Unauthorized",
                401
            );
        }

        const branchId = query?.branchId?.trim();

        /*
         * ============================================================
         * GET ACTIVE PRODUCTS
         * ============================================================
         */

        const products =
            await prisma.product.findMany({

                where: {
                    isActive: true,
                    ...(branchId && {
                        branches: {
                            some: {
                                branchId,
                                isActive: true,
                            }
                        }
                    })
                },

                include: productBranchInclude,

                orderBy: {
                    name: "asc"
                }
            });


        if (products.length === 0) {
            return [];
        }


        /*
         * ============================================================
         * GET ALL INVENTORY BATCHES FOR ACTIVE PRODUCTS
         * ============================================================
         *
         * InventoryBatch stores:
         *
         * availableQtyKG
         * availableQtyLTR
         *
         * There is no generic availableQuantity field.
         * ============================================================
         */

        const inventoryBatches =
            await prisma.inventoryBatch.findMany({

                where: {

                    productId: {
                        in: products.map(
                            product => product.id
                        )
                    },

                    isActive: true
                },

                select: {
                    productId: true,
                    availableQtyKG: true,
                    availableQtyLTR: true
                }
            });


        /*
         * ============================================================
         * BUILD CUMULATIVE STOCK MAP
         * ============================================================
         *
         * Stock is summed across ALL batches of the product.
         * ============================================================
         */

        const stockMap =
            new Map<
                string,
                {
                    kg: number;
                    ltr: number;
                }
            >();


        for (const batch of inventoryBatches) {

            const current =
                stockMap.get(
                    batch.productId
                ) ?? {
                    kg: 0,
                    ltr: 0
                };


            current.kg +=
                Number(
                    batch.availableQtyKG ?? 0
                );


            current.ltr +=
                Number(
                    batch.availableQtyLTR ?? 0
                );


            stockMap.set(
                batch.productId,
                current
            );
        }


        /*
         * ============================================================
         * ADD AVAILABLE STOCK BASED ON PRODUCT OPERATIONAL UNIT
         * ============================================================
         *
         * KG  -> availableQtyKG
         * LTR -> availableQtyLTR
         * MT  -> availableQtyKG / 1000
         * ============================================================
         */

        return products.map(
            product => {

                const stock =
                    stockMap.get(
                        product.id
                    ) ?? {
                        kg: 0,
                        ltr: 0
                    };


                switch (product.operationalUnit) {

                    /*
                     * -----------------------------
                     * KG PRODUCT
                     * -----------------------------
                     */

                    case ProductUnit.KG:

                        return {
                            ...product,

                            availableStockKG:
                                Number(
                                    stock.kg.toFixed(3)
                                )
                        };


                    /*
                     * -----------------------------
                     * LTR PRODUCT
                     * -----------------------------
                     */

                    case ProductUnit.LTR:

                        return {
                            ...product,

                            availableStockLTR:
                                Number(
                                    stock.ltr.toFixed(3)
                                )
                        };


                    /*
                     * -----------------------------
                     * MT PRODUCT
                     * -----------------------------
                     *
                     * Inventory is stored in KG.
                     *
                     * 1000 KG = 1 MT
                     */

                    case ProductUnit.MT:

                        return {
                            ...product,

                            availableStockMT:
                                Number(
                                    (stock.kg / 1000)
                                        .toFixed(3)
                                )
                        };

                    case ProductUnit.NOS:

                        return {
                            ...product,

                            availableStockNOS:
                                Number(
                                    stock.kg.toFixed(3)
                                )
                        };


                    /*
                     * Should never happen because
                     * operationalUnit is ProductUnit.
                     */

                    default:

                        return {
                            ...product,

                            availableStockKG:
                                Number(
                                    stock.kg.toFixed(3)
                                )
                        };
                }
            }
        );
    }
}
