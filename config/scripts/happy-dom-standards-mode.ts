// Why: happy-dom documents carry neither a doctype nor compatMode, so KaTeX (which reads
// compatMode at import) warns about quirks mode in every DOM suite that reaches the chat
// renderer. Give it a standards doctype and derive compatMode from it, as a browser does.

type DoctypeLike = { name: string; publicId: string; systemId: string }

/** Standards mode unless the doctype triggers quirks (limited-quirks still reads as standards). */
export function compatModeForDoctype(doctype: DoctypeLike | null): 'CSS1Compat' | 'BackCompat' {
  if (!doctype || doctype.name.toLowerCase() !== 'html') {
    return 'BackCompat'
  }
  const publicId = doctype.publicId.toLowerCase()
  if (!publicId || publicId.includes('xhtml')) {
    return 'CSS1Compat'
  }
  if (publicId.includes('html 4.01') && doctype.systemId) {
    return 'CSS1Compat'
  }
  return 'BackCompat'
}

/** Give the document a standards doctype when missing and teach its Document prototype to report compatMode from it. */
export function installHappyDomStandardsMode(): boolean {
  const document = globalThis.document
  if (!document) {
    return false
  }
  if (!document.doctype) {
    document.insertBefore(
      document.implementation.createDocumentType('html', '', ''),
      document.documentElement
    )
  }
  if ('compatMode' in document) {
    return true
  }
  // globalThis.Document is a sibling subclass of the HTMLDocument instance behind
  // `document`, so patch the prototype that owns `doctype` in its own chain instead.
  let prototype = Object.getPrototypeOf(document)
  while (prototype && !Object.getOwnPropertyDescriptor(prototype, 'doctype')) {
    prototype = Object.getPrototypeOf(prototype)
  }
  if (!prototype) {
    return false
  }
  Object.defineProperty(prototype, 'compatMode', {
    configurable: true,
    enumerable: true,
    get(this: Document) {
      return compatModeForDoctype(this.doctype)
    }
  })
  return true
}

installHappyDomStandardsMode()
