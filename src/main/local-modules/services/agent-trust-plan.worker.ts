type Input =
  | {
      kind: 'append-folder'
      workspacePath: string
      trusted: { path: string; canonicalPath: string }[]
    }
  | { kind: 'cursor-slug'; workspacePath: string }

type Output =
  | { kind: 'append-folder'; add: boolean; next: string[] }
  | { kind: 'cursor-slug'; slug: string }

/** Standalone twin of the agent trust planning; a worker cannot import it. */
export function run(input: Input): Output {
  if (input.kind === 'cursor-slug') {
    const slug = input.workspacePath
      .replace(/[^a-zA-Z0-9]/g, '-')
      .replace(/-+/g, '-')
      .replace(/^-+|-+$/g, '')
    return { kind: 'cursor-slug', slug }
  }
  const paths = input.trusted.map((entry) => entry.path)
  if (input.trusted.some((entry) => entry.canonicalPath === input.workspacePath)) {
    return { kind: 'append-folder', add: false, next: paths }
  }
  return { kind: 'append-folder', add: true, next: [...paths, input.workspacePath] }
}
