import { tmpdir } from 'node:os'
import { realpath } from 'node:fs/promises'

export async function kittyTemporaryRoots(): Promise<string[]> {
  const roots = new Set<string>([tmpdir()])
  roots.add('/tmp')
  roots.add('/private/tmp')
  const canonicalRoots = await Promise.all(
    Array.from(roots).map((root) => realpath(root).catch(() => root))
  )
  return Array.from(new Set([...roots, ...canonicalRoots]))
}
