/** Only an immutable full commit ID can fence a merge or identify a provider read. */
export function normalizePRHeadSha(value: unknown): string | undefined {
  return typeof value === 'string' && /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i.test(value)
    ? value.toLowerCase()
    : undefined
}
