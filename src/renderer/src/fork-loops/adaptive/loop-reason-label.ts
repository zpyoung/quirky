import { translate } from '@/i18n/i18n'
import type { LoopReason } from '../../../../shared/fork-loops/loop-reason-text'
import { pauseDetailLabel, pauseReasonLabel } from '../pause-reason-label'
import { rubricSourceLabel } from './rubric-evidence-text'
import { rubricSetupProblemText } from './rubric-setup-problem-label'

/** Why a check, a judge or the budget said no, and what a person has to do about it. */
export function loopReasonLabel(reason: LoopReason): string {
  switch (reason.problem) {
    case 'not-chosen':
      return translate(
        'fork.loops.adaptive.personNeeded.notChosen',
        "{{source}}: a criterion needs this evidence, but the rubric doesn't include it. Add it, then resume.",
        { source: rubricSourceLabel(reason.source) }
      )
    case 'too-large':
      return translate(
        'fork.loops.adaptive.personNeeded.tooLarge',
        '{{source}}: this evidence is too large for the judge. Make it smaller or choose other evidence, then resume.',
        { source: rubricSourceLabel(reason.source) }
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
        { source: rubricSourceLabel(reason.source) }
      )
    case 'not-a-file':
      return translate(
        'fork.loops.adaptive.personNeeded.notFile',
        "{{source}}: the path doesn't lead to an ordinary file. Put a file there or change the path, then resume.",
        { source: rubricSourceLabel(reason.source) }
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
        { source: rubricSourceLabel(reason.source) }
      )
    case 'loop-notes':
      return translate(
        'fork.loops.adaptive.personNeeded.loopNotes',
        "{{source}}: this is one of the loop's own notes, which the judge never reads. Choose another file, then resume.",
        { source: rubricSourceLabel(reason.source) }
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
        { words: reason.words }
      )
    case 'criterion-failed':
      return translate('fork.loops.adaptive.judgment.reason.mandatoryFailed', '{{name}} failed.', {
        name: reason.name
      })
    case 'criterion-unjudged':
      return translate(
        'fork.loops.adaptive.judgment.reason.mandatoryUnknown',
        "{{name}} couldn't be judged.",
        { name: reason.name }
      )
    case 'constraint-failed':
      return translate(
        'fork.loops.adaptive.judgment.reason.constraintFailed',
        'The constraint {{name}} failed.',
        { name: reason.name }
      )
    case 'constraint-unmeasured':
      return translate(
        'fork.loops.adaptive.judgment.reason.constraintUnknown',
        "The constraint {{name}} wasn't measured.",
        { name: reason.name }
      )
    case 'too-few-passed':
      return translate(
        'fork.loops.adaptive.judgment.reason.scoredBelowMinimum',
        'Too few scored criteria passed.'
      )
    case 'too-few-judged':
      return translate(
        'fork.loops.adaptive.judgment.reason.scoredMinimumUnknown',
        'Too few scored criteria could be judged.'
      )
    case 'rubric-unusable':
      return translate('fork.loops.adaptive.judgment.reason.other', "The rubric couldn't be used.")
    case 'evidence-absent':
      return translate(
        'fork.loops.adaptive.reason.evidenceAbsent',
        "{{source}}: the judge needs this evidence, but it isn't there yet.",
        { source: rubricSourceLabel(reason.source) }
      )
    case 'evidence-unusable':
      return translate(
        'fork.loops.adaptive.reason.evidenceUnusable',
        "{{source}}: the judge couldn't use this evidence.",
        { source: rubricSourceLabel(reason.source) }
      )
    case 'setup':
      return rubricSetupProblemText(reason.setup)
    case 'judge-failed':
      return translate('fork.loops.adaptive.reason.judgeFailed', "The judge didn't answer.")
    case 'judge-interrupted':
      return translate(
        'fork.loops.adaptive.reason.judgeInterrupted',
        'The judge was stopped before it answered.'
      )
    case 'answer-unreadable':
      return translate(
        'fork.loops.adaptive.reason.answerUnreadable',
        "The judge's answer couldn't be used."
      )
    case 'pictures-dropped':
      return translate(
        'fork.loops.adaptive.judgment.missedPictures',
        "An answer was dropped, because the judge didn't get to see every picture."
      )
    case 'answers-differ':
      return translate('fork.loops.adaptive.judgment.disagreement', 'Repeated calls disagreed.')
    case 'judge-unsure':
      return translate('fork.loops.adaptive.reason.judgeUnsure', "The judge wasn't sure.")
    case 'not-judged':
      return translate('fork.loops.adaptive.reason.notJudged', "The judge didn't judge this.")
    case 'answer-unsupported':
      return translate(
        'fork.loops.adaptive.reason.answerUnsupported',
        "The evidence doesn't back up the judge's answer."
      )
    case 'task-empty':
      return translate(
        'fork.loops.adaptive.reason.taskEmpty',
        'There is no task to judge the work against.'
      )
    case 'version-lost':
      return translate(
        'fork.loops.adaptive.reason.versionLost',
        "Quirky doesn't have the earlier version to compare with."
      )
    case 'version-failed':
      return translate(
        'fork.loops.adaptive.comparison.newerFailed',
        'This version failed the rubric.'
      )
    case 'version-unjudged':
      return translate(
        'fork.loops.adaptive.comparison.newerUnknown',
        "This version couldn't be judged against the rubric."
      )
    case 'earlier-failed':
      return translate(
        'fork.loops.adaptive.comparison.earlierFailed',
        'The earlier version failed the rubric.'
      )
    case 'earlier-unjudged':
      return translate(
        'fork.loops.adaptive.comparison.earlierUnknown',
        "The earlier version couldn't be judged against the rubric."
      )
    case 'workspace-unreadable':
      return translate(
        'fork.loops.adaptive.reason.workspaceUnreadable',
        "Quirky couldn't read the workspace."
      )
    case 'judgment-not-saved':
      return translate(
        'fork.loops.adaptive.reason.judgmentNotSaved',
        "Quirky couldn't save the judgment."
      )
    case 'limit-reached':
      return translate(
        'fork.loops.adaptive.reason.limitReached',
        'A limit of this loop is reached.'
      )
    case 'no-resets-left':
      return translate('fork.loops.adaptive.reason.noResetsLeft', 'No fresh starts are left.')
    case 'other-work-first':
      return translate(
        'fork.loops.adaptive.reason.otherWorkFirst',
        'Other work of this loop has to finish first.'
      )
    case 'loop-ended':
      return translate('fork.loops.adaptive.races.refusal.loopEnded', 'This loop has ended.')
    case 'loop-paused':
      return translate('fork.loops.adaptive.reason.loopPaused', 'This loop is paused.')
    case 'pause':
      return pauseReasonLabel(reason.reason)
    case 'pause-detail':
      return pauseDetailLabel(reason.code)
    case 'unnamed':
      return reason.words
  }
}
