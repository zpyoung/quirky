// gh parses label flag values as CSV, so an unquoted comma splits one label into several.
export function ghLabelFlagValue(label: string): string {
  return /[,"]/.test(label) ? `"${label.replaceAll('"', '""')}"` : label
}
