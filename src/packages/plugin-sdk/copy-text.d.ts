/**
 * Copies text from a panel, whose sandboxed frame can't use `navigator.clipboard`. Call it from the
 * user's own click. It answers false when nothing was copied.
 */
export declare function copyText(text: string): boolean
