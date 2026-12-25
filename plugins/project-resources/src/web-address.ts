import { addressHoldsCredential } from './address-credentials'
import { ReferenceRefusal } from './reference-refusal'

const MAX_ADDRESS_LENGTH = 4096

/**
 * Applies only the changes the URL standard guarantees keep the same page. The query, fragment,
 * trailing slash, scheme and `www.` stay, because each can lead somewhere else.
 */
export function normalizeWebAddress(input: string): URL {
  const text = input.trim()
  if (!text || text.length > MAX_ADDRESS_LENGTH || /\p{Cc}/u.test(text) || !URL.canParse(text)) {
    throw new ReferenceRefusal('invalid_address')
  }
  const url = new URL(text)
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw new ReferenceRefusal('unsupported_scheme')
  }
  if (addressHoldsCredential(url)) {
    throw new ReferenceRefusal('credentials_refused')
  }
  if (url.hash === '') {
    url.hash = ''
  }
  if (url.href.length > MAX_ADDRESS_LENGTH) {
    throw new ReferenceRefusal('invalid_address')
  }
  return url
}
