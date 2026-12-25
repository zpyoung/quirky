/** Where the rows from `from` on that fit into so many bytes of JSON end. At least one always fits. */
export function fittingEnd(rows: readonly unknown[], from: number, room: number): number {
  let end = from
  for (let size = 0; end < rows.length; end += 1) {
    size += Buffer.byteLength(JSON.stringify(rows[end]))
    if (size > room && end > from) {
      break
    }
  }
  return end
}
