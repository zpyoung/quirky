export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

type Scalar = string | number

/** One OpenTelemetry value, or null for anything but text and plain numbers. */
function scalarOf(value: unknown): Scalar | null {
  if (!isRecord(value)) {
    return null
  }
  const { stringValue, intValue, doubleValue } = value
  if (typeof stringValue === 'string') {
    return stringValue
  }
  // 64-bit integers travel as text in OTLP/JSON.
  const number =
    typeof intValue === 'string' && /^-?\d{1,15}$/.test(intValue)
      ? Number(intValue)
      : (intValue ?? doubleValue)
  return typeof number === 'number' && Number.isFinite(number) ? number : null
}

/** The attributes this format names. The others are counted, and their names and values not read. */
export type AllowedAttributes = { values: ReadonlyMap<string, Scalar>; omitted: number }

/** Null when an allowed attribute is there twice or holds something else than text or a number. */
export function allowedAttributes(
  attributes: unknown,
  allowed: ReadonlySet<string>
): AllowedAttributes | null {
  const values = new Map<string, Scalar>()
  if (attributes === undefined || attributes === null) {
    return { values, omitted: 0 }
  }
  if (!Array.isArray(attributes)) {
    return null
  }
  let omitted = 0
  for (const one of attributes) {
    if (!isRecord(one) || typeof one.key !== 'string' || !allowed.has(one.key)) {
      omitted += 1
      continue
    }
    const value = scalarOf(one.value)
    if (value === null || values.has(one.key)) {
      return null
    }
    values.set(one.key, value)
  }
  return { values, omitted }
}
