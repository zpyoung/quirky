/**
 * Text that `evidenceBlock` shows unchanged, for a quote to be checked against. Only the bracket
 * goes: dropping the whole tag would let an unclosed one hide what follows it.
 */
export function evidenceText(body: string): string {
  return body.replace(/<(?=\/?\s*evidence-)/gi, '[removed]')
}

// the nonce is unguessable, so evidence cannot forge a closing tag; stripping evidence-like tags is belt and braces
export function evidenceBlock(nonce: string, name: string, body: string): string {
  const safe = body.replace(/<\/?\s*evidence-[^>]*>?/gi, '[removed]')
  return `<evidence-${nonce} name="${name}">\n${safe}\n</evidence-${nonce}>`
}
