export type SpecSection = { id: string; title: string; body: string }

const FENCE = /^\s*(```|~~~)/
const HEADING = /^##\s+(.+?)\s*#*\s*$/

function slugOf(title: string): string {
  return title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
    .replace(/-+$/g, '')
}

/**
 * The spec's `##` sections, each with the id its comments are pinned under: the id of the step
 * section with the same title when the agent posted one, else one made from the title. Lines
 * inside a code fence never start a section; text before the first heading belongs to none.
 */
export function splitSpecSections(
  markdown: string,
  known: readonly { id: string; title: string }[]
): SpecSection[] {
  const found: { title: string; lines: string[] }[] = []
  let fenced = false
  for (const line of markdown.split('\n')) {
    if (FENCE.test(line)) {
      fenced = !fenced
    }
    const heading = fenced ? null : HEADING.exec(line)
    if (heading?.[1]) {
      found.push({ title: heading[1], lines: [] })
    } else {
      found.at(-1)?.lines.push(line)
    }
  }
  const used = new Set<string>()
  return found.map((section, index) => {
    const match = known.find(
      (entry) => entry.title.trim().toLowerCase() === section.title.trim().toLowerCase()
    )
    const base = match?.id ?? (slugOf(section.title) || `section-${index + 1}`)
    let id = base
    for (let attempt = 2; used.has(id); attempt += 1) {
      id = `${base}-${attempt}`
    }
    used.add(id)
    return { id, title: section.title, body: section.lines.join('\n').trim() }
  })
}
