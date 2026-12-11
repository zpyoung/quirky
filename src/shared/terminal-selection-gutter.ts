/**
 * Remove the common left gutter painted by terminal apps, preserving relative indentation
 * and line endings. A selection that includes column-zero text stays unchanged.
 */
export function stripTerminalSelectionGutter(selection: string): string {
  const lines = selection.split('\n')
  let gutter = Infinity
  for (const line of lines) {
    // xterm expands tabs into cells and normalizes nonbreaking spaces when copying.
    const indent = line.search(/[^ ]/)
    // a blank Windows row still has its carriage return after splitting on LF.
    if (indent === -1 || (indent === line.length - 1 && line[indent] === '\r')) {
      continue
    }
    if (indent === 0) {
      return selection
    }
    gutter = Math.min(gutter, indent)
  }
  if (gutter === Infinity) {
    return selection
  }
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    const end = line.endsWith('\r') ? line.length - 1 : line.length
    lines[i] = line.slice(Math.min(gutter, end))
  }
  return lines.join('\n')
}
