'use client';

import { useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';

import { quoteCartAction, startPurchase } from '@/app/purchase/actions';
import { priceShown, type StockItem } from '@/app/purchase/catalog';
import type { Quote } from '@/app/purchase/freight';
import { useDebounce } from '@/lib/hooks/useDebounce';
import { loadCheckout, openRazorpayCheckout } from '@/lib/razorpayCheckout';

/**
 * The enquiry list for /purchase: saved in localStorage under the same key the
 * old page used, so lists people already built carry over. Validated inline, sent either as
 * Pay online (Razorpay, order total up to Rs 5 lakh), a proforma invoice request, or a quote request.
 * Delivery charge, GST and total always come from the server (quoteCartAction).
 */

// Same limits as purchaseLinesSchema (lib/schemas/cost.ts).
export const MAX_QTY = 9999;
export const MAX_ITEMS = 50;
export const MAX_REMARKS = 500;
export const MAX_NOTES = 2000;
const STORAGE_KEY = 'gmd-enquiry-list';
const PINCODE_KEY = 'gmd-delivery-pincode';

export interface ListItem {
  key: string;
  itemCode: string;
  name: string;
  title: string;
  unit: string;
  image: string | null;
  size: string | null;
  pressure: string | null;
  quantity: string;
  remarks: string;
  /** Rupees, display only - the server re-prices. Missing on lists saved before prices. */
  unitPrice?: number | null;
}

/** Whole number from 1 to MAX_QTY; blank or junk becomes 1. */
export const clampQty = (value: string | number) =>
  String(Math.min(MAX_QTY, Math.max(1, Math.floor(Number(value)) || 1)));

/** Inline message while typing; null when valid. */
export const qtyError = (value: string) => {
  const n = Number(value);
  return value.trim() !== '' && Number.isInteger(n) && n >= 1 && n <= MAX_QTY
    ? null
    : 'Enter a whole number from 1 to 9,999';
};

export type ListStep = 'list' | 'quote' | 'sent' | 'paid';

/** `sessionKey` changes when the buyer signs in or verifies, so the figures are fetched again. `onNeedsOtp` runs when Buy Now is refused because the session has no verified mobile (or has ended). */
export function useEnquiryList(onNeedsOtp: () => void, sessionKey: string) {
  const [items, setItems] = useState<ListItem[]>([]);
  const [step, setStep] = useState<ListStep>('list');
  const [notes, setNotes] = useState('');
  const [busy, setBusy] = useState<'buy' | 'quote' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pincode, setPincodeState] = useState('');
  /** Server figures for the list as it is now; null while they are being fetched. */
  const [answer, setQuote] = useState<Quote | null>(null);
  /** The server could not work out the figures (for example, rates not loaded): the list can still be sent for a quote. */
  const [quoteFailed, setQuoteFailed] = useState(false);

  // Read after hydration so the server HTML (empty list) matches the first client render.
  const loaded = useRef(false);
  useEffect(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '[]');
      // Lines whose price is hidden now (saved before prices were paused) are dropped: they carry
      // old prices and cannot be bought, and would otherwise keep the whole list hidden.
      const usable = Array.isArray(saved) ? saved.filter((i: ListItem) => priceShown(i.itemCode)) : [];
      // eslint-disable-next-line react-hooks/set-state-in-effect
      if (usable.length > 0) setItems(usable);
      setPincodeState(localStorage.getItem(PINCODE_KEY) ?? '');
    } catch {
      // Private mode or corrupt data: start empty.
    }
    loaded.current = true;
  }, []);
  useEffect(() => {
    if (!loaded.current) return;
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(items));
    } catch {
      // Storage unavailable: the list still works for this visit.
    }
  }, [items]);

  const find = (key: string) => items.find((i) => i.key === key);

  const setPincode = (value: string) => {
    const digits = value.replace(/D/g, '').slice(0, 6);
    setPincodeState(digits);
    try {
      localStorage.setItem(PINCODE_KEY, digits);
    } catch {
      // Storage unavailable: the pincode still works for this visit.
    }
  };

  const add = (item: StockItem) => {
    if (find(item.key)) return;
    if (items.length >= MAX_ITEMS) {
      toast.error(`Your list can hold up to ${MAX_ITEMS} items.`);
      return;
    }
    setStep('list');
    setItems((prev) => [
      ...prev,
      {
        key: item.key,
        itemCode: item.itemCode,
        name: item.name,
        title: item.title,
        unit: item.unit,
        image: item.image,
        size: item.size,
        pressure: item.pressure,
        quantity: '1',
        remarks: '',
        unitPrice: item.unitPrice,
      },
    ]);
  };

  const update = (key: string, field: 'quantity' | 'remarks', value: string) =>
    setItems((prev) => prev.map((i) => (i.key === key ? { ...i, [field]: value } : i)));

  const remove = (key: string) =>
    setItems((prev) => {
      const next = prev.filter((i) => i.key !== key);
      if (next.length === 0) setStep('list');
      return next;
    });

  /** Stepper: +1 / -1, removing the line when it would drop below 1. */
  const step1 = (key: string, delta: 1 | -1) => {
    const item = find(key);
    if (!item) return;
    const next = Number(clampQty(item.quantity)) + delta;
    if (next < 1) remove(key);
    else update(key, 'quantity', clampQty(next));
  };

  const hasInvalidQty = items.some((i) => qtyError(i.quantity) !== null);
  const lines = () =>
    items.map((i) => ({ itemCode: i.itemCode, itemName: i.name, quantity: Number(clampQty(i.quantity)), remarks: i.remarks }));

  // Ask the server again 300 ms after the list or pincode last changed. Only the newest answer is kept.
  // A pincode still being typed is not sent, so "not found" never shows mid-typing.
  const pin = pincode.length === 6 ? pincode : '';
  const liveKey =
    hasInvalidQty || items.length === 0
      ? ''
      : JSON.stringify([pin, sessionKey, items.map((i) => [i.itemCode, i.name, clampQty(i.quantity)])]);
  const quoteKey = useDebounce(liveKey, 300);
  const latest = useRef('');
  useEffect(() => {
    latest.current = quoteKey;
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setQuote(null);
    setQuoteFailed(false);
    if (!quoteKey) return;
    quoteCartAction(lines(), pin)
      .catch(() => null)
      .then((q) => {
        if (latest.current !== quoteKey) return;
        setQuote(q);
        setQuoteFailed(!q);
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [quoteKey]);

  // Figures for an older list or pincode are never shown: a total on screen is always for what is on screen.
  const quote = liveKey === quoteKey ? answer : null;
  const priced = quote?.status === 'OK' ? quote : null;
  /** Order total (goods + delivery + GST) in paise; null until the server has priced the list. */
  const totalPaise = priced ? Math.round(priced.total! * 100) : null;
  const buyable = priced?.paymentMode === 'razorpay';
  /** Server's message for one line of the list ("only 3 in stock"); null when the line is fine. */
  const lineError = (key: string) => {
    const e = quote?.errors.find((x) => items[x.line]?.key === key);
    if (!e) return null;
    if (e.error === 'EXCEEDS_STOCK') return `Only ${e.stock} in stock`;
    return e.error === 'BAD_QTY' ? 'Enter a whole number from 1 to 9,999' : 'This item is no longer available. Please remove it.';
  };

  const buyNow = async () => {
    setBusy('buy');
    setError(null);
    try {
      const payload = lines();
      const [order] = await Promise.all([startPurchase(payload, pin, totalPaise), loadCheckout()]);
      if (!order.ok) {
        // A price, weight or rate changed since the total was shown: show the new figures.
        if (order.quote) setQuote(order.quote);
        // The list stays as it is; the buyer verifies again and presses Buy.
        if (order.needsOtp) onNeedsOtp();
        throw new Error(order.message);
      }
      const result = await openRazorpayCheckout(order, `Purchase of ${payload.length} item${payload.length === 1 ? '' : 's'}`);
      if (result.status === 'paid') {
        setItems([]);
        setStep('paid');
      } else if (result.status === 'failed') {
        setError(result.message);
      } else {
        toast.info('Payment not completed. You can pay later from Quotes and orders.');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Payment could not be started.');
    } finally {
      setBusy(null);
    }
  };

  const sendQuote = async () => {
    setBusy('quote');
    setError(null);
    try {
      const res = await fetch('/api/purchase-enquiry', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ message: notes, items: lines(), pincode: pin }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        const fieldError = data.errors && Object.values(data.errors).flat()[0];
        throw new Error(String(fieldError || data.error || 'The request could not be sent.'));
      }
      setItems([]);
      setNotes('');
      setStep('sent');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'The request could not be sent.');
    } finally {
      setBusy(null);
    }
  };

  return {
    items,
    find,
    add,
    update,
    remove,
    step1,
    step,
    setStep,
    notes,
    setNotes,
    busy,
    error,
    hasInvalidQty,
    pincode,
    setPincode,
    quote,
    quoteFailed: quoteFailed && liveKey === quoteKey,
    lineError,
    totalPaise,
    buyable,
    buyNow,
    sendQuote,
  };
}
