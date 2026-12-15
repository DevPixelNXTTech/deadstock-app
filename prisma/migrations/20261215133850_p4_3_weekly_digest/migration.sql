-- AlterTable
ALTER TABLE `scanrun` ADD COLUMN `deadVariantIds` JSON NULL;

-- AlterTable
ALTER TABLE `shopsettings` ADD COLUMN `lastDigestSentAt` DATETIME(3) NULL;
