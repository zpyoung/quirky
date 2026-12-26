const MESSAGES = {
  invalid_address: 'Enter a full web address that starts with http:// or https://.',
  unsupported_scheme: 'Only http and https addresses can be saved.',
  credentials_refused:
    "This looks like it contains a password, token or signed link, so it wasn't saved.",
  not_found: 'This resource was already removed.',
  already_removed: 'This resource was already removed.',
  already_in_collection: 'This collection already has that resource.',
  name_in_use: 'Another collection here has this name. Choose a different one.',
  limit_reached:
    'A project or folder can have 100 collections, and a collection can hold 500 resources.',
  invalid_path: "This path can't be saved.",
  unknown_workspace: 'This checkout is no longer part of the project.',
  lines_changed: 'These lines changed after you chose them. Choose them again.',
  lines_too_large:
    'This file is too large to save lines from. To save the whole file, clear the selection and run the command again.',
  lines_secret:
    "This file may hold secrets, so lines from it can't be saved. To save the whole file, clear the selection and run the command again.",
  file_unavailable: "This file or folder isn't there now. Choose it again.",
  already_saved: 'This project already has that file or folder saved.',
  capture_gone: 'This review has ended. Pick what you want to save again.',
  capture_unreadable: 'Update Project Resources to save this.',
  other_project: 'This can only be saved to the project it belongs to.',
  source_missing: "This isn't there any more, so it can't be saved or opened.",
  source_changed: 'This changed after you picked it. Pick it again.',
  source_unavailable:
    "The plugin this belongs to didn't answer. Check that it is on and has access to this project.",
  target_missing: "This isn't there any more, so nothing can link to it.",
  target_closed: 'This Workstream is closed. Reopen it before you link anything to it.',
  target_unavailable:
    "Workstreams didn't answer. Check that it is on and has access to this project.",
  too_many_links: 'One resource or collection can have 50 links.',
  start_changed: 'Something changed after you reviewed this. Preview it again.',
  start_expired: 'This preview is too old to start. Preview it again.',
  start_unavailable:
    "This can't be started there now. Try again, or choose another place or agent.",
  start_too_large:
    'The goal and the saved text are too long to send together. Shorten the goal or include less.',
  start_unresolved: "It isn't known whether this started. Check it before you cancel it.",
  preset_changed: 'Something changed after you reviewed this. Preview it again.',
  policy_unresolved:
    'A required resource could not be supplied as reviewed. Resolve its policy or budget, then preview again.',
  suggestion_changed:
    'This suggestion or one of its sources changed since it was shown. Read it again.',
  suggestion_expired: 'This suggestion has expired, so nothing was kept.',
  suggestion_closed: 'This suggestion was already accepted, declined or removed.',
  preset_blocked:
    "A required entry isn't available now, so nothing was opened. Preview the preset again.",
  workspace_not_opened: 'Open this workspace once first, so its setup and default tabs come first.',
  people_only: 'Only people can use one of these. Choose Let agents use this first.',
  other_workspace:
    'One of these files is in another workspace. Start there, or save the project file.',
  copy_too_large: 'This is too large for an exact copy. Save the lines you need instead.',
  copy_unreadable: 'Only plain text can be copied exactly.',
  copy_protected: "This file may hold secrets, so it can't be copied.",
  copy_changed: 'This changed while Quirky was copying it. Try again.',
  copy_remote: "This file is on another computer, so Quirky can't copy it exactly yet.",
  copy_reference_only: "Quirky can only link to this. It can't keep an exact copy of it.",
  copy_limit: 'This project already has 200 exact copies. Delete one first.',
  copy_failed: "Quirky couldn't copy this now. Try again.",
  unsupported_version: 'Update Project Resources to open this data.',
  read_only: 'Paired devices can view resources but not change them.'
}

export const refusalMessage = (code) =>
  MESSAGES[code] ?? "That didn't work. Check what you typed and try again."
