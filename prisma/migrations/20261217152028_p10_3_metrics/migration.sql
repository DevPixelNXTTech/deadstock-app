-- AlterTable
ALTER TABLE `shopinstall` ADD COLUMN `devStore` BOOLEAN NULL;

-- CreateTable
CREATE TABLE `MetricCounter` (
    `month` VARCHAR(7) NOT NULL,
    `key` VARCHAR(40) NOT NULL,
    `value` INTEGER NOT NULL DEFAULT 0,
    `updatedAt` DATETIME(3) NOT NULL,

    PRIMARY KEY (`month`, `key`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
