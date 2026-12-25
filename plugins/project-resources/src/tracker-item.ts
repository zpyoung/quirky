export const TRACKER_PROVIDERS = ['github', 'gitlab', 'linear', 'jira'] as const
export type TrackerProvider = (typeof TRACKER_PROVIDERS)[number]
export type TrackerItem = {
  provider: TrackerProvider
  itemType: 'issue' | 'pr' | 'mr'
  /** The same string Quirky's `getWorkspaceReferenceIdentity` gives a linked item. */
  identity: string
  url: string
  name: string
  /** False when the address shows only part of the item, such as a pull request's files. */
  whole: boolean
}

type Route = Pick<TrackerItem, 'provider' | 'itemType' | 'name' | 'whole'> & { path: string }

const HOST_PROVIDERS: Readonly<Record<string, TrackerProvider>> = {
  'github.com': 'github',
  'gitlab.com': 'gitlab',
  'linear.app': 'linear'
}
const LINEAR_KEY = /^(?=[A-Za-z0-9_]*[A-Za-z])[A-Za-z0-9][A-Za-z0-9_]*-\d+$/
const JIRA_KEY = /^[A-Za-z][A-Za-z0-9_]*-\d+$/
const JIRA_ROUTE_START = /^(.*?)(?:\/jira\/(?!secure\/|projects\/)|\/secure\/|(?=\/projects\/))/i

function linearRoute(url: URL): Route | null {
  const match = /^\/([^/]+)\/issue\/([^/]+)(?:\/[^/]+)?\/?$/.exec(url.pathname)
  if (url.host !== 'linear.app' || !match) {
    return null
  }
  const [organization, key] = [decodeURIComponent(match[1]), decodeURIComponent(match[2])]
  if (!/^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(organization) || !LINEAR_KEY.test(key)) {
    return null
  }
  const name = key.toUpperCase()
  const path = `/${organization.toLowerCase()}/issue/${name}`
  return { provider: 'linear', itemType: 'issue', name, path, whole: true }
}

function jiraKey(url: URL): { key: string; site: string } | null {
  const browse = /^(.*)\/browse\/([^/]+)\/*$/i.exec(url.pathname)
  if (browse) {
    return { key: browse[2], site: browse[1] }
  }
  const start = JIRA_ROUTE_START.exec(url.pathname)
  if (!start) {
    return null
  }
  const rest = url.pathname.slice(start[0].length)
  const key =
    /(?:^|\/)projects\/[^/]+\/issues\/([^/]+)\/*$/i.exec(rest)?.[1] ??
    url.searchParams.get('selectedIssue')
  return key ? { key, site: start[1] } : null
}

function jiraRoute(url: URL): Route | null {
  const found = url.pathname.includes('/repos/') ? null : jiraKey(url)
  if (!found || !JIRA_KEY.test(found.key)) {
    return null
  }
  const cloud = /\.(atlassian\.net|jira\.com)$/i.test(url.hostname)
  const trimmed = found.site.replace(/\/+$/, '')
  const site = cloud && /^\/jira$/i.test(trimmed) ? '' : trimmed
  const name = found.key.toUpperCase()
  // Other sites also use /browse/, so only an exact key on an unknown host counts.
  const whole = cloud || found.key === name
  return { provider: 'jira', itemType: 'issue', name, path: `${site}/browse/${name}`, whole }
}

function itemNumber(text: string): number | null {
  const number = Number(text)
  return Number.isSafeInteger(number) && number > 0 ? number : null
}

function gitlabRoute(url: URL): Route | null {
  const path = url.pathname.replace(/\/-\/issues\/incident\/(?=\d)/, '/-/issues/')
  const match = /^\/(.+)\/-\/(merge_requests|issues|work_items)\/(\d+)(\/.*)?$/.exec(path)
  const number = match && itemNumber(match[3])
  if (!number || url.hostname === 'github.com' || url.hostname === 'linear.app') {
    return null
  }
  const review = match[2] === 'merge_requests'
  return {
    provider: 'gitlab',
    itemType: review ? 'mr' : 'issue',
    name: `${match[1]}${review ? '!' : '#'}${number}`,
    path: `/${match[1]}/-/${match[2]}/${number}`,
    whole: match[4] === undefined
  }
}

function githubRoute(url: URL, provider: TrackerProvider | undefined): Route | null {
  const match = /^\/([^/]+\/[^/]+)\/(pull|issues)\/(\d+)(\/.*)?$/.exec(url.pathname)
  const number = match && itemNumber(match[3])
  if (!number || url.hostname === 'linear.app' || url.hostname === 'gitlab.com') {
    return null
  }
  // On an unknown host, /issues/N alone does not say which service this is.
  if (match[2] === 'issues' && url.hostname !== 'github.com' && provider !== 'github') {
    return null
  }
  return {
    provider: 'github',
    itemType: match[2] === 'pull' ? 'pr' : 'issue',
    name: `${match[1]}#${number}`,
    path: `/${match[1]}/${match[2]}/${number}`,
    whole: match[4] === undefined
  }
}

function identityPath({ provider, path }: Route): string {
  switch (provider) {
    case 'github':
      return path.toLowerCase()
    case 'gitlab':
      // GitLab serves one issue at both /-/issues/N and /-/work_items/N.
      return path.toLowerCase().replace(/\/-\/work_items\/(\d+)$/, '/-/issues/$1')
    default:
      return path
  }
}

/** Mirrors `src/shared/workspace-reference-identity.ts`, which a packed plugin can't import. */
export function readTrackerItem(address: URL, provider?: TrackerProvider): TrackerItem | null {
  const url = new URL(address)
  url.pathname = url.pathname.replace(/\/+$/, '')
  if (url.hostname.startsWith('www.') && HOST_PROVIDERS[url.hostname.slice(4)]) {
    url.hostname = url.hostname.slice(4)
  }
  const known = HOST_PROVIDERS[url.hostname]
  const expected = known ?? provider
  let route: Route | null
  try {
    route =
      linearRoute(url) ??
      (!expected || expected === 'jira' ? jiraRoute(url) : null) ??
      gitlabRoute(url) ??
      githubRoute(url, expected)
  } catch {
    return null
  }
  if (!route || (known && route.provider !== known) || (provider && route.provider !== provider)) {
    return null
  }
  url.search = ''
  url.hash = ''
  url.pathname = route.path
  return {
    provider: route.provider,
    itemType: route.itemType,
    identity: JSON.stringify([
      route.provider,
      route.itemType,
      url.host,
      identityPath({ ...route, path: url.pathname })
    ]),
    url: url.href,
    name: route.name,
    whole: route.whole
  }
}
