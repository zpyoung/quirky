import { fillText } from './test-commands-view.js'

const WAIT_LOCALES = {
  en: {
    liaison: 'Waiting for the liaison. Goes to you at {time}.',
    passing: 'Passing to you. It will show in Needs you shortly.',
    needsYou: 'Sent to you in Needs you.',
    unreachable: "Couldn't reach Needs you. Quirky will try again.",
    refused: 'You need to allow Workstreams to ask you.',
    notInNeedsYou: 'Waiting on you. Answer in Workstreams.',
    decisionId: 'Decision {id}'
  },
  es: {
    liaison: 'Esperando al enlace. Te llegará a las {time}.',
    passing: 'Pasando a ti. Aparecerá en Needs You en breve.',
    needsYou: 'Enviada a ti en Needs You.',
    unreachable: 'No se pudo acceder a Needs You. Quirky volverá a intentarlo.',
    refused: 'Debes permitir que Workstreams te pregunte.',
    notInNeedsYou: 'Esperando tu respuesta. Responde en Workstreams.',
    decisionId: 'Decisión {id}'
  },
  fr: {
    liaison: 'En attente de la liaison. Vous sera transmise à {time}.',
    passing: 'Transmission en cours. La question apparaîtra bientôt dans « Vous concerne ».',
    needsYou: 'Envoyée à vous dans « Vous concerne ».',
    unreachable: "Impossible d'atteindre « Vous concerne ». Quirky réessaiera.",
    refused: 'Vous devez autoriser Workstreams à vous poser des questions.',
    notInNeedsYou: 'En attente de votre réponse. Répondez dans Workstreams.',
    decisionId: 'Décision {id}'
  },
  ja: {
    liaison: 'リエゾンの回答を待っています。{time} にあなたに回ります。',
    passing: 'あなたに回しています。まもなく「対応が必要」に表示されます。',
    needsYou: '「対応が必要」に送りました。',
    unreachable: '「対応が必要」に接続できませんでした。Quirky が再試行します。',
    refused: 'Workstreams があなたに質問することを許可してください。',
    notInNeedsYou: 'あなたの回答を待っています。Workstreams で回答してください。',
    decisionId: '判断 {id}'
  },
  ko: {
    liaison: '연락 담당의 답변을 기다리는 중입니다. {time}에 나에게 넘어옵니다.',
    passing: '나에게 넘기는 중입니다. 곧 "확인 필요"에 표시됩니다.',
    needsYou: '"확인 필요"로 보냈습니다.',
    unreachable: '"확인 필요"에 연결하지 못했습니다. Quirky가 다시 시도합니다.',
    refused: 'Workstreams가 질문할 수 있도록 허용해야 합니다.',
    notInNeedsYou: '답변을 기다리고 있습니다. Workstreams에서 답변하세요.',
    decisionId: '결정 {id}'
  },
  zh: {
    liaison: '正在等待联络官。将于 {time} 转给你。',
    passing: '正在转给你。稍后会显示在“需要你”中。',
    needsYou: '已发送到“需要你”。',
    unreachable: '无法连接“需要你”。Quirky 将重试。',
    refused: '你需要允许 Workstreams 向你提问。',
    notInNeedsYou: '正在等待你回答。请在 Workstreams 中回答。',
    decisionId: '决定 {id}'
  }
}

export function pickWaitLocale(lang) {
  const short = String(lang || 'en')
    .slice(0, 2)
    .toLowerCase()
  return WAIT_LOCALES[short] || WAIT_LOCALES.en
}

function waitText(text, wait) {
  if (wait.responder === 'liaison') {
    const time = new Date(wait.respondBy).toLocaleTimeString([], {
      hour: '2-digit',
      minute: '2-digit'
    })
    return fillText(text.liaison, { time })
  }
  if (wait.state === 'awaiting-liaison') {
    return text.passing
  }
  return (
    { sent: text.needsYou, unreachable: text.unreachable, refused: text.refused }[wait.delivery] ??
    text.notInNeedsYou
  )
}

/** Who answers this stage's open question next, with the ID that matches it to its card. */
export function renderStageWait(el, lang, wait, stageId) {
  if (!wait || wait.stageId !== stageId || wait.state === 'settled') {
    return null
  }
  const text = pickWaitLocale(lang)
  return el('div', { className: 'run-wait', role: 'status' }, [
    el('span', { text: waitText(text, wait) }),
    el('span', {
      className: 'run-wait-id',
      text: fillText(text.decisionId, { id: wait.decisionId })
    })
  ])
}
