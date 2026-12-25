/** Two steps are the same work when they used the same tool on what the trace says is the same thing. */
const keyOf = ({ type, name, operation, file }) => JSON.stringify([type, name, operation, file])

/**
 * Aligns the steps of two attempts by their longest common sequence. Ties keep the earlier step of
 * the first attempt, so an answer depends on the steps alone.
 */
export function diffSteps(first, second) {
  const [before, after] = [first, second].map((steps) => steps.map(keyOf))
  const width = after.length + 1
  const longest = new Uint32Array((before.length + 1) * width)
  for (let row = before.length - 1; row >= 0; row -= 1) {
    for (let column = after.length - 1; column >= 0; column -= 1) {
      longest[row * width + column] =
        before[row] === after[column]
          ? longest[(row + 1) * width + column + 1] + 1
          : Math.max(longest[(row + 1) * width + column], longest[row * width + column + 1])
    }
  }
  const diff = { same: 0, onlyFirst: [], onlySecond: [], outcomeChanged: [] }
  let row = 0
  let column = 0
  while (row < before.length && column < after.length) {
    if (before[row] === after[column]) {
      diff.same += 1
      if (first[row].outcome !== second[column].outcome) {
        diff.outcomeChanged.push([first[row].node, second[column].node])
      }
      row += 1
      column += 1
    } else if (longest[(row + 1) * width + column] >= longest[row * width + column + 1]) {
      diff.onlyFirst.push(first[row].node)
      row += 1
    } else {
      diff.onlySecond.push(second[column].node)
      column += 1
    }
  }
  diff.onlyFirst.push(...first.slice(row).map(({ node }) => node))
  diff.onlySecond.push(...second.slice(column).map(({ node }) => node))
  return diff
}
