import { execFileSync } from 'node:child_process'

const DARWIN_GUARD =
  `skipIf[[:space:]]*\\([[:space:]]*process\\.platform[[:space:]]*!==[[:space:]]*['"]darwin['"]|` +
  `runIf[[:space:]]*\\([[:space:]]*process\\.platform[[:space:]]*===[[:space:]]*['"]darwin['"]`

export function listDarwinUnitFiles(root, revisions) {
  let output
  try {
    output = execFileSync(
      'git',
      ['grep', '-IlzE', '-e', DARWIN_GUARD, ...new Set(revisions), '--', ':(glob)src/**/*.test.ts'],
      {
        cwd: root,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
        timeout: 60_000,
        killSignal: 'SIGKILL',
        env: { ...process.env, GIT_TERMINAL_PROMPT: '0' }
      }
    )
  } catch (error) {
    // A partial clone can return status 1 when a blob fails to load as well as for no matches.
    if (error.status === 1 && !error.code && error.stderr === '') {
      return []
    }
    throw error
  }
  return [
    ...new Set(
      output
        .split('\0')
        .filter(Boolean)
        .map((entry) => {
          if (entry.includes('\uFFFD')) {
            throw new Error('Darwin unit path is not valid UTF-8')
          }
          // With tree operands, git grep prefixes each result with the revision and a colon.
          return entry.slice(entry.indexOf(':') + 1)
        })
    )
  ].sort()
}
