-- CreateTable
CREATE TABLE `ShopSettings` (
    `shop` VARCHAR(191) NOT NULL,
    `windowDays` INTEGER NOT NULL DEFAULT 60,
    `defaultDiscountPct` INTEGER NOT NULL DEFAULT 20,
    `minMarginPct` INTEGER NOT NULL DEFAULT 0,
    `restoreAfterSales` INTEGER NOT NULL DEFAULT 1,
    `excludedTags` JSON NULL,
    `excludedCollections` JSON NULL,
    `digestEmail` VARCHAR(191) NULL,
    `digestEnabled` BOOLEAN NOT NULL DEFAULT true,
    `onboardingDone` BOOLEAN NOT NULL DEFAULT false,
    `updatedAt` DATETIME(3) NOT NULL,

    PRIMARY KEY (`shop`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
