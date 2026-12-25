// Reads Pi's events, whose fields can differ between builds, without trusting their shape.

export function member(value: unknown, name: string): unknown {
  return typeof value === 'object' && value !== null && Object.hasOwn(value, name)
    ? Reflect.get(value, name)
    : undefined
}

export function text(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined
}

export function list(value: unknown): readonly unknown[] {
  return Array.isArray(value) ? value : []
}

export function amount(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined
}

export function matching(value: unknown, pattern: RegExp): string | undefined {
  const found = text(value)
  return found !== undefined && pattern.test(found) ? found : undefined
}
