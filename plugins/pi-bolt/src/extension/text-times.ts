const MONTH =
  '(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|June?|July?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)'
const DAY = '\\d{1,2}(?:st|nd|rd|th)?'

const TIMES = [
  /\b\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)?/g,
  // Dots only before a whole year, because 1.7.20 is a version.
  /\b\d{1,2}(?:\/\d{1,2}\/\d{2,4}|\.\d{1,2}\.\d{4})\b/g,
  new RegExp(`\\b(?:${MONTH}\\.? ${DAY}|${DAY} ${MONTH})\\b(?:,? \\d{4}\\b)?`, 'g'),
  /\b(?:Mon|Tue|Tues|Wed|Wednes|Thu|Thur|Thurs|Fri|Sat|Satur|Sun)(?:day)?\b/g,
  /\b\d{1,2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?: ?[AaPp]\.?[Mm]\b\.?)?/g,
  // Seconds or milliseconds since 1970.
  /\b1\d{9}(?:\d{3})?\b/g
]

/** `text` with every date and time in it written the same, so two that differ in nothing else match. */
export function textWithoutTimes(text: string): string {
  return TIMES.reduce((rest, time) => rest.replace(time, '<time>'), text)
}
