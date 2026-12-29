'use client';

import { useState } from 'react';
import type { ChangeEvent, FormEvent } from 'react';

type Fields = Record<string, string>;

/** State and sending of a simple form that posts to /api/enquiry. "Sent" is shown only after the server saved it. */
export function useEnquiryForm<T extends Fields>(kind: 'contact' | 'complaint' | 'amc', initial: T) {
  const [formData, setFormData] = useState<T>(initial);
  const [isSubmitted, setIsSubmitted] = useState(false);
  const [isSending, setIsSending] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);

  const handleChange = (e: ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => {
    const { name, value } = e.target;
    setFormData((prev) => ({ ...prev, [name]: value }));
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (isSending) return;
    setSubmitError(null);
    setIsSubmitted(false);
    setIsSending(true);
    try {
      const res = await fetch('/api/enquiry', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ kind, ...formData }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        const fieldError = data.errors && Object.values(data.errors).flat()[0];
        throw new Error((fieldError as string) || data.error || 'Could not send your message.');
      }
      setIsSubmitted(true);
      setFormData(initial);
    } catch (err) {
      setSubmitError(err instanceof Error ? err.message : 'Could not send your message.');
    } finally {
      setIsSending(false);
    }
  };

  return { formData, handleChange, handleSubmit, isSubmitted, isSending, submitError };
}
