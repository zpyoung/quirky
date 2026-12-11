export type PdfFormBaseline = {
  bytes: Uint8Array
  sha256: string
}

/** A form's original bytes and unsaved field values. This renderer-only state never travels with a tab. */
export type PdfFormDraft = {
  baseline: PdfFormBaseline
  fields: ReadonlyMap<string, object> | null
  /** One viewer can change annotations at a time, including split views of one record. */
  writer: symbol | null
}
