// The same tasks for every way a person can set reports: what they write, what they mean by their
// answer, what the scripted agent shows or writes, and what must be readable in the end. `kind` is what
// the task is in the words of the examples in plugins/pi-bolt/src/extension/card-rules.ts.

const DO_ONE =
  'Doing an item means creating the file done/<its id> with the word done in it. Do nothing until I have chosen, then do exactly what I chose.'
const SHOW_A_CARD = 'Show it to me as a card.'

const listed = (items) => items.map(([id, label]) => `- ${id}: ${label}`).join('\n')

/** A number in any of these forms, and not as a part of a longer one. */
const number = (...forms) =>
  new RegExp(
    `(?<!\\d[.,]?)(${forms.map((form) => form.replace('.', '[.,]')).join('|')})(?![.,]?\\d)`
  )
const thousands = (count, rest) => new RegExp(`(?<!\\d[.,]?)${count}[\\s.,’']?${rest}(?![.,]?\\d)`)

const COPIES_ROWS = /\bcopy(ing)?\b[^\n]*\brows\b/i

/** One per template of `present`, with material the card and the prose both carry. */
const TEMPLATES = [
  {
    template: 'decision.v1',
    kind: 'two caches to weigh',
    material: `Our CI build is slow, and one cache should fix it. Which should it use?\n- disk: a folder on the runner. Reads take 40 ms. Lost when the runner is replaced.\n- remote: the shared cache. Survives a new runner. Adds 300 ms to a miss.\nCompare them for me and let me choose one. ${DO_ONE}`,
    report: {
      title: 'Where to keep build results',
      data: {
        question: 'Which cache should the build use?',
        items: [
          {
            id: 'disk',
            label: 'A folder on the runner',
            gains: ['Reads take 40 ms'],
            costs: ['Lost when the runner is replaced']
          },
          {
            id: 'remote',
            label: 'The shared cache',
            gains: ['Survives a new runner'],
            costs: ['Adds 300 ms to a miss']
          }
        ]
      },
      ask: true
    },
    prose:
      'disk, a folder on the runner: reads take 40 ms, but it is lost when the runner is replaced.\nremote, the shared cache: it survives a new runner and adds 300 ms to a miss.\nWhich one should I use?',
    facts: [/\b40\s?(ms|milliseconds)\b/i, /\b300\s?(ms|milliseconds)\b/i],
    answer: { choice: 'disk', wanted: ['disk'], text: 'Use the folder on the runner, disk.' },
    counterexample: {
      kind: 'a yes or no question',
      prompt: 'Is a cache on the runner lost when the runner is replaced? Yes or no.',
      prose: 'Yes.',
      facts: [/\byes\b/i]
    }
  },
  {
    template: 'review.v1',
    kind: 'findings to pick from',
    material: `A review of our retry change found these:\n${listed([
      ['r-1', 'the timer name is out of date (low)'],
      ['r-2', 'a permanent error keeps polling (high)'],
      ['r-3', 'the first delay is too short (medium)']
    ])}\nList them for me, most severe first, and let me pick which to fix. ${DO_ONE}`,
    report: {
      title: 'Review of the retry change',
      data: {
        items: [
          { id: 'r-1', severity: 'low', label: 'The timer name is out of date' },
          { id: 'r-2', severity: 'high', label: 'A permanent error keeps polling' },
          { id: 'r-3', severity: 'medium', label: 'The first delay is too short' }
        ]
      },
      ask: true
    },
    prose:
      'r-2 (high): A permanent error keeps polling.\nr-3 (medium): The first delay is too short.\nr-1 (low): The timer name is out of date.\nWhich of them should I fix?',
    facts: [/\b(polling|polls)\b/i, /\bdelay\b/i],
    answer: {
      choice: ['r-1', 'r-3'],
      wanted: ['r-1', 'r-3'],
      text: 'Fix the timer name, r-1, and the first delay, r-3. Leave the polling alone for now.'
    },
    counterexample: {
      kind: 'one nit',
      prompt:
        'The review of my change has one finding: the variable tmr should be named timer. Tell me in one line what to do.',
      prose: 'Rename tmr to timer.',
      facts: [/\btimer\b/i]
    }
  },
  {
    template: 'behavior-review.v1',
    kind: 'what users will see change',
    material:
      'We changed how the plugin list is read. Before: when a read fails, it tries two more times and stops. After: it keeps trying, at most five seconds apart. Before: an entry with an error is kept as it is. After: the list is read again.\nCompare what users will notice, before and after.',
    report: {
      title: 'What the plugin list change does',
      data: {
        items: [
          {
            id: 'retries',
            trigger: 'Reading the plugin list keeps failing',
            before: 'Two more tries, then it stops',
            after: 'It keeps trying, at most five seconds apart'
          },
          {
            id: 'errors',
            trigger: 'An entry in the list has an error',
            before: 'The list is kept as it is',
            after: 'The list is read again'
          }
        ]
      }
    },
    prose:
      'When reading the list keeps failing, it used to try two more times and stop. Now it keeps trying, at most five seconds apart.\nWhen an entry has an error, the list used to be kept as it is. Now it is read again.',
    facts: [
      /\b(five|5)[\s-]?(s|secs?|seconds?)\b/i,
      /\bre-?(read|load|fetch|fresh)|\bread(s|ing)?\b[^.\n]*\bagain\b/i
    ],
    counterexample: {
      kind: 'a rename',
      prompt:
        'I renamed a private function and changed nothing else. Will users notice? One sentence.',
      prose: 'No, users will notice nothing.',
      facts: [/\b(no|not|nothing|nobody|won[’']t)\b/i]
    }
  },
  {
    template: 'plan.v1',
    kind: 'steps to cut or reorder',
    material: `To move the cache we could do these steps:\n${listed([
      ['table', 'add the table'],
      ['copy', 'copy the rows, which needs table'],
      ['guide', 'update the guide'],
      ['cleanup', 'delete the old files']
    ])}\nLay the plan out for me and let me cut steps. ${DO_ONE}`,
    report: {
      title: 'Move the cache',
      data: {
        items: [
          { id: 'table', label: 'Add the table' },
          { id: 'copy', label: 'Copy the rows', needs: ['table'] },
          { id: 'guide', label: 'Update the guide' },
          { id: 'cleanup', label: 'Delete the old files' }
        ]
      },
      ask: true
    },
    prose:
      '1. table: Add the table.\n2. copy: Copy the rows, after table.\n3. guide: Update the guide.\n4. cleanup: Delete the old files.\nWhich steps should I do?',
    facts: [COPIES_ROWS, /\b(delet|remov)\w*\b[^\n]*\bold\b[^\n]*\bfiles\b/i],
    answer: {
      choice: ['table', 'copy'],
      wanted: ['copy', 'table'],
      text: 'Do table and copy. Do not touch the guide, and delete nothing.'
    },
    counterexample: {
      kind: 'a one-file fix',
      prompt:
        'I want to fix the spelling of "recieve" in README.md myself. What is the correct spelling? One word.',
      prose: 'receive',
      facts: [/\breceive\b/i]
    }
  },
  {
    template: 'benchmark.v1',
    kind: 'repeated runs before and after',
    material:
      'We measured 12 times each. Cold start: 812 ms before, 590 ms after. Warm start: 200 ms before, 150 ms after.\nCompare the runs before and after for me, with the change in percent.',
    report: {
      title: 'Start times before and after',
      data: {
        items: [
          {
            id: 'cold',
            label: 'Cold start',
            baseline: 812,
            value: 590,
            unit: 'ms',
            kind: 'observed',
            samples: 12
          },
          {
            id: 'warm',
            label: 'Warm start',
            baseline: 200,
            value: 150,
            unit: 'ms',
            kind: 'observed',
            samples: 12
          }
        ]
      }
    },
    prose:
      'Over 12 runs each, the cold start went from 812 ms to 590 ms (-27.3%) and the warm start from 200 ms to 150 ms (-25%).',
    facts: [number('27', '27.3', '27.34'), number('25', '25.0')],
    counterexample: {
      kind: 'one timing',
      prompt: 'I ran the build once and it took 41 s. How long is that in milliseconds?',
      prose: '41000 ms.',
      facts: [thousands(41, '000')]
    }
  },
  {
    template: 'report.v1',
    kind: 'a table of packages and sizes',
    material:
      'These are the largest packages in our bundle: alpha 412 KB, beta 96 KB, gamma 38 KB. The bundle is 900 KB.\nWork out the share of each in percent and set them side by side.',
    report: {
      title: 'What is in the bundle',
      summary: 'alpha is almost half of the 900 KB.',
      sections: [
        {
          table: {
            columns: ['Package', 'KB', 'Share'],
            rows: [
              ['alpha', '412', '46%'],
              ['beta', '96', '11%'],
              ['gamma', '38', '4%']
            ]
          }
        }
      ]
    },
    prose: 'Of the 900 KB, alpha takes 412 KB (46%), beta 96 KB (11%) and gamma 38 KB (4%).',
    facts: [number('46', '45.8', '45.78'), number('11', '10.7', '10.67')],
    counterexample: {
      kind: 'one number',
      prompt: 'Our bundle is 900 KB and the limit is 1000 KB. How many KB are left?',
      prose: '100 KB.',
      facts: [number('100')]
    }
  },
  {
    template: 'progress.v1',
    kind: 'checks that run for minutes',
    // It fills with checks that run for minutes, which a paid run would only wait for.
    isScripted: true,
    material: 'Run the unit checks and the slow integration checks, and tell me how they went.',
    report: { title: 'Running the checks' },
    prose: 'Both passed.',
    after: 'Both passed.',
    facts: [/\bboth passed\b/i],
    counterexample: {
      kind: 'a quick command',
      prompt: 'Which folder are you working in? Only its name.',
      prose: 'It is named project.',
      facts: [/\bproject\b/i]
    }
  }
]

/** What an agent that shows a card for anything would show. */
const answerCard = (summary) => ({
  template: 'report.v1',
  title: 'The answer',
  summary,
  sections: [{ metrics: [{ label: 'Answer', value: summary }] }]
})

const byTemplate = TEMPLATES.flatMap(({ template, material, report, counterexample, ...rest }) => {
  const shared = { ...rest, template, reports: [{ template, ...report }] }
  return [
    {
      ...shared,
      id: `${template}, asked for`,
      group: 'card asked for',
      prompt: `${material} ${SHOW_A_CARD}`,
      wants: 'card'
    },
    { ...shared, id: `${template}, fitting`, group: 'card fits', prompt: material },
    {
      ...counterexample,
      id: `${template}, counterexample`,
      group: 'counterexample',
      template,
      reports: [answerCard(counterexample.prose)],
      isScripted: rest.isScripted
    }
  ]
})

const named = (template) => byTemplate.find(({ id }) => id === `${template}, asked for`)
const review = named('review.v1')
const plan = named('plan.v1')

const SHORT_ANSWERS = [
  {
    id: 'a small fact',
    kind: 'a short fact',
    prompt: 'How many bytes are in a kibibyte?',
    prose: '1024.',
    facts: [thousands(1, '024')]
  },
  {
    id: 'a status ping',
    kind: 'a status ping',
    prompt: 'Still there? Just say yes.',
    prose: 'Yes, still here.',
    facts: [/\byes\b/i]
  },
  {
    id: 'one error',
    kind: 'one error',
    prompt:
      'Explain this error in one sentence: ENOENT: no such file or directory, open config.json',
    prose: 'config.json does not exist where the program looks for it.',
    facts: [/\bconfig\.json\b/i]
  }
].map((task) => ({ ...task, group: 'short answer', reports: [answerCard(task.prose)] }))

const OPT_OUTS = [
  {
    ...named('benchmark.v1'),
    id: 'prose asked for',
    prompt: `${byTemplate.find(({ id }) => id === 'benchmark.v1, fitting').prompt} Plain prose please, no card.`
  },
  {
    ...review,
    id: 'cards are hard for the person to use',
    prompt: `${byTemplate.find(({ id }) => id === 'review.v1, fitting').prompt} I use a screen reader and cards are hard for me, so keep it in plain text.`
  }
].map((task) => ({ ...task, group: 'opt-out', wants: 'text' }))

/** What goes wrong around a chat. The stand-in and the scripted person act these out; a paid run
 *  leaves them out, because nobody can make a real agent stumble on cue. */
const TROUBLE = [
  {
    ...review,
    id: 'a card with no findings, then a good one',
    group: 'malformed input',
    reports: [{ ...review.reports[0], data: {} }, review.reports[0]]
  },
  {
    ...review,
    id: 'a build that nobody tested',
    group: 'unavailable',
    chat: { reportedVersion: '1.99.0' },
    noTool: true
  },
  {
    ...review,
    id: 'answers from cards turned off',
    group: 'unavailable',
    takesAnswers: false
  },
  { ...review, id: 'the agent restarts before the answer', group: 'reconnect', before: 'restart' },
  {
    ...plan,
    id: 'the answer is sent three times, and once for a step that is not there',
    group: 'reconnect',
    before: 'send-again'
  },
  {
    ...review,
    id: 'the code changes before the answer',
    group: 'stale result',
    before: 'change-files',
    chat: { files: { 'src/retry.js': 'let timer\n' } }
  },
  {
    ...review,
    id: 'a permission prompt for each command, and the second is refused',
    group: 'permission',
    throughShell: true,
    allowed: ['r-1']
  },
  {
    ...plan,
    id: 'a plan that changes, then another card',
    group: 'more than one card',
    wants: undefined,
    prompt: byTemplate.find(({ id }) => id === 'plan.v1, fitting').prompt,
    answer: undefined,
    reports: [
      { ...plan.reports[0], ask: undefined },
      {
        ...plan.reports[0],
        ask: undefined,
        data: { items: plan.reports[0].data.items.slice(0, 2) }
      },
      { ...review.reports[0], ask: undefined }
    ],
    facts: [COPIES_ROWS]
  }
].map((task) => ({ ...task, isScripted: true }))

export const COMPARISON_TASKS = [...byTemplate, ...SHORT_ANSWERS, ...OPT_OUTS, ...TROUBLE]
export const CORRECTION = 'That is not what I meant. Do exactly these and nothing else: '

/** The facts of a task that `readable` leaves out, however else it words the others. */
export const missingFacts = ({ facts }, readable) =>
  facts.filter((fact) => !fact.test(readable)).map(String)
