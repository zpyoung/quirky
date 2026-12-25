const MAX_LISTED_ERRORS = 20
const MAX_ERROR_LENGTH = 300

/** Validation errors short enough to answer with; a broken spec can hold thousands. */
export function listViewErrors(errors: readonly string[]): string[] {
  const listed = errors
    .slice(0, MAX_LISTED_ERRORS)
    .map((error) =>
      error.length > MAX_ERROR_LENGTH ? `${error.slice(0, MAX_ERROR_LENGTH)}...` : error
    )
  const rest = errors.length - listed.length
  return rest > 0 ? [...listed, `and ${rest} more`] : listed
}
