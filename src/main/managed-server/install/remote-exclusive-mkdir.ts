/** Claims a lock directory without trusting mkdir alone to exclude concurrent callers. */
export function posixExclusiveMkdir(escapedDirectory: string): string {
  // uutils 0.2.2 mkdir can report success after losing an EEXIST race.
  return `mkdir ${escapedDirectory} 2>/dev/null && (set -C; : > ${escapedDirectory}/.mkdir-owner) 2>/dev/null`
}
