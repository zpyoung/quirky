// The summary of a coding report, drawn by the chat, against the words the agent gave. The view shows
// those words as they are, so anything Markdown would add or take away makes the two disagree.

import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it } from 'vitest'
import { adaptReport } from '../../../../../shared/harness-bridge/present-report'
import { ChatMarkdown } from '.'

const ASSETS = {
  openFile: () => {},
  resolveFiles: async () => ({}),
  resolveImages: async () => ({})
}

function drawnLines(markdown: string): { lines: string[]; markup: string } {
  const markup = renderToStaticMarkup(
    <ChatMarkdown text={markdown} onOpenLink={() => {}} assets={ASSETS} />
  )
  const lines = markup
    .split(/<li\b/)
    .slice(1)
    .map((line) =>
      line
        .split('</li>')[0]
        .replaceAll(/^[^>]*>|<[^>]*>/g, '')
        .replaceAll('&lt;', '<')
        .replaceAll('&gt;', '>')
        .replaceAll('&quot;', '"')
        .replaceAll('&#x27;', "'")
        .replaceAll('&amp;', '&')
        .trim()
    )
  return { lines, markup }
}

it.each([
  '[x] Security review passed',
  '[ ] Approve the release',
  '# Big',
  '> Quoted',
  '- Another list',
  '1. First',
  '--- Rule',
  'Rename breaks __init__.py and pkg/__main__.py:4',
  '~~never~~ called, *maybe* or **surely**',
  'Costs $5 or $x$, and \\(y\\) or \\[z\\]',
  'See a.ts:100:5 and cache:key:value',
  'Fails when a==b or c==d',
  'It returns &amp; and Map<string, number>',
  'Half a ` tick',
  'Says [[checked:run-1]] of itself'
])('draws the words of %j and nothing else', (text) => {
  const adapted = adaptReport({
    template: 'review.v1',
    title: 'Review',
    data: { items: [{ id: 'r-1', label: text, evidence: text }], risks: [text], gaps: [text] }
  })
  if (!adapted.ok) {
    throw new Error(JSON.stringify(adapted.errors))
  }
  const { lines, markup } = drawnLines(adapted.summary)
  expect(lines).toEqual([`r-1 · unrated · ${text} — file not known — ${text}`, text, text])
  expect(markup).not.toMatch(/<(?:input|h\d|blockquote|ol|hr|strong|em|del|mark|a)\b|katex/)
})
