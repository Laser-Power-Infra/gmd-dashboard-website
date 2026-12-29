'use client';

import { useEnquiryForm } from '@/lib/hooks/useEnquiryForm';

const INITIAL = { name: '', email: '', phone: '', message: '' };

export default function ContactForm() {
  const { formData, handleChange, handleSubmit, isSubmitted, isSending, submitError } = useEnquiryForm('contact', INITIAL);

  return (
    <form className="contact-form" onSubmit={handleSubmit}>
      <div role="status">
        {isSubmitted && <div className="success-message">Thank you. We have received your message and will contact you shortly.</div>}
        {submitError && <div className="form-error-message">{submitError}</div>}
      </div>
      <div className="form-group">
        <input type="text" name="name" aria-label="Name" placeholder="Name*" autoComplete="name" value={formData.name} onChange={handleChange} required />
      </div>
      <div className="form-group">
        <input type="email" name="email" aria-label="Email" placeholder="Email*" autoComplete="email" value={formData.email} onChange={handleChange} required />
      </div>
      <div className="form-group">
        <input type="tel" name="phone" aria-label="Phone" placeholder="Your Phone*" autoComplete="tel" value={formData.phone} onChange={handleChange} required />
      </div>
      <div className="form-group">
        <textarea name="message" aria-label="Message" placeholder="Your Message*" rows={5} maxLength={2000} value={formData.message} onChange={handleChange} required></textarea>
      </div>
      <button type="submit" className="btn-submit-contact" disabled={isSending}>{isSending ? 'SENDING...' : 'SUBMIT'}</button>
    </form>
  );
}
