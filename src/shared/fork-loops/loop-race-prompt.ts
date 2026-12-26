export const RACE_RULES = [
  'Work only in the folder you were started in. Change files there and nothing else.',
  'Do not push, publish, or change anything in another folder or on another service.',
  'Finish the work in this one turn and leave the result in the files. They are checked afterwards.'
].join('\n')

type RaceTask = { body: string; hint: string | null }

/** The loop's task and one worker's own hint. */
export function raceTask({ body, hint }: RaceTask): string {
  return [body, ...(hint ? [`Approach to take: ${hint}`] : [])].join('\n\n')
}

/**
 * What one worker is told when the loop names no files or exact copies for it. It never hears of
 * other workers, of earlier results or of the loop's markers, which nobody reads here.
 */
export function composeRacePrompt(task: RaceTask): string {
  return [RACE_RULES, raceTask(task)].join('\n\n')
}
