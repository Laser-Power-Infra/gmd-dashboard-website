-- Delivery charge (freight) for /purchase: reference tables, item weights, and the breakdown stored on each order.
CREATE TABLE "freight_settings" (
    "key" TEXT NOT NULL,
    "value" DECIMAL(14,5) NOT NULL,
    CONSTRAINT "freight_settings_pkey" PRIMARY KEY ("key")
);

CREATE TABLE "freight_zones" (
    "zone" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "ratePerKg" DECIMAL(10,2) NOT NULL,
    "minCharge" DECIMAL(10,2) NOT NULL,
    CONSTRAINT "freight_zones_pkey" PRIMARY KEY ("zone")
);

CREATE TABLE "pincode_zone" (
    "prefix" TEXT NOT NULL,
    "prefixLen" INTEGER NOT NULL,
    "state" TEXT NOT NULL,
    "zone" TEXT NOT NULL,
    CONSTRAINT "pincode_zone_pkey" PRIMARY KEY ("prefix")
);

ALTER TABLE "purchase_item_prices"
    ADD COLUMN "unitWeightKg" DECIMAL(10,2),
    ADD COLUMN "weightSource" TEXT;

ALTER TABLE "cost_requests"
    ADD COLUMN "pincode" TEXT,
    ADD COLUMN "freightZone" TEXT,
    ADD COLUMN "chargeableKg" INTEGER,
    ADD COLUMN "goodsAmount" INTEGER,
    ADD COLUMN "freightAmount" INTEGER,
    ADD COLUMN "gstAmount" INTEGER,
    ADD COLUMN "paymentMode" TEXT;
