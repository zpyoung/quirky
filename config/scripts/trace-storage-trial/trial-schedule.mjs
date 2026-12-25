// A balanced Latin square for four arms.
const ORDERS = [
  [0, 1, 3, 2],
  [1, 2, 0, 3],
  [2, 3, 1, 0],
  [3, 0, 2, 1]
]

/** Every arm takes each position, and follows each other arm, equally often over four rounds. */
export const armsInRound = (arms, round) =>
  ORDERS[round % ORDERS.length].map((index) => arms[index])
