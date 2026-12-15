-- AlterTable
ALTER TABLE `shopsettings` ADD COLUMN `autoRuleApprovedAt` DATETIME(3) NULL,
    ADD COLUMN `autoRuleDaysDead` INTEGER NOT NULL DEFAULT 30,
    ADD COLUMN `autoRuleDiscountPct` INTEGER NOT NULL DEFAULT 20,
    ADD COLUMN `autoRuleEnabled` BOOLEAN NOT NULL DEFAULT false;
