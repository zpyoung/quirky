export function normalizeWorkspaceDirInput(value: string): string {
  const start = value.trimStart()
  // only trim before an absolute or home-relative path; other spaces can name real folders.
  return start.startsWith('/') || start === '~' || start.startsWith('~/') ? start : value
}
