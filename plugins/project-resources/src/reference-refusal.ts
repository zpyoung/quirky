export type RefusalCode =
  | 'invalid_argument'
  | 'invalid_address'
  | 'unsupported_scheme'
  | 'credentials_refused'
  | 'unsupported_tracker'
  | 'invalid_path'
  | 'unknown_workspace'
  | 'invalid_cursor'
  | 'not_found'
  | 'operation_reused'
  | 'already_removed'
  | 'already_in_collection'
  | 'name_in_use'
  | 'limit_reached'
  | 'lines_changed'
  | 'lines_too_large'
  | 'lines_secret'
  | 'file_unavailable'
  | 'already_saved'
  | 'capture_gone'
  | 'capture_unreadable'
  | 'other_project'
  | 'source_missing'
  | 'source_changed'
  | 'source_unavailable'
  | 'target_missing'
  | 'target_closed'
  | 'target_unavailable'
  | 'too_many_links'
  | 'start_changed'
  | 'start_expired'
  | 'start_unavailable'
  | 'start_too_large'
  | 'start_unresolved'
  | 'people_only'
  | 'other_workspace'
  | 'preset_changed'
  | 'preset_blocked'
  | 'workspace_not_opened'
  | 'copy_too_large'
  | 'copy_unreadable'
  | 'copy_protected'
  | 'copy_changed'
  | 'copy_remote'
  | 'copy_reference_only'
  | 'copy_limit'
  | 'copy_failed'
  | 'policy_unresolved'
  | 'suggestion_changed'
  | 'suggestion_expired'
  | 'suggestion_closed'

/** Messages never repeat the refused value, because it can hold a secret. */
const MESSAGES: Record<RefusalCode, string> = {
  invalid_argument: 'The request has missing or invalid fields.',
  invalid_address: 'Expected a full web address that starts with http:// or https://.',
  unsupported_scheme: 'Only http and https addresses can be saved.',
  credentials_refused: 'This looks like it contains a password, token or signed link.',
  unsupported_tracker: 'Expected the address of an issue, pull request or merge request.',
  invalid_path: 'Expected a path inside the project or workspace.',
  unknown_workspace: 'This workspace is not part of the project.',
  invalid_cursor: 'The page cursor is not valid. Start from the first page.',
  not_found: 'This item is not in the project.',
  operation_reused: 'This operation ID was already used for a different request.',
  already_removed: 'This resource was saved and then removed.',
  already_in_collection: 'This collection already has that resource.',
  name_in_use: 'Another collection in the project has this name.',
  limit_reached: 'This would pass a limit of the project or of the collection.',
  lines_changed: 'These lines changed after they were chosen.',
  lines_too_large: 'The file is too large to save some of its lines.',
  lines_secret: 'The file may hold secrets, so its lines cannot be saved.',
  file_unavailable: 'The chosen file or folder is not there now.',
  already_saved: 'The project already has this resource.',
  capture_gone: 'This review has ended. Pick the item again.',
  capture_unreadable: 'This version of the plugin cannot read what was picked.',
  other_project: 'This item belongs to a different project.',
  source_missing: 'The item is not there now.',
  source_changed: 'The item changed after it was picked.',
  source_unavailable: 'The plugin that holds the item did not answer for this project.',
  target_missing: 'What this should link to is not there now.',
  target_closed: 'This Workstream is closed. Reopen it before linking anything to it.',
  target_unavailable: 'Workstreams did not answer for this project.',
  too_many_links: 'One resource or collection can have 50 links.',
  start_changed: 'Something changed after you reviewed this. Preview it again.',
  start_expired: 'This preview is too old to start. Preview it again.',
  start_unavailable: 'This cannot be started there now.',
  start_too_large: 'The goal and the included text are too long to send together.',
  start_unresolved: 'It is not known whether this started. Check again before you cancel it.',
  people_only: 'Only people can use one of these. Let agents use it first.',
  other_workspace: 'One of these files is in another workspace.',
  preset_changed: 'Something changed after you reviewed this. Preview it again.',
  preset_blocked: 'Something that this preset requires is not available now.',
  workspace_not_opened: 'Open this workspace once first, so its setup and default tabs come first.',
  copy_too_large: 'This is too large for an exact copy.',
  copy_unreadable: 'Only plain text can be copied exactly.',
  copy_protected: 'This file may hold secrets, so it cannot be copied.',
  copy_changed: 'This changed while it was being copied. Try again.',
  copy_remote: 'This file is on another computer, so it cannot be copied exactly yet.',
  copy_reference_only: 'This can only be linked to. No exact copy of it can be kept.',
  copy_limit: 'This project already has 200 exact copies.',
  copy_failed: 'This could not be copied now.',
  policy_unresolved:
    'A required resource could not be supplied as reviewed. Resolve it before starting.',
  suggestion_changed: 'The suggestion or one of its sources changed after it was reviewed.',
  suggestion_expired: 'This suggestion has expired. Nothing was kept.',
  suggestion_closed: 'This suggestion was already decided, declined or removed.'
}

export class ReferenceRefusal extends Error {
  readonly code: RefusalCode

  constructor(code: RefusalCode) {
    super(MESSAGES[code])
    this.name = 'ReferenceRefusal'
    this.code = code
  }
}
