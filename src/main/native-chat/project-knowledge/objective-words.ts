const LEFT_OUT = new Set(
  'about after again also and any are because been before but can could did does done don for from get has have here how into its just let like make may more most much must new not now off one only onto other our out over please same should some such than that the their them then there these they this those too under use used uses using very was way were what when where which while who why will with work would you your'.split(
    ' '
  )
)
const UNSPACED = /^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]+$/u

/** Text without spaces between its words is compared two characters at a time. */
function pairs(run: string): string[] {
  const characters = Array.from(run)
  return characters.slice(1).map((character, index) => `${characters[index]}${character}`)
}

function plainWords(run: string): string[] {
  return [run, ...run.split(/(?<=[\p{Ll}\p{N}])(?=\p{Lu})/u)]
    .map((word) => word.toLowerCase())
    .filter((word) => word.length > 2 && !LEFT_OUT.has(word) && !/^\d+$/.test(word))
    .map((word) => (word.length > 4 ? word.replace(/(?<!s)s$/, '') : word))
}

/** The words that say what something is about, each once: no small words, and no plurals. */
export function objectiveWords(text: string): string[] {
  const runs = text.match(/[\p{L}\p{N}]+/gu) ?? []
  return [...new Set(runs.flatMap((run) => (UNSPACED.test(run) ? pairs(run) : plainWords(run))))]
}
