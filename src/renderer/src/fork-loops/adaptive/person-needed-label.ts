import { translate } from '@/i18n/i18n'
import type { PersonNeeded } from '../../../../shared/fork-loops/person-needed-text'
import { rubricSourceLabel } from './rubric-evidence-text'

/** What a person has to do before the loop's rubric can be judged. */
export function personNeededLabel(needed: PersonNeeded): string {
  switch (needed.problem) {
    case 'not-chosen':
      return translate(
        'fork.loops.adaptive.personNeeded.notChosen',
        "{{source}}: a criterion needs this evidence, but the rubric doesn't include it. Add it, then resume.",
        { source: rubricSourceLabel(needed.source) }
      )
    case 'too-large':
      return translate(
        'fork.loops.adaptive.personNeeded.tooLarge',
        '{{source}}: this evidence is too large for the judge. Make it smaller or choose other evidence, then resume.',
        { source: rubricSourceLabel(needed.source) }
      )
    case 'not-a-picture':
      return translate(
        'fork.loops.adaptive.personNeeded.notPicture',
        "A screenshot isn't a PNG, JPEG or WebP picture. Replace it, then resume."
      )
    case 'unreadable':
      return translate(
        'fork.loops.adaptive.personNeeded.unreadable',
        "{{source}}: Quirky couldn't read this evidence. Repair it or choose other evidence, then resume.",
        { source: rubricSourceLabel(needed.source) }
      )
    case 'not-a-file':
      return translate(
        'fork.loops.adaptive.personNeeded.notFile',
        "{{source}}: the path doesn't lead to an ordinary file. Put a file there or change the path, then resume.",
        { source: rubricSourceLabel(needed.source) }
      )
    case 'not-text':
      return translate(
        'fork.loops.adaptive.personNeeded.notText',
        "A file isn't plain text, so the judge can't read it. Replace it or change the path, then resume."
      )
    case 'outside-workspace':
      return translate(
        'fork.loops.adaptive.personNeeded.outsideWorkspace',
        '{{source}}: the path leads outside the workspace or into its .git folder. Choose a file in the workspace, then resume.',
        { source: rubricSourceLabel(needed.source) }
      )
    case 'loop-notes':
      return translate(
        'fork.loops.adaptive.personNeeded.loopNotes',
        "{{source}}: this is one of the loop's own notes, which the judge never reads. Choose another file, then resume.",
        { source: rubricSourceLabel(needed.source) }
      )
    case 'judge-disagrees':
      return translate(
        'fork.loops.adaptive.personNeeded.judgeDisagrees',
        'The judge gave different answers about the same work. Check the work yourself, then change it or the rubric and resume.'
      )
    case 'pictures-missed':
      return translate(
        'fork.loops.adaptive.personNeeded.picturesMissed',
        "The judge didn't see every screenshot. Use fewer or smaller ones, then resume."
      )
    case 'other':
      return translate(
        'fork.loops.adaptive.personNeeded.other',
        "The rubric can't be judged until you settle this: {{words}}. Then resume.",
        { words: needed.words }
      )
  }
}
