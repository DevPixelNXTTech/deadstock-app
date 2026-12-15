-- AlterTable
ALTER TABLE `scanrun` ADD COLUMN `flaggedCount` INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN `markedNotDeadCount` INTEGER NOT NULL DEFAULT 0;

-- CreateTable
CREATE TABLE `FlagFeedback` (
    `id` VARCHAR(191) NOT NULL,
    `shop` VARCHAR(191) NOT NULL,
    `variantId` VARCHAR(191) NOT NULL,
    `productId` VARCHAR(191) NOT NULL,
    `title` TEXT NOT NULL,
    `level` VARCHAR(191) NOT NULL,
    `reason` VARCHAR(191) NOT NULL,
    `windowDays` INTEGER NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `undoneAt` DATETIME(3) NULL,

    INDEX `FlagFeedback_shop_variantId_undoneAt_idx`(`shop`, `variantId`, `undoneAt`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
