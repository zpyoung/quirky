import { execFileSync } from 'node:child_process'
import { pathToFileURL } from 'node:url'
import { resolvePullRequestDiffBase } from './git-pull-request-diff-base.mjs'
import { isDocsOnlyPath } from './pr-code-change-scope.mjs'

const TEST_ENTRY = /^(?:src|config\/scripts|tests\/(?:tools|e2e))\/.+\.test\.(?:tsx?|mjs)$/
const RENDERER_ONLY =
  /^src\/renderer\/src\/(?:assets|components|hooks|lib|store)\/.+\.(?:tsx?|js|css|svg|png|webp|woff2?)$/
const DARWIN_INPUT = 'darwin|mac[[:space:]_-]*os|isMac|platform|node:os'
const DARWIN_PATH = /darwin|mac[ _-]*os/i
const REGULAR_FILE_CHANGE =
  /^:(?:000000|100644|100755) (?:000000|100644|100755) [a-f0-9]+ [a-f0-9]+ [ADM]$/
// a blobless checkout fetches each searched blob on demand, so bound both the count and the wait.
const MAX_SEARCHED_PATHS = 50
const SEARCH_TIMEOUT_MS = 60_000

function git(root, args, options) {
  return execFileSync('git', args, {
    cwd: root,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    ...options
  })
}

export function shouldRunDarwinUnits(root, requestedBase, event = process.env.GITHUB_EVENT_NAME) {
  try {
    const base = resolvePullRequestDiffBase(root, requestedBase, event)
    if (!/^[a-f0-9]{40}$/.test(base ?? '')) {
      return true
    }
    const changes = git(root, ['diff', '--raw', '--no-renames', '-z', base, 'HEAD', '--']).split(
      '\0'
    )
    if (changes.pop() !== '' || !changes.length || changes.length % 2 !== 0) {
      return true
    }
    const paths = []
    for (let index = 0; index < changes.length; index += 2) {
      const status = changes[index]
      const path = changes[index + 1]
      if (!REGULAR_FILE_CHANGE.test(status) || path.includes('\uFFFD')) {
        return true
      }
      if (isDocsOnlyPath(path)) {
        continue
      }
      if (DARWIN_PATH.test(path) || !(TEST_ENTRY.test(path) || RENDERER_ONLY.test(path))) {
        return true
      }
      paths.push(`:(literal)${path}`)
    }
    if (!paths.length) {
      return false
    }
    if (paths.length > MAX_SEARCHED_PATHS) {
      return true
    }
    // Check both trees so removing a platform guard cannot make its own lane disappear.
    try {
      git(
        root,
        ['grep', '-q', '-I', '-i', '-E', '-e', DARWIN_INPUT, base, 'HEAD', '--', ...paths],
        {
          timeout: SEARCH_TIMEOUT_MS,
          killSignal: 'SIGKILL',
          env: { ...process.env, GIT_TERMINAL_PROMPT: '0' }
        }
      )
      return true
    } catch (error) {
      // git grep can exit 1 after failing to read a blob, which only stderr distinguishes.
      return !(error.status === 1 && !error.code && error.stderr === '')
    }
  } catch {
    return true
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  console.log(`run_macos=${shouldRunDarwinUnits(process.cwd(), process.argv[2])}`)
}
