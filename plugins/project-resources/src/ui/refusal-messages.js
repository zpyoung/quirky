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
  unsupported_version: 'Update Project Resources to open this data.',
  read_only: 'Paired devices can view resources but not change them.'
}

export const refusalMessage = (code) =>
  MESSAGES[code] ?? "That didn't work. Check what you typed and try again."
