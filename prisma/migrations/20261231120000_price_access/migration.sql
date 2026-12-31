-- Price access on /purchase: NULL = never asked, PENDING (GST sent, staff to decide), APPROVED, REJECTED, BLOCKED.
-- Every existing account starts at NULL, so nobody sees a price until staff approve them at /admin/buyers.
ALTER TABLE "users" ADD COLUMN "gstStatus" TEXT;
ALTER TABLE "users" ADD COLUMN "gstSubmittedAt" TIMESTAMP(3);

-- One row per priced item an approved account was shown on one day: the daily limit and the record of who saw what.
CREATE TABLE "price_views" (
    "userId" TEXT NOT NULL,
    "day" DATE NOT NULL,
    "itemId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "price_views_pkey" PRIMARY KEY ("userId","day","itemId")
);
ALTER TABLE "price_views" ADD CONSTRAINT "price_views_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
