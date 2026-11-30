-- Mobile OTP login: the mobile number is the login ID, so an account may have no email.
ALTER TABLE "users" ALTER COLUMN "email" DROP NOT NULL;
ALTER TABLE "users" ADD COLUMN "mobile" TEXT;
CREATE UNIQUE INDEX "users_mobile_key" ON "users"("mobile");

-- One row per OTP sent: the pending code, the rate-limit counter and the lead log.
CREATE TABLE "otp_challenges" (
    "id" TEXT NOT NULL,
    "mobile" TEXT NOT NULL,
    "codeHash" TEXT NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "ip" TEXT NOT NULL,
    "deviceId" TEXT NOT NULL,
    "userAgent" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "verifiedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "otp_challenges_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "otp_challenges_mobile_createdAt_idx" ON "otp_challenges"("mobile", "createdAt");
CREATE INDEX "otp_challenges_ip_createdAt_idx" ON "otp_challenges"("ip", "createdAt");
CREATE INDEX "otp_challenges_deviceId_createdAt_idx" ON "otp_challenges"("deviceId", "createdAt");
