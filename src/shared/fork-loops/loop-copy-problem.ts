/** What `createHandoff` found wrong with an exact copy; `copy` names it by its number. */
export function copyProblem(reason: string, copy: string): string {
  switch (reason) {
    case 'required_grant_withdrawn':
      return `${copy} is no longer allowed`
    case 'required_grant_unknown':
      return `Quirky couldn't confirm that ${copy} is allowed`
    case 'required_expired':
      return `${copy} has expired`
    case 'required_deleted':
      return `${copy} was deleted`
    case 'required_content_changed':
      return `${copy} doesn't match what was approved`
    case 'required_content_unavailable':
      return `${copy} isn't available`
    default:
      return `${reason.replaceAll('_', ' ')} (${copy})`
  }
}
