-- WhatsApp group post of an enquiry: SENT (accepted by the queue), FAILED, NO_GROUP. NULL = before this feature.
ALTER TABLE "enquiries" ADD COLUMN IF NOT EXISTS "groupStatus" TEXT;
