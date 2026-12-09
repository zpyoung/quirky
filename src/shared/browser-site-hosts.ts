// Chase's sign-in script sends any Electron UA to its "System Requirements" page.
const CHROME_SHAPED_SITE_DOMAINS = ['chase.com']
// Coupang, Danawa and SSG answer a top-level Electron request UA with a 403 bot-block page.
const CHROME_SHAPED_TOP_LEVEL_DOMAINS = ['coupang.com', 'danawa.com', 'ssg.com']
// Teams' server sends Electron request UAs to a blank page; its page script accepts them.
const TEAMS_DOMAINS = ['teams.microsoft.com', 'teams.live.com', 'teams.cloud.microsoft'] as const
const TEAMS_HOSTS = new Set<string>(TEAMS_DOMAINS)

export const BROWSER_HEADER_REWRITE_HOSTS = {
  exact: TEAMS_DOMAINS,
  domains: [...CHROME_SHAPED_SITE_DOMAINS, ...CHROME_SHAPED_TOP_LEVEL_DOMAINS]
}

function matchesDomain(hostname: string, domains: readonly string[]): boolean {
  return domains.some((domain) => hostname === domain || hostname.endsWith(`.${domain}`))
}

/** `hostname` is lowercase. */
export function isChromeShapedSiteHost(hostname: string): boolean {
  return (
    matchesDomain(hostname, CHROME_SHAPED_SITE_DOMAINS) ||
    matchesDomain(hostname, CHROME_SHAPED_TOP_LEVEL_DOMAINS)
  )
}

export function isTeamsHost(hostname: string): boolean {
  return TEAMS_HOSTS.has(hostname)
}

export function isHeaderRewriteSiteHost(hostname: string): boolean {
  return isTeamsHost(hostname) || isChromeShapedSiteHost(hostname)
}
