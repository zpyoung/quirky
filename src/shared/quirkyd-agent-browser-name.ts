export function quirkydAgentBrowserNativeName(
  platformName: NodeJS.Platform,
  architecture: string,
  linuxLibc: 'glibc' | 'musl' = 'glibc'
): string {
  const ext = ''
  const platformToken =
    platformName === 'linux' && linuxLibc === 'musl' ? 'linux-musl' : platformName
  return `agent-browser-${platformToken}-${architecture}${ext}`
}
