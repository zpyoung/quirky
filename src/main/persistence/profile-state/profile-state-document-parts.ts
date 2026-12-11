import { isRecord } from './profile-state-document-validation'

// Arrays and scalars are leaves. Depth counts object keys from the domain root.

export function profileStatePartDepth(domain: string): number | undefined {
  switch (domain) {
    case 'workspaceSession':
      return 2
    case 'workspaceSessionsByHostId':
      return 3
    case 'worktreeMeta':
    case 'worktreeMetaByIdentity':
    case 'worktreeIdentityAliases':
      return 1
    default:
      return undefined
  }
}

export type ProfileStateDocumentPart = {
  key: string
  path: readonly string[]
  payload: string
}

export function splitProfileStateDocument(
  domain: string,
  payload: string,
  value: unknown
): ProfileStateDocumentPart[] | undefined {
  const depth = profileStatePartDepth(domain)
  if (depth === undefined || !isRecord(value) || Object.keys(value).length === 0) {
    return undefined
  }
  const parts: ProfileStateDocumentPart[] = []
  function visit(current: unknown, path: string[], remaining: number): void {
    if (remaining > 0 && isRecord(current)) {
      const keys = Object.keys(current)
      if (keys.length > 0) {
        for (const key of keys) {
          visit(current[key], [...path, key], remaining - 1)
        }
        return
      }
    }
    parts.push({ key: JSON.stringify(path), path, payload: JSON.stringify(current) })
  }
  visit(value, [], depth)

  // Preserve exact bytes (including noncanonical JSON) when the split cannot round-trip.
  let offset = 0
  for (const chunk of profileStateDocumentChunks(parts)) {
    if (!payload.startsWith(chunk, offset)) {
      return undefined
    }
    offset += chunk.length
  }
  return offset === payload.length ? parts : undefined
}

/** Depth-first parts, in SQLite ordinal order, render the original document without a value tree. */
export function* profileStateDocumentChunks(
  parts: Iterable<ProfileStateDocumentPart>
): Iterable<string> {
  yield '{'
  let open: readonly string[] = []
  let first = true
  for (const { path, payload } of parts) {
    let common = 0
    while (common < open.length - 1 && common < path.length - 1 && open[common] === path[common]) {
      common++
    }
    if (open.length > common + 1) {
      yield '}'.repeat(open.length - common - 1)
    }
    if (!first) {
      yield ','
    }
    for (let index = common; index < path.length - 1; index++) {
      yield `${JSON.stringify(path[index])}:{`
    }
    yield `${JSON.stringify(path.at(-1))}:`
    yield payload
    open = path
    first = false
  }
  yield '}'.repeat(Math.max(1, open.length))
}
