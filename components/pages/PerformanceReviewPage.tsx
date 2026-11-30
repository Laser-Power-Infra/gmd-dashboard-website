'use client';

import { useState, useEffect } from 'react';
import type { FormEvent, ChangeEvent } from 'react';
import { z } from 'zod';

import { reviewEnquirySchema } from '@/app/api/enquiry/schema';

const INITIAL_REVIEW = {
  name: '',
  designation: '',
  company: '',
  email: '',
  phone: '',
  rating: '5',
  message: '',
};

type FieldErrors = Record<string, string[] | undefined>;

export default function PerformanceReviewPage({ projectOptions }: { projectOptions: string[] }) {
  const [formData, setFormData] = useState(INITIAL_REVIEW);
  const [projects, setProjects] = useState<string[]>([]);
  const [otherChecked, setOtherChecked] = useState(false);
  const [otherProject, setOtherProject] = useState('');
  const [projectQuery, setProjectQuery] = useState('');
  const [errors, setErrors] = useState<FieldErrors>({});
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [isSending, setIsSending] = useState(false);
  const [isSubmitted, setIsSubmitted] = useState(false);

  useEffect(() => {
    window.scrollTo(0, 0);
  }, []);

  const handleChange = (e: ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) => {
    setFormData({ ...formData, [e.target.name]: e.target.value });
  };

  const toggleProject = (project: string) =>
    setProjects((prev) => (prev.includes(project) ? prev.filter((p) => p !== project) : [...prev, project]));

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setSubmitError(null);
    setIsSubmitted(false);

    const payload = { kind: 'review', ...formData, projects, otherProject: otherChecked ? otherProject : '' };
    // Same schema the server enforces, so both sides agree on every message.
    const parsed = reviewEnquirySchema.safeParse(payload);
    const found: FieldErrors = parsed.success ? {} : z.flattenError(parsed.error).fieldErrors;
    if (otherChecked && !otherProject.trim()) found.otherProject = ['Enter the project name'];
    setErrors(found);
    const firstInvalid = Object.keys(found)[0];
    if (firstInvalid) {
      document.getElementById(firstInvalid === 'projects' ? 'project-other' : firstInvalid)?.focus();
      return;
    }

    setIsSending(true);
    try {
      const res = await fetch('/api/enquiry', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        if (data.errors) setErrors(data.errors);
        throw new Error(data.error || 'Please correct the highlighted fields.');
      }
      setIsSubmitted(true);
      setFormData(INITIAL_REVIEW);
      setProjects([]);
      setOtherChecked(false);
      setOtherProject('');
      setProjectQuery('');
    } catch (err) {
      setSubmitError(err instanceof Error ? err.message : 'Could not submit your review.');
    } finally {
      setIsSending(false);
    }
  };

  /** Props that tie an input to its error text. */
  const invalid = (field: string) => ({
    'aria-invalid': !!errors[field],
    'aria-describedby': errors[field] ? `${field}-error` : undefined,
  });
  const control = (field: string) => `form-control${errors[field] ? ' input-error' : ''}`;
  const errorText = (field: string) =>
    errors[field] && (
      <span id={`${field}-error`} className="error-text">
        {errors[field][0]}
      </span>
    );

  const query = projectQuery.trim().toLowerCase();
  const visibleProjects = projectOptions.filter((p) => p.toLowerCase().includes(query));

  return (
    <div className="form-page-container">
      <div className="container">
        <h1 className="form-page-title">Performance Review</h1>
        <p className="form-page-description">
          We constantly strive to exceed expectations. Share your experience with our products and services to help us improve.
        </p>

        <div className="form-card">
          <div role="status">
            {isSubmitted && (
              <div className="success-message">
                Thank you! Your performance review has been submitted successfully. We appreciate your valuable feedback.
              </div>
            )}
          </div>

          <form onSubmit={handleSubmit} noValidate>
            <div className="form-row">
              <div className="form-group">
                <label htmlFor="name">Full Name *</label>
                <input type="text" id="name" name="name" autoComplete="name" className={control('name')} value={formData.name} onChange={handleChange} required {...invalid('name')} />
                {errorText('name')}
              </div>

              <div className="form-group">
                <label htmlFor="designation">Designation</label>
                <input type="text" id="designation" name="designation" autoComplete="organization-title" className={control('designation')} value={formData.designation} onChange={handleChange} {...invalid('designation')} />
                {errorText('designation')}
              </div>
            </div>

            <div className="form-group">
              <label htmlFor="company">Company / Organization *</label>
              <input type="text" id="company" name="company" autoComplete="organization" className={control('company')} value={formData.company} onChange={handleChange} required {...invalid('company')} />
              {errorText('company')}
            </div>

            <div className="form-row">
              <div className="form-group">
                <label htmlFor="email">Email Address *</label>
                <input type="email" id="email" name="email" autoComplete="email" className={control('email')} value={formData.email} onChange={handleChange} required {...invalid('email')} />
                {errorText('email')}
              </div>

              <div className="form-group">
                <label htmlFor="phone">Contact Number (Mobile) *</label>
                <input type="tel" id="phone" name="phone" autoComplete="tel" className={control('phone')} value={formData.phone} onChange={handleChange} placeholder="+91 9876543210" required {...invalid('phone')} />
                {errorText('phone')}
              </div>
            </div>

            <fieldset className="form-group project-select" aria-describedby={errors.projects ? 'projects-error' : undefined}>
              <legend>Projects against which supply was maintained *</legend>

              {(projects.length > 0 || otherChecked) && (
                <ul className="project-chips" aria-label="Selected projects">
                  {projects.map((p) => (
                    <li key={p}>
                      {p}
                      <button type="button" aria-label={`Remove ${p}`} onClick={() => toggleProject(p)}>
                        &times;
                      </button>
                    </li>
                  ))}
                  {otherChecked && (
                    <li>
                      Other
                      <button type="button" aria-label="Remove Other" onClick={() => setOtherChecked(false)}>
                        &times;
                      </button>
                    </li>
                  )}
                </ul>
              )}

              {projectOptions.length > 0 && (
                <input
                  type="search"
                  className="form-control"
                  aria-label="Search projects"
                  placeholder="Search projects..."
                  value={projectQuery}
                  onChange={(e) => setProjectQuery(e.target.value)}
                  // Enter here would submit the whole review.
                  onKeyDown={(e) => e.key === 'Enter' && e.preventDefault()}
                />
              )}

              <div className="project-options">
                {visibleProjects.map((p) => (
                  <label key={p}>
                    <input type="checkbox" checked={projects.includes(p)} onChange={() => toggleProject(p)} />
                    {p}
                  </label>
                ))}
                {/* Never filtered out: it is the way in for a project the search did not find. */}
                <label>
                  <input type="checkbox" id="project-other" checked={otherChecked} onChange={(e) => setOtherChecked(e.target.checked)} />
                  Other (project not on the list)
                </label>
              </div>
              {errorText('projects')}

              {otherChecked && (
                <>
                  <label htmlFor="otherProject">Project name *</label>
                  <input type="text" id="otherProject" className={control('otherProject')} value={otherProject} onChange={(e) => setOtherProject(e.target.value)} maxLength={200} required {...invalid('otherProject')} />
                  {errorText('otherProject')}
                </>
              )}
            </fieldset>

            <div className="form-group">
              <label htmlFor="rating">Overall Satisfaction Rating *</label>
              <select id="rating" name="rating" className="form-control" value={formData.rating} onChange={handleChange} required>
                <option value="5">Excellent - 5 Stars</option>
                <option value="4">Good - 4 Stars</option>
                <option value="3">Average - 3 Stars</option>
                <option value="2">Poor - 2 Stars</option>
                <option value="1">Terrible - 1 Star</option>
              </select>
            </div>

            <div className="form-group">
              <label htmlFor="message">Detailed Review *</label>
              <textarea id="message" name="message" className={control('message')} value={formData.message} onChange={handleChange} placeholder="Tell us what you liked and how we can improve..." required {...invalid('message')}></textarea>
              {errorText('message')}
            </div>

            {submitError && (
              <p className="error-text" role="alert">
                {submitError}
              </p>
            )}

            <button type="submit" className="submit-btn" disabled={isSending}>
              {isSending ? 'Submitting...' : 'Submit Review'}
            </button>
          </form>
        </div>
      </div>
    </div>
  );
}
