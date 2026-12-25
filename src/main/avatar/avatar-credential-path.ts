const CREDENTIAL_NAMES: readonly RegExp[] = [
  /^\.(ssh|aws|gnupg|kube|azure|password-store)$/i,
  /^[._]netrc$/i,
  /^\.(git-credentials|npmrc|pypirc|pgpass|my\.cnf|envrc|vault-token|terraformrc)$/i,
  /^\.env(\.(?!(example|sample|template|defaults|dist)$).+)?$/i,
  /^(?!!|(.*\.)?(process|meta)\.env$).+\.env$/i,
  /^id_(rsa|dsa|ecdsa|ed25519)(?!.*\.pub$)/i,
  /\.(pem|key|p12|pfx|ppk|jks|keystore|kdbx)$/i,
  /^(\.?credentials|secrets|application_default_credentials)\.(json|ya?ml|toml|ini|tfrc\.json)$/i
]

const CREDENTIAL_PATHS: readonly RegExp[] = [
  /(^|\/)library\/keychains(\/|$)/i,
  /(^|\/)\.config\/(gh|gcloud|op)(\/|$)/i,
  /(^|\/)\.docker\/config\.json$/i,
  /(^|\/)\.codex\/auth\.json$/i,
  /(^|\/)\.(cargo|gem)\/credentials/i
]

/** What a wildcard is tried against; `credentials.json` is left out so `*.json` doesn't count. */
const FILE_SAMPLES: readonly string[] = [
  '.netrc',
  '.npmrc',
  '.pypirc',
  '.pgpass',
  '.git-credentials',
  '.env',
  '.env.local',
  'id_rsa',
  'id_ecdsa',
  'id_ed25519'
]
const FOLDER_SAMPLES: readonly string[] = [
  '.ssh',
  '.aws',
  '.gnupg',
  '.kube',
  '.azure',
  '.config',
  '.docker',
  '.codex',
  '.cargo'
]

const HOME_VARIABLE = /\$(HOME|\{HOME\})(?=\/|$)/g
const WORKING_FOLDER_VARIABLE = /\$(PWD|\{PWD\})(?=\/|$)/g
const EXPANSION = /[*?[{}]|\$[A-Za-z_{]/
const EXPANSION_TOKENS = /\$\{[^}]*\}|\$[A-Za-z_]\w*|\[[^\]]+\]|\*+|[\s\S]/g
const EVERYTHING = /^\*+$/
// both bound the work an agent-written pattern can cause
const MAX_WILDCARDS = 4
const MAX_NAME_LENGTH = 255

function spelledOut(word: string): string {
  return word.replace(HOME_VARIABLE, '~').replace(WORKING_FOLDER_VARIABLE, '.')
}

function expansionMayNameCredential(segment: string): boolean {
  if (EVERYTHING.test(segment)) {
    return false
  }
  if (segment.length > MAX_NAME_LENGTH) {
    return true
  }
  let source = ''
  let depth = 0
  let wildcards = 0
  for (const token of segment.match(EXPANSION_TOKENS) ?? []) {
    if (token.startsWith('*') || (token.length > 1 && token.startsWith('$'))) {
      wildcards += 1
      source += '.*'
    } else if (token === '?' || (token.length > 1 && token.startsWith('['))) {
      source += '.'
    } else if (token === '{') {
      wildcards += 1
      depth += 1
      source += '(?:'
    } else if (token === '}') {
      depth -= 1
      source += ')'
    } else if (token === ',' && depth > 0) {
      source += '|'
    } else {
      source += token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    }
    if (depth < 0 || wildcards > MAX_WILDCARDS) {
      return true
    }
  }
  if (depth !== 0) {
    return true
  }
  const pattern = new RegExp(`^${source}$`, 'i')
  const samples = /^[*?]/.test(segment) ? FILE_SAMPLES : [...FILE_SAMPLES, ...FOLDER_SAMPLES]
  return samples.some((sample) => pattern.test(sample))
}

function segmentNamesCredential(segment: string, expands: boolean): boolean {
  return (
    CREDENTIAL_NAMES.some((name) => name.test(segment)) ||
    // the shell never expands quoted whitespace into one of these names
    (expands &&
      !/\s/.test(segment) &&
      EXPANSION.test(segment) &&
      expansionMayNameCredential(segment))
  )
}

/**
 * True when a path names a file or folder that usually holds passwords or keys, or, when it is a
 * command word or glob that `expands`, could name one. Judged from the text alone, since the file
 * may be on another host.
 */
export function namesCredentialFile(word: string, expands: boolean): boolean {
  const spelled = spelledOut(word)
  // `-f.netrc` attaches a path to its flag, `HEAD:.env` and `--file=.env` to a prefix
  return [spelled, spelled.replace(/^-[A-Za-z]/, '')].some((text) =>
    text.split(/[:=]/).some((part) => {
      const segments = part.split('/').filter((segment) => segment !== '' && segment !== '.')
      return (
        segments.some((segment) => segmentNamesCredential(segment, expands)) ||
        CREDENTIAL_PATHS.some((location) => location.test(segments.join('/')))
      )
    })
  )
}

/** True when searching file contents from here would read a whole account's credential files. */
export function isAccountRoot(word: string): boolean {
  const spelled = spelledOut(word)
  const absolute = spelled.startsWith('/')
  const inHome = spelled.startsWith('~')
  const folders: string[] = []
  for (const segment of spelled.split('/')) {
    if (segment === '' || segment === '.') {
      continue
    }
    if (segment !== '..') {
      folders.push(segment.toLowerCase())
    } else if (inHome && folders.length === 1) {
      return true
    } else if (folders.length > 0 && folders.at(-1) !== '..') {
      folders.pop()
    } else if (!absolute) {
      folders.push('..')
    }
  }
  while (EVERYTHING.test(folders.at(-1) ?? '')) {
    folders.pop()
  }
  if (folders.length > 1 && folders.at(-1) === '.config') {
    folders.pop()
  }
  if (absolute) {
    // where macOS really keeps /Users
    const from = folders.slice(0, 3).join('/') === 'system/volumes/data' ? 3 : 0
    const [top, ...inside] = folders.slice(from)
    return (
      top === undefined ||
      (/^(users|home)$/.test(top) && inside.length <= 1) ||
      (top === 'root' && inside.length === 0)
    )
  }
  return inHome ? folders.length <= 1 : folders.length > 0 && folders.every((each) => each === '..')
}
