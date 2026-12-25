import { parseDocument } from 'yaml'
import { isQuirkyYamlTextWithinLimit, MAX_QUIRKY_YAML_ALIAS_COUNT } from './quirky-yaml-file-limit'
import { isQuirkyYamlConversionWithinLimit } from './quirky-yaml-merge-expansion'

export function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? // SAFETY: a non-null, non-array object is only ever read by string key, as unknown values.
      (value as Record<string, unknown>)
    : null
}

/** The top-level mapping of a `quirky.yaml`; null when it is not valid or is past the limits. */
export function readQuirkyYamlRecord(content: string): Record<string, unknown> | null {
  if (!isQuirkyYamlTextWithinLimit(content)) {
    return null
  }
  try {
    const document = parseDocument(content, {
      keepSourceTokens: false,
      merge: true,
      logLevel: 'silent',
      prettyErrors: false,
      uniqueKeys: true
    })
    if (document.errors.length > 0 || !isQuirkyYamlConversionWithinLimit(document)) {
      return null
    }
    return asRecord(document.toJS({ maxAliasCount: MAX_QUIRKY_YAML_ALIAS_COUNT }))
  } catch {
    return null
  }
}
