/** Why a captured payment marked no order as paid; null when that is normal (the same payment was already booked). */
export function unmatchedReason(
  row: { status: string; quotedAmount: number | null; razorpayPaymentId: string | null } | null,
  paymentId: string,
  amountPaise?: number
): string | null {
  if (!row) return 'no request has this Razorpay order. The quote may have been changed after the customer opened the payment window.';
  if (row.status === 'PAID') return row.razorpayPaymentId === paymentId ? null : 'the request was already paid with another payment.';
  if (amountPaise != null && row.quotedAmount !== amountPaise) return 'the amount is not the quoted amount.';
  return null;
}
