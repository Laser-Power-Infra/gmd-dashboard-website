import { after } from 'next/server';
import { z } from 'zod';

import { otherProducts } from '@/data/otherProducts';
import { valvesData } from '@/data/valves';
import { recordEnquiry, retryPending } from '@/lib/enquiryStore';
import { prisma } from '@/lib/prisma';
import { getSupplyProjectOptions } from '@/lib/supplyProjects';

import { enquirySchema, type EnquiryInput } from './schema';

/**
 * POST /api/enquiry
 *
 * Enquiry shapes, discriminated by `kind`:
 *   - "quote"  the site-wide Get a Quote modal
 *   - "valve"  the inquiry form on a valve detail page
 *   - "review" the /performance-review form
 *   - "contact", "complaint", "amc"  the /contact, /complaints and /apply-amc forms
 *
 * Contact fields are validated with zod; the product is re-resolved from
 * data/valves.ts and data/otherProducts.ts by id, and the pressure/operation
 * the browser sends must be one this product actually offers. Nothing the
 * client calls the product is used in the email.
 *
 * The enquiry is saved through lib/enquiryStore.ts and only then emailed, so a
 * server with no ENQUIRY_* credentials still keeps every enquiry.
 */

const MAX_PER_HOUR = 5;

function resolveValve(valveId: string) {
  const valve = valvesData.find((v) => v.id === valveId) ?? otherProducts.find((p) => p.id === valveId);
  if (!valve) return null;

  // Accessories carry no pressure/operation - ValveDetailPage defaults them the same way.
  const pressure = 'pressure' in valve && valve.pressure?.length ? valve.pressure : [];
  const operation =
    'operation' in valve && valve.operation?.length ? valve.operation.map((op) => op.split(' (')[0]) : ['Manual'];

  return {
    name: valve.name,
    category: valve.category || 'Other Accessories',
    catalogueSize: valve.size || 'Various',
    pressure,
    operation,
  };
}

function quoteBody(data: Extract<EnquiryInput, { kind: 'quote' }>) {
  return [
    'New quotation request from the website.',
    '',
    `Name:     ${data.name}`,
    `Company:  ${data.company || '-'}`,
    `Email:    ${data.email}`,
    `Phone:    ${data.phone}`,
    `Valve:    ${data.valveType}`,
    `Quantity: ${data.quantity}`,
    '',
    'Message:',
    data.message || '-',
    '',
    `Received: ${new Date().toISOString()}`,
  ].join('\n');
}

const FORM_TEXT = {
  contact: ['Message', 'New message from the Contact page.'],
  complaint: ['Complaint', 'New complaint from the website.'],
  amc: ['AMC application', 'New AMC application from the website.'],
} as const;

function formBody(data: Extract<EnquiryInput, { kind: 'contact' | 'complaint' | 'amc' }>) {
  return [
    FORM_TEXT[data.kind][1],
    '',
    `Name:     ${data.name}`,
    ...(data.company ? [`Company:  ${data.company}`] : []),
    `Email:    ${data.email}`,
    `Phone:    ${data.phone}`,
    ...(data.kind === 'complaint' ? [`Invoice / order no: ${data.invoiceNumber || '-'}`] : []),
    ...(data.kind === 'amc' ? [`Valves:   ${data.valveTypes}`] : []),
    '',
    'Message:',
    data.message || '-',
    '',
    `Received: ${new Date().toISOString()}`,
  ].join('\n');
}

export async function POST(request: Request) {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return Response.json({ ok: false, error: 'Malformed request body.' }, { status: 400 });
  }

  const parsed = enquirySchema.safeParse(body);
  if (!parsed.success) {
    return Response.json({ ok: false, errors: z.flattenError(parsed.error).fieldErrors }, { status: 400 });
  }

  const data = parsed.data;

  // The same person can send a few forms an hour; more is a script, and each one reaches a WhatsApp group.
  const recent = await prisma.enquiry
    .count({ where: { createdAt: { gte: new Date(Date.now() - 60 * 60_000) }, OR: [{ email: data.email }, { phone: data.phone }] } })
    .catch(() => 0);
  if (recent >= MAX_PER_HOUR) {
    return Response.json({ ok: false, error: 'We already have your messages and will contact you shortly.' }, { status: 429 });
  }

  let subject: string;
  let text: string;

  if (data.kind === 'quote') {
    subject = `Quote request: ${data.valveType} x${data.quantity} - ${data.name}`;
    text = quoteBody(data);
  } else if (data.kind === 'contact' || data.kind === 'complaint' || data.kind === 'amc') {
    subject = `${FORM_TEXT[data.kind][0]}: ${data.name}${data.company ? `, ${data.company}` : ''}`;
    text = formBody(data);
  } else if (data.kind === 'review') {
    // Same rule as products: a listed project must be one the server offers.
    const known = await getSupplyProjectOptions();
    if (data.projects.some((p) => !known.includes(p))) {
      return Response.json({ ok: false, errors: { projects: ['Unknown project. Use Other to name it.'] } }, { status: 400 });
    }
    const projects = [...new Set(data.projects), ...(data.otherProject ? [`Other: ${data.otherProject}`] : [])];

    subject = `Performance review: ${data.rating}/5 - ${data.name}, ${data.company}`;
    text = [
      'New performance review from the website.',
      '',
      `Name:        ${data.name}`,
      `Designation: ${data.designation || '-'}`,
      `Company:     ${data.company}`,
      `Email:       ${data.email}`,
      `Contact no:  ${data.phone}`,
      `Rating:      ${data.rating} / 5`,
      '',
      'Projects against which supply was maintained:',
      ...projects.map((p) => `  - ${p}`),
      '',
      'Review:',
      data.message,
      '',
      `Received: ${new Date().toISOString()}`,
    ].join('\n');
  } else {
    const valve = resolveValve(data.valveId);
    if (!valve) {
      return Response.json({ ok: false, error: 'Unknown product.' }, { status: 400 });
    }
    // "Custom" is an explicit option on both selects; anything else must be on the product's own list.
    if (data.pressure && data.pressure !== 'Custom' && !valve.pressure.includes(data.pressure)) {
      return Response.json({ ok: false, error: 'Unknown pressure rating for this product.' }, { status: 400 });
    }
    if (data.operation && data.operation !== 'Custom' && !valve.operation.includes(data.operation)) {
      return Response.json({ ok: false, error: 'Unknown operation mode for this product.' }, { status: 400 });
    }

    subject = `Proposal request: ${valve.name} - ${data.name}`;
    text = [
      'New proposal request from a valve detail page.',
      '',
      `Name:       ${data.name}`,
      `Company:    ${data.company || '-'}`,
      `Email:      ${data.email}`,
      `Phone:      ${data.phone}`,
      '',
      `Product:    ${valve.name} (${valve.category}, id ${data.valveId})`,
      `Catalogue:  ${valve.catalogueSize}`,
      `Size asked: ${data.valveSize}`,
      `Pressure:   ${data.pressure || '-'}`,
      `Operation:  ${data.operation || '-'}`,
      '',
      'Requirements:',
      data.message || '-',
      '',
      `Received: ${new Date().toISOString()}`,
    ].join('\n');
  }

  after(() => retryPending().catch((err) => console.error('[enquiry] retry of older enquiries failed:', err)));
  const { saved, sent } = await recordEnquiry({
    kind: data.kind,
    name: data.name,
    company: data.company,
    email: data.email,
    phone: data.phone,
    message: data.message,
    subject,
    details: text,
  });

  // Only a lost enquiry is an error to the customer: a saved row is enough.
  if (!saved && !sent.ok) {
    return Response.json(
      {
        ok: false,
        error:
          sent.reason === 'not-configured'
            ? 'Enquiries cannot be sent from this server yet. Please contact us directly so your request is not lost.'
            : 'We could not send your enquiry just now. Please try again, or contact us directly.',
      },
      { status: 503 }
    );
  }

  return Response.json({ ok: true });
}
