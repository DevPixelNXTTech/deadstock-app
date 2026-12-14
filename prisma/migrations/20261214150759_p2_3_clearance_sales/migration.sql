-- CreateTable
CREATE TABLE `ClearanceSale` (
    `id` VARCHAR(191) NOT NULL,
    `shop` VARCHAR(191) NOT NULL,
    `itemId` VARCHAR(191) NOT NULL,
    `orderId` VARCHAR(191) NOT NULL,
    `units` INTEGER NOT NULL,
    `revenue` DECIMAL(12, 2) NOT NULL,
    `orderedAt` DATETIME(3) NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `ClearanceSale_shop_orderedAt_idx`(`shop`, `orderedAt`),
    UNIQUE INDEX `ClearanceSale_itemId_orderId_key`(`itemId`, `orderId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `ClearanceSale` ADD CONSTRAINT `ClearanceSale_itemId_fkey` FOREIGN KEY (`itemId`) REFERENCES `ClearanceItem`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- Backfill: sales counted before this table existed (P2.1/P2.2) become one
-- row per item. The order ID isn't known, so it is 'backfill'; the date is
-- when the price was restored, or else when the clearance was applied.
INSERT INTO `ClearanceSale` (`id`, `shop`, `itemId`, `orderId`, `units`, `revenue`, `orderedAt`)
SELECT CONCAT('backfill_', i.`id`), i.`shop`, i.`id`, 'backfill', i.`unitsSoldSinceApply`, i.`revenueSinceApply`,
       COALESCE(i.`restoredAt`, a.`createdAt`)
FROM `ClearanceItem` i
JOIN `ClearanceAction` a ON a.`id` = i.`actionId`
WHERE i.`unitsSoldSinceApply` > 0;
