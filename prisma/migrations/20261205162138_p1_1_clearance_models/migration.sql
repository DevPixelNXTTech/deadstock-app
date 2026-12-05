-- CreateTable
CREATE TABLE `ClearanceAction` (
    `id` VARCHAR(191) NOT NULL,
    `shop` VARCHAR(191) NOT NULL,
    `discountPct` INTEGER NOT NULL,
    `status` VARCHAR(191) NOT NULL,
    `source` VARCHAR(191) NOT NULL DEFAULT 'MANUAL',
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `revertedAt` DATETIME(3) NULL,

    INDEX `ClearanceAction_shop_createdAt_idx`(`shop`, `createdAt`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `ClearanceItem` (
    `id` VARCHAR(191) NOT NULL,
    `actionId` VARCHAR(191) NOT NULL,
    `shop` VARCHAR(191) NOT NULL,
    `productId` VARCHAR(191) NOT NULL,
    `variantId` VARCHAR(191) NOT NULL,
    `title` TEXT NOT NULL,
    `originalPrice` DECIMAL(12, 2) NOT NULL,
    `originalCompareAtPrice` DECIMAL(12, 2) NULL,
    `newPrice` DECIMAL(12, 2) NOT NULL,
    `unitCost` DECIMAL(12, 2) NULL,
    `quantityAtApply` INTEGER NOT NULL,
    `status` VARCHAR(191) NOT NULL,
    `skipReason` VARCHAR(191) NULL,
    `unitsSoldSinceApply` INTEGER NOT NULL DEFAULT 0,
    `revenueSinceApply` DECIMAL(12, 2) NOT NULL DEFAULT 0,
    `restoredAt` DATETIME(3) NULL,

    INDEX `ClearanceItem_shop_variantId_status_idx`(`shop`, `variantId`, `status`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `ClearanceItem` ADD CONSTRAINT `ClearanceItem_actionId_fkey` FOREIGN KEY (`actionId`) REFERENCES `ClearanceAction`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
