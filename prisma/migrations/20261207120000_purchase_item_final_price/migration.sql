-- Final selling price shown to buyers (set from the final price sheet); null = price on request.
ALTER TABLE "purchase_item_prices" ADD COLUMN "finalPrice" DECIMAL(12,2);
