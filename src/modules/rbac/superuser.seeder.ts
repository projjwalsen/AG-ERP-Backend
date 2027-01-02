import bcrypt from "bcryptjs";
import { BranchAccessType } from "@prisma/client";
import { prisma } from "../../config/db";
import { ALL_PERMISSIONS } from "../../core/permissions";


const OWNER = {
    name: "AG Admin",
    email: "admin@ashtavinayaka.com",
    password: "AGERP@2026",
    phone: "9876543210"
};

const defaultPermissions = ALL_PERMISSIONS;

async function main() {

    // ------------------------------------
    // Seed Permissions
    // ------------------------------------

    for (const permission of defaultPermissions) {

        await prisma.permission.upsert({

            where: {
                key: permission.key
            },

            update: {
                module: permission.module,
                action: permission.action,
                isActive: true
            },

            create: {
                ...permission,
                isActive: true
            }

        });

    }

    // ------------------------------------
    // OWNER Role
    // ------------------------------------

    const ownerRole =
        await prisma.role.upsert({

            where: {
                code: "OWNER"
            },

            update: {
                name: "AG Admin",
                isDefault: true,
                isActive: true
            },

            create: {
                code: "OWNER",
                name: "AG Admin",
                isDefault: true,
                isActive: true
            }

        });

    // ------------------------------------
    // Give OWNER every permission
    // ------------------------------------

    const permissions =
        await prisma.permission.findMany({

            select: {
                id: true
            }

        });

    await prisma.rolePermission.createMany({

        data:
            permissions.map(permission => ({

                roleId: ownerRole.id,

                permissionId: permission.id

            })),

        skipDuplicates: true

    });

    // ------------------------------------
    // Create OWNER User
    // ------------------------------------

    const password =
        await bcrypt.hash(
            OWNER.password,
            10
        );

    const owner =
        await prisma.user.upsert({

            where: {
                email: OWNER.email.toLowerCase()
            },

            update: {

                name: OWNER.name,

                phone: OWNER.phone,

                password,

                isActive: true,

                status: "ACTIVE",

                branchAccessType:
                    BranchAccessType.ALL

            },

            create: {

                name: OWNER.name,

                email: OWNER.email.toLowerCase(),

                phone: OWNER.phone,

                password,

                isActive: true,

                status: "ACTIVE",

                branchAccessType:
                    BranchAccessType.ALL

            }

        });

    // ------------------------------------
    // Assign OWNER Role
    // ------------------------------------

    await prisma.userRole.upsert({

        where: {

            userId_roleId: {

                userId: owner.id,

                roleId: ownerRole.id

            }

        },

        update: {},

        create: {

            userId: owner.id,

            roleId: ownerRole.id

        }

    });

    console.log("=====================================");
    console.log("OWNER SEEDED SUCCESSFULLY");
    console.log("=====================================");
    console.log("Email :", OWNER.email);
    console.log("Password :", OWNER.password);
    console.log("Role : OWNER");
    console.log("Branch Access : ALL");
    console.log("Permissions :", permissions.length);
    console.log("=====================================");
}

main()
    .catch(console.error)
    .finally(async () => {
        await prisma.$disconnect();
    });
