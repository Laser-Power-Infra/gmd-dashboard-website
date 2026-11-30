/**
 * Options for "Projects against which supply was maintained" on
 * /performance-review. The one source for both the page (the option list) and
 * POST /api/enquiry (which rejects a listed project that is not returned here).
 *
 * Empty for now: GMD supply history (client / project / contract) lives in
 * gmd-quotation-process and is not synced into this app's database, so there
 * is nothing to read. Until it is, reviewers name their project under "Other".
 *
 * Whatever this returns is shown to every visitor of a public page - decide
 * what may be published before wiring a source in.
 */
export async function getSupplyProjectOptions(): Promise<string[]> {
  return [];
}
