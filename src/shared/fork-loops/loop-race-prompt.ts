const RACE_RULES = [
  'Work only in the folder you were started in. Change files there and nothing else.',
  'Do not push, publish, or change anything in another folder or on another service.',
  'Finish the work in this one turn and leave the result in the files. They are checked afterwards.'
].join('\n')

/**
 * What one worker is told: the loop's task and its own hint. It never hears of other workers, of
 * earlier results or of the loop's markers, which nobody reads here.
 */
export function composeRacePrompt({ body, hint }: { body: string; hint: string | null }): string {
  return [RACE_RULES, body, ...(hint ? [`Approach to take: ${hint}`] : [])].join('\n\n')
}
