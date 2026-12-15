-- CreateTable
CREATE TABLE `ScanRun` (
    `id` VARCHAR(191) NOT NULL,
    `shop` VARCHAR(191) NOT NULL,
    `windowDays` INTEGER NOT NULL,
    `deadCount` INTEGER NOT NULL,
    `tiedUpValue` DECIMAL(14, 2) NOT NULL,
    `currencyCode` VARCHAR(3) NOT NULL,
    `ordersScanned` INTEGER NOT NULL,
    `variantsChecked` INTEGER NOT NULL,
    `truncated` BOOLEAN NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `ScanRun_shop_createdAt_idx`(`shop`, `createdAt`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
