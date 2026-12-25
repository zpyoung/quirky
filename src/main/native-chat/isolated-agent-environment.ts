const KEPT_NAMES: ReadonlySet<string> = new Set([
  'PATH',
  'HOME',
  'USER',
  'LOGNAME',
  'SHELL',
  'TMPDIR',
  'LANG',
  'TERM',
  'HTTP_PROXY',
  'HTTPS_PROXY',
  'ALL_PROXY',
  'NO_PROXY',
  'http_proxy',
  'https_proxy',
  'all_proxy',
  'no_proxy',
  'NODE_EXTRA_CA_CERTS',
  'SSL_CERT_FILE',
  'SSL_CERT_DIR',
  'CURL_CA_BUNDLE',
  'REQUESTS_CA_BUNDLE',
  'GIT_SSL_CAINFO'
])

/** What an isolated agent gets of `env`: a fixed list, and `agentNames`, its own sign-in among them. */
export function isolatedAgentEnvironment(
  env: Readonly<Record<string, string>>,
  agentNames: readonly string[]
): { env: Record<string, string>; removedNames: string[] } {
  const isKept = (name: string) =>
    KEPT_NAMES.has(name) || name.startsWith('LC_') || agentNames.includes(name)
  return {
    env: Object.fromEntries(Object.entries(env).filter(([name]) => isKept(name))),
    removedNames: Object.keys(env)
      .filter((name) => !isKept(name))
      .sort()
  }
}
