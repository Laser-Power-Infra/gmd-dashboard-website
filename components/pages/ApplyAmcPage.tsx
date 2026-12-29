'use client';

import { useEffect } from 'react';

import { useEnquiryForm } from '@/lib/hooks/useEnquiryForm';

const INITIAL_AMC = {
  name: '',
  company: '',
  email: '',
  phone: '',
  valveTypes: '',
  message: '',
};

export default function ApplyAmcPage() {
  const { formData, handleChange, handleSubmit, isSubmitted, isSending, submitError } = useEnquiryForm('amc', INITIAL_AMC);

  useEffect(() => {
    window.scrollTo(0, 0);
  }, []);

  return (
    <div className="form-page-container">
      <div className="container">
        <h1 className="form-page-title">Apply for AMC</h1>
        <p className="form-page-description">
          Secure the longevity and reliability of your industrial valves with our Comprehensive Annual Maintenance Contract.
        </p>

        <div className="form-card">
          {isSubmitted && (
            <div className="success-message">
              Application submitted! Our technical sales team will review your requirements and contact you with a proposal.
            </div>
          )}

          {submitError && <div className="form-error-message" role="alert">{submitError}</div>}

          <form onSubmit={handleSubmit}>
            <div className="form-group">
              <label htmlFor="name">Contact Person *</label>
              <input type="text" id="name" name="name" className="form-control" value={formData.name} onChange={handleChange} required />
            </div>

            <div className="form-group">
              <label htmlFor="company">Company / Plant Name *</label>
              <input type="text" id="company" name="company" className="form-control" value={formData.company} onChange={handleChange} required />
            </div>

            <div className="form-group">
              <label htmlFor="email">Email Address *</label>
              <input type="email" id="email" name="email" className="form-control" value={formData.email} onChange={handleChange} required />
            </div>

            <div className="form-group">
              <label htmlFor="phone">Phone Number *</label>
              <input type="tel" id="phone" name="phone" className="form-control" value={formData.phone} onChange={handleChange} required />
            </div>

            <div className="form-group">
              <label htmlFor="valveTypes">Types of Valves Required for AMC *</label>
              <input type="text" id="valveTypes" name="valveTypes" className="form-control" value={formData.valveTypes} onChange={handleChange} placeholder="e.g. Sluice Valves, Butterfly Valves..." required />
            </div>

            <div className="form-group">
              <label htmlFor="message">Specific Requirements / Site Details</label>
              <textarea id="message" name="message" className="form-control" value={formData.message} onChange={handleChange} placeholder="Provide any details about the site conditions or specific maintenance needs..."></textarea>
            </div>

            <button type="submit" className="submit-btn" disabled={isSending}>{isSending ? 'Sending...' : 'Submit Application'}</button>
          </form>
        </div>
      </div>
    </div>
  );
}
