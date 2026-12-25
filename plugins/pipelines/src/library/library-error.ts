export class LibraryError extends Error {
  constructor(
    readonly code:
      | 'invalid_id'
      | 'not_found'
      | 'already_exists'
      | 'revision_conflict'
      | 'external_edit_conflict'
      | 'invalid_definition',
    message: string,
    readonly details?: Record<string, unknown>
  ) {
    super(message)
    this.name = 'LibraryError'
  }
}
