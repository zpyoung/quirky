import { DIGEST, isName, matches } from './wire-values.js'

const LABEL_LIMIT = 200

/** Marks every line, so no saved text can read as something Quirky says. */
export function asSavedData(text) {
  return `| ${text.replace(/\r\n|[\n\r\u2028\u2029]/g, (separator) => `${separator}| `)}`
}

/** A name from another owner on one line, or null when nothing of it is left. */
export function frozenInputLabel(value) {
  if (typeof value !== 'string') {
    return null
  }
  const line = value.replace(/[\p{Cc}\p{Zl}\p{Zp}\s]+/gu, ' ').trim()
  const label = [...line].slice(0, LABEL_LIMIT).join('').trimEnd()
  return isName(label) ? label : null
}

/** What the owning host's answer means for a handoff. Null when it can't be read. */
export function frozenInputFound(ref, answer, digestOf) {
  const value = answer?.ok === true ? answer.value : null
  const found = {
    audience: 'worker',
    collection: false,
    grant: 'active',
    digest: null,
    text: null,
    reference: null,
    problem: null
  }
  switch (value?.status) {
    case 'ok': {
      const { revision, salt, label, text, completeness } = value
      if (!isName(revision) || !matches(salt, DIGEST) || typeof text !== 'string') {
        return null
      }
      const digest = digestOf(`${salt}\0${text}`)
      return revision === ref.revision && digest === ref.digest
        ? {
            ...found,
            digest,
            text,
            label: frozenInputLabel(label) ?? undefined,
            ...(['partial', 'unknown'].includes(completeness) ? { completeness } : {})
          }
        : { ...found, problem: 'content_changed' }
    }
    case 'mismatch':
      return { ...found, problem: 'content_changed' }
    case 'withdrawn':
      return { ...found, grant: 'withdrawn' }
    case 'expired':
    case 'deleted':
      return { ...found, problem: value.status }
    case 'missing':
      return found
    default:
      return null
  }
}
