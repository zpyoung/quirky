// English has no words of its own for causes, reasons and outcomes: the host sends them.
const RECOVERY_LOCALES = {
  en: {
    title: 'Why this run is waiting',
    causes: {},
    reasons: {},
    applied: {},
    refused: {},
    reconcile: 'Check again',
    retry: 'Run the check again',
    changed: 'This has already changed. Showing the current state.',
    stopElsewhere: 'Stop this run from the computer it runs on.',
    unheard: "Quirky didn't hear whether that worked. Check the state shown here.",
    stale: 'Last updated {time}. This may be out of date.',
    noAccess: 'You no longer have access to this run.',
    missing:
      "This host's Pipelines version can't explain recovery. Update it to see why work is waiting.",
    progress: 'Task progress: {stage}, {status}. Saved {time}.',
    files: 'Files: commit {commit} in {workspace}, {changes}, recorded {time}.',
    filesNone: 'Files: no commit recorded.',
    filesNote: "Quirky doesn't restore files.",
    clean: 'no uncommitted changes',
    uncommitted: 'with uncommitted changes',
    changesUnknown: 'uncommitted changes not checked',
    conversation: {
      bound: 'Conversation: session {id}.',
      unconfirmed: "Conversation: Quirky can't confirm which session has it.",
      none: 'Conversation: no session yet.',
      'not-tracked': 'Conversation: not tracked for this run.'
    },
    since: 'Since {time}.',
    scheduled: 'Next step at {time}.',
    overdue: 'The next step was due at {time} and has not happened.',
    wakeUnknown: "Quirky can't tell when the next step is.",
    tries: 'Tried {used} of {limit} times.',
    held: 'Other work is kept out of {workspace}.',
    heldElsewhere: 'Other work is kept out of its workspaces.',
    evidence: {
      'launch-receipt': 'Start receipt',
      question: 'Question',
      'check-result': 'Check result',
      'earlier-check': "Earlier stage's check",
      recheck: 'Repeated check',
      'release-receipt': 'Release receipt',
      session: 'Session'
    },
    evidenceState: {
      inaccessible: "{name}: can't be read from here",
      missing: '{name}: not found'
    },
    blockedFor: 'Waiting time: {value}',
    orphaned: 'Child tasks with no proof they stopped: {value}',
    unknownEffects: 'Requests with an unknown result: {value}',
    duplicates: 'Repeated answers ignored: {value}',
    notTracked: 'not tracked',
    unknown: 'unknown',
    omitted: '{count} more not shown.'
  },
  es: {
    title: 'Por qué espera esta ejecución',
    causes: {
      launch_pending: 'Esta etapa espera a que se inicie su agente.',
      launch_unconfirmed:
        'Quirky pidió el agente de esta etapa y nunca supo si se inició. Puede haber uno trabajando.',
      launch_refused: 'El agente de esta etapa no se inició. Quirky volverá a pedirlo.',
      launch_unreadable:
        'Quirky no puede leer lo que pidió al iniciar el agente de esta etapa. Puede haber uno trabajando.',
      launch_copies_unconfirmed:
        'Quirky nunca supo si se inició un agente, y no puede volver a preguntarlo hasta que Recursos del proyecto confirme que las copias exactas que recibiría siguen permitidas. Puede haber uno trabajando. Comprueba que Recursos del proyecto esté activado para este proyecto.',
      start_not_confirmed:
        'Quirky no pudo confirmar que se iniciara el agente de esta etapa. Responde en Needs You.',
      question_sending:
        'Quirky no tiene confirmación de que la pregunta de esta etapa llegara a su workstream.',
      question_answered:
        'La pregunta de esta etapa ya tiene respuesta. La ejecución aún no la ha recogido.',
      question_with_liaison:
        'El enlace tiene la pregunta de esta etapa. Te llegará si no hay respuesta a tiempo.',
      question_open: 'Esta etapa espera una respuesta. Responde en Needs You.',
      question_not_allowed:
        'Esta etapa espera una respuesta. Debes permitir que Workstreams te pregunte.',
      question_in_workstreams: 'Esta etapa espera una respuesta. Responde en Workstreams.',
      question_unsent:
        'Esta etapa espera una respuesta. Su pregunta no pudo llegar a Needs You. Quirky volverá a intentarlo.',
      question_unreadable:
        'Esta etapa espera una respuesta y Quirky no puede leer quién tiene la pregunta.',
      check_running: 'La comprobación de esta etapa está en curso.',
      check_interrupted: 'La comprobación de esta etapa se detuvo antes de guardar un resultado.',
      check_unreported:
        'Una persona repitió la comprobación de esta etapa y no se superó. Su agente no lo sabe.',
      recheck_running:
        'Quirky está repitiendo sobre este trabajo la comprobación de una etapa anterior.',
      rechecks_exhausted:
        'Este trabajo necesita repetir la comprobación de una etapa anterior, que ya se ha repetido tanto como permite esta pipeline. Responde en Needs You.',
      earlier_check_failed:
        'La comprobación de una etapa anterior ya no se supera con este trabajo. Responde en Needs You.',
      earlier_check_unconfirmed:
        'Quirky no puede confirmar que la comprobación de una etapa anterior siga valiendo para este trabajo. Responde en Needs You.',
      earlier_check_unreported:
        'Una persona repitió la comprobación de esta etapa, y la de una etapa anterior no vale para este trabajo. El agente de la etapa no lo sabe.',
      earlier_launch_unconfirmed:
        'Quirky nunca supo si se inició el agente de una etapa anterior, y vuelve a preguntarlo antes de iniciar el de esta etapa. Puede haber uno trabajando.',
      earlier_start_not_confirmed:
        'Quirky no pudo confirmar que se iniciara el agente de una etapa anterior. Puede haber uno trabajando. Responde en Needs You.',
      workspace_release_pending:
        'Esta ejecución terminó, pero su espacio de trabajo sigue reservado.'
    },
    reasons: {
      'needs-proof':
        'Podría iniciarse un segundo agente. Quirky necesita pruebas de que el primero no está trabajando.',
      'nothing-to-check': 'No hay nada que Quirky pueda volver a comprobar.'
    },
    applied: {
      reconcile: 'Quirky lo comprobó de nuevo. Se muestra el estado actual.',
      retry: 'Quirky repitió la comprobación. Se muestra el estado actual.',
      passed: 'La comprobación se superó. Se muestra el estado actual.',
      failed: 'La comprobación se repitió y no se superó.',
      'check-error': 'La comprobación se repitió y no pudo terminar.',
      'stale-discarded':
        'La ejecución o su workstream cambió, así que no se guardó ningún resultado.'
    },
    refused: {
      'wrong-scope': 'Este trabajo no está en este proyecto.',
      'not-permitted': 'No puedes hacer esto desde aquí.',
      'unsupported-capability': 'Esto no está disponible para este trabajo.',
      'owner-unreachable': 'Quirky no pudo contactar con el workstream, así que no se envió nada.',
      'in-progress': 'Quirky ya está trabajando en esta ejecución.',
      'recently-tried': 'Se intentó hace un momento. Espera 30 segundos y vuelve a intentarlo.',
      'lease-lost': 'Esta ejecución ya no tiene su workstream, así que no se envió nada.'
    },
    reconcile: 'Comprobar de nuevo',
    retry: 'Repetir la comprobación',
    changed: 'Esto ya ha cambiado. Se muestra el estado actual.',
    stopElsewhere: 'Detén esta ejecución desde el ordenador donde se ejecuta.',
    unheard: 'Quirky no supo si funcionó. Revisa el estado que se muestra aquí.',
    stale: 'Última actualización: {time}. Puede no estar al día.',
    noAccess: 'Ya no tienes acceso a esta ejecución.',
    missing:
      'La versión de Pipelines de este host no puede explicar la recuperación. Actualízala para ver por qué espera el trabajo.',
    progress: 'Progreso de la tarea: {stage}, {status}. Guardado: {time}.',
    files: 'Archivos: commit {commit} en {workspace}, {changes}, registrado: {time}.',
    filesNone: 'Archivos: ningún commit registrado.',
    filesNote: 'Quirky no restaura archivos.',
    clean: 'sin cambios pendientes',
    uncommitted: 'con cambios sin confirmar',
    changesUnknown: 'cambios sin confirmar no comprobados',
    conversation: {
      bound: 'Conversación: sesión {id}.',
      unconfirmed: 'Conversación: Quirky no puede confirmar qué sesión la tiene.',
      none: 'Conversación: aún no hay sesión.',
      'not-tracked': 'Conversación: sin seguimiento en esta ejecución.'
    },
    since: 'Desde: {time}.',
    scheduled: 'Próximo paso: {time}.',
    overdue: 'El próximo paso estaba previsto para {time} y no ha ocurrido.',
    wakeUnknown: 'Quirky no sabe cuándo será el próximo paso.',
    tries: 'Intentado {used} de {limit} veces.',
    held: 'Otros trabajos no pueden usar {workspace}.',
    heldElsewhere: 'Otros trabajos no pueden usar sus espacios de trabajo.',
    evidence: {
      'launch-receipt': 'Recibo de inicio',
      question: 'Pregunta',
      'check-result': 'Resultado de la comprobación',
      'earlier-check': 'Comprobación de la etapa anterior',
      recheck: 'Comprobación repetida',
      'release-receipt': 'Recibo de liberación',
      session: 'Sesión'
    },
    evidenceState: {
      inaccessible: '{name}: no se puede leer desde aquí',
      missing: '{name}: no encontrado'
    },
    blockedFor: 'Tiempo de espera: {value}',
    orphaned: 'Tareas secundarias sin pruebas de que se detuvieran: {value}',
    unknownEffects: 'Solicitudes con resultado desconocido: {value}',
    duplicates: 'Respuestas repetidas ignoradas: {value}',
    notTracked: 'sin seguimiento',
    unknown: 'desconocido',
    omitted: '{count} más sin mostrar.'
  },
  fr: {
    title: 'Pourquoi cette exécution attend',
    causes: {
      launch_pending: 'Cette étape attend le démarrage de son agent.',
      launch_unconfirmed:
        "Quirky a demandé l'agent de cette étape sans jamais savoir s'il a démarré. Il y en a peut-être un au travail.",
      launch_refused: "L'agent de cette étape n'a pas démarré. Quirky va le redemander.",
      launch_unreadable:
        "Quirky ne peut pas lire ce qu'il a demandé au démarrage de l'agent de cette étape. Il y en a peut-être un au travail.",
      launch_copies_unconfirmed:
        "Quirky n'a jamais su si un agent a démarré, et ne peut pas le redemander tant que Ressources du projet n'a pas confirmé que les copies exactes qu'il recevrait sont toujours autorisées. Il y en a peut-être un au travail. Vérifiez que Ressources du projet est activé pour ce projet.",
      start_not_confirmed:
        "Quirky n'a pas pu confirmer le démarrage de l'agent de cette étape. Répondez dans « Vous concerne ».",
      question_sending:
        "Quirky n'a pas la confirmation que la question de cette étape est arrivée dans son workstream.",
      question_answered:
        "La question de cette étape a reçu une réponse. L'exécution ne l'a pas encore prise en compte.",
      question_with_liaison:
        'La liaison a la question de cette étape. Elle vous sera transmise sans réponse à temps.',
      question_open: 'Cette étape attend une réponse. Répondez dans « Vous concerne ».',
      question_not_allowed:
        'Cette étape attend une réponse. Vous devez autoriser Workstreams à vous poser des questions.',
      question_in_workstreams: 'Cette étape attend une réponse. Répondez dans Workstreams.',
      question_unsent:
        "Cette étape attend une réponse. Sa question n'a pas pu atteindre « Vous concerne ». Quirky réessaiera.",
      question_unreadable:
        'Cette étape attend une réponse, et Quirky ne peut pas lire qui a la question.',
      check_running: 'La vérification de cette étape est en cours.',
      check_interrupted:
        "La vérification de cette étape s'est arrêtée avant d'enregistrer un résultat.",
      check_unreported:
        "Une personne a relancé la vérification de cette étape, sans succès. L'agent de l'étape n'en a pas été informé.",
      recheck_running: "Quirky relance la vérification d'une étape précédente sur ce travail.",
      rechecks_exhausted:
        "Ce travail a de nouveau besoin de la vérification d'une étape précédente, déjà relancée autant de fois que ce pipeline le permet. Répondez dans « Vous concerne ».",
      earlier_check_failed:
        "La vérification d'une étape précédente ne réussit plus sur ce travail. Répondez dans « Vous concerne ».",
      earlier_check_unconfirmed:
        "Quirky ne peut pas confirmer que la vérification d'une étape précédente vaut encore pour ce travail. Répondez dans « Vous concerne ».",
      earlier_check_unreported:
        "Une personne a relancé la vérification de cette étape, et celle d'une étape précédente ne vaut pas pour ce travail. L'agent de l'étape n'en a pas été informé.",
      earlier_launch_unconfirmed:
        "Quirky n'a jamais su si l'agent d'une étape précédente a démarré, et le redemande avant de démarrer celui de cette étape. Il y en a peut-être un au travail.",
      earlier_start_not_confirmed:
        "Quirky n'a pas pu confirmer le démarrage de l'agent d'une étape précédente. Il y en a peut-être un au travail. Répondez dans « Vous concerne ».",
      workspace_release_pending:
        'Cette exécution est terminée, mais son espace de travail est toujours réservé.'
    },
    reasons: {
      'needs-proof':
        "Un second agent pourrait démarrer. Quirky a besoin d'une preuve que le premier n'est pas au travail.",
      'nothing-to-check': "Il n'y a rien que Quirky puisse vérifier à nouveau."
    },
    applied: {
      reconcile: "Quirky a vérifié à nouveau. Voici l'état actuel.",
      retry: "Quirky a relancé la vérification. Voici l'état actuel.",
      passed: "La vérification a réussi. Voici l'état actuel.",
      failed: 'La vérification a été relancée et a échoué.',
      'check-error': "La vérification a été relancée et n'a pas pu se terminer.",
      'stale-discarded':
        "L'exécution ou son workstream a changé, donc aucun résultat n'a été enregistré."
    },
    refused: {
      'wrong-scope': "Ce travail n'est pas dans ce projet.",
      'not-permitted': "Vous ne pouvez pas faire cela d'ici.",
      'unsupported-capability': "Ce n'est pas disponible pour ce travail.",
      'owner-unreachable': "Quirky n'a pas pu joindre le workstream, donc rien n'a été envoyé.",
      'in-progress': 'Quirky travaille déjà sur cette exécution.',
      'recently-tried': "Un essai vient d'avoir lieu. Attendez 30 secondes, puis réessayez.",
      'lease-lost': "Cette exécution n'a plus son workstream, donc rien n'a été envoyé."
    },
    reconcile: 'Vérifier à nouveau',
    retry: 'Relancer la vérification',
    changed: "Cela a déjà changé. Voici l'état actuel.",
    stopElsewhere: "Arrêtez cette exécution depuis l'ordinateur où elle tourne.",
    unheard: "Quirky ne sait pas si cela a fonctionné. Vérifiez l'état affiché ici.",
    stale: 'Dernière mise à jour : {time}. Ces informations sont peut-être dépassées.',
    noAccess: "Vous n'avez plus accès à cette exécution.",
    missing:
      'La version de Pipelines de cet hôte ne peut pas expliquer la reprise. Mettez-la à jour pour voir pourquoi le travail attend.',
    progress: 'Progression de la tâche : {stage}, {status}. Enregistrée : {time}.',
    files: 'Fichiers : commit {commit} dans {workspace}, {changes}, enregistré : {time}.',
    filesNone: 'Fichiers : aucun commit enregistré.',
    filesNote: 'Quirky ne restaure pas les fichiers.',
    clean: 'sans modification en attente',
    uncommitted: 'avec des modifications non validées',
    changesUnknown: 'modifications non validées non vérifiées',
    conversation: {
      bound: 'Conversation : session {id}.',
      unconfirmed: "Conversation : Quirky ne peut pas confirmer quelle session l'a.",
      none: 'Conversation : pas encore de session.',
      'not-tracked': 'Conversation : non suivie pour cette exécution.'
    },
    since: 'Depuis : {time}.',
    scheduled: 'Prochaine étape : {time}.',
    overdue: "La prochaine étape était prévue pour {time} et n'a pas eu lieu.",
    wakeUnknown: 'Quirky ne sait pas quand aura lieu la prochaine étape.',
    tries: 'Essayé {used} fois sur {limit}.',
    held: 'Aucun autre travail ne peut utiliser {workspace}.',
    heldElsewhere: 'Aucun autre travail ne peut utiliser ses espaces de travail.',
    evidence: {
      'launch-receipt': 'Reçu de démarrage',
      question: 'Question',
      'check-result': 'Résultat de la vérification',
      'earlier-check': "Vérification de l'étape précédente",
      recheck: 'Vérification relancée',
      'release-receipt': 'Reçu de libération',
      session: 'Session'
    },
    evidenceState: {
      inaccessible: "{name} : illisible d'ici",
      missing: '{name} : introuvable'
    },
    blockedFor: "Temps d'attente : {value}",
    orphaned: "Tâches enfants sans preuve d'arrêt : {value}",
    unknownEffects: 'Demandes au résultat inconnu : {value}',
    duplicates: 'Réponses répétées ignorées : {value}',
    notTracked: 'non suivi',
    unknown: 'inconnu',
    omitted: '{count} de plus non affichés.'
  },
  ja: {
    title: 'この実行が待っている理由',
    causes: {
      launch_pending: 'このステージはエージェントの開始を待っています。',
      launch_unconfirmed:
        'Quirky はこのステージのエージェントを依頼しましたが、開始したか確認できていません。作業中の可能性があります。',
      launch_refused: 'このステージのエージェントは開始しませんでした。Quirky が再度依頼します。',
      launch_unreadable:
        'Quirky はこのステージのエージェントを開始したときの依頼を読み取れません。作業中の可能性があります。',
      launch_copies_unconfirmed:
        'エージェントが開始したか確認できていません。渡すはずの正確なコピーがまだ許可されていることをプロジェクトのリソースが確認するまで、もう一度依頼できません。作業中のエージェントがいる可能性があります。このプロジェクトでプロジェクトのリソースがオンになっているか確認してください。',
      start_not_confirmed:
        'このステージのエージェントが開始したか確認できませんでした。「対応が必要」で回答してください。',
      question_sending: 'このステージの質問がワークストリームに届いたか確認できていません。',
      question_answered: 'このステージの質問は回答済みです。実行はまだ回答を取り込んでいません。',
      question_with_liaison:
        'このステージの質問はリエゾンにあります。期限までに回答がなければあなたに回ります。',
      question_open: 'このステージは回答を待っています。「対応が必要」で回答してください。',
      question_not_allowed:
        'このステージは回答を待っています。Workstreams があなたに質問することを許可してください。',
      question_in_workstreams: 'このステージは回答を待っています。Workstreams で回答してください。',
      question_unsent:
        'このステージは回答を待っています。質問を「対応が必要」に送れませんでした。Quirky が再試行します。',
      question_unreadable:
        'このステージは回答を待っていますが、質問が誰にあるか Quirky は読み取れません。',
      check_running: 'このステージのチェックを実行中です。',
      check_interrupted: 'このステージのチェックは結果を保存する前に止まりました。',
      check_unreported:
        'このステージのチェックは人が再実行しましたが、合格しませんでした。担当エージェントには伝わっていません。',
      recheck_running: 'この作業に対して、前のステージのチェックを再実行しています。',
      rechecks_exhausted:
        'この作業には前のステージのチェックがもう一度必要ですが、このパイプラインで許可された回数まで再実行済みです。「対応が必要」で回答してください。',
      earlier_check_failed:
        '前のステージのチェックが、この作業では合格しなくなりました。「対応が必要」で回答してください。',
      earlier_check_unconfirmed:
        '前のステージのチェックがこの作業にも有効か確認できません。「対応が必要」で回答してください。',
      earlier_check_unreported:
        'このステージのチェックは人が再実行しましたが、前のステージのチェックがこの作業には有効ではありません。担当エージェントには伝わっていません。',
      earlier_launch_unconfirmed:
        '前のステージのエージェントが開始したか確認できていないため、このステージのエージェントを開始する前にもう一度確認します。作業中のエージェントがいる可能性があります。',
      earlier_start_not_confirmed:
        '前のステージのエージェントが開始したか確認できませんでした。作業中の可能性があります。「対応が必要」で回答してください。',
      workspace_release_pending: 'この実行は終了しましたが、ワークスペースはまだ確保されています。'
    },
    reasons: {
      'needs-proof':
        '2 つ目のエージェントが開始する可能性があります。最初のエージェントが作業中でないという証拠が必要です。',
      'nothing-to-check': 'Quirky が再確認できるものはありません。'
    },
    applied: {
      reconcile: 'Quirky が再確認しました。現在の状態を表示しています。',
      retry: 'Quirky がチェックを再実行しました。現在の状態を表示しています。',
      passed: 'チェックに合格しました。現在の状態を表示しています。',
      failed: 'チェックを再実行しましたが、合格しませんでした。',
      'check-error': 'チェックを再実行しましたが、完了できませんでした。',
      'stale-discarded': '実行またはその workstream が変わったため、結果は保存されませんでした。'
    },
    refused: {
      'wrong-scope': 'この作業はこのプロジェクトにありません。',
      'not-permitted': 'ここからは実行できません。',
      'unsupported-capability': 'この作業では利用できません。',
      'owner-unreachable': 'ワークストリームに接続できなかったため、何も送信していません。',
      'in-progress': 'Quirky はすでにこの実行を処理しています。',
      'recently-tried': '少し前に試しました。30 秒待ってからやり直してください。',
      'lease-lost': 'この実行はワークストリームを保持していないため、何も送信していません。'
    },
    reconcile: '再確認',
    retry: 'チェックを再実行',
    changed: 'すでに変更されています。現在の状態を表示しています。',
    stopElsewhere: 'この実行は、実行しているコンピューターから停止してください。',
    unheard: '実行できたか確認できませんでした。ここに表示されている状態を確認してください。',
    stale: '最終更新 {time}。最新でない可能性があります。',
    noAccess: 'この実行にアクセスできなくなりました。',
    missing:
      'このホストの Pipelines のバージョンは復旧の状況を説明できません。待っている理由を見るには更新してください。',
    progress: 'タスクの進行状況: {stage}、{status}。保存 {time}。',
    files: 'ファイル: {workspace} のコミット {commit}、{changes}、記録 {time}。',
    filesNone: 'ファイル: 記録されたコミットはありません。',
    filesNote: 'Quirky はファイルを復元しません。',
    clean: '未コミットの変更なし',
    uncommitted: '未コミットの変更あり',
    changesUnknown: '未コミットの変更は未確認',
    conversation: {
      bound: '会話: セッション {id}。',
      unconfirmed: '会話: どのセッションにあるか確認できません。',
      none: '会話: セッションはまだありません。',
      'not-tracked': '会話: この実行では追跡していません。'
    },
    since: '開始 {time}。',
    scheduled: '次の処理 {time}。',
    overdue: '次の処理は {time} の予定でしたが、まだ行われていません。',
    wakeUnknown: '次の処理がいつかわかりません。',
    tries: '{limit} 回中 {used} 回試しました。',
    held: '他の作業は {workspace} を使えません。',
    heldElsewhere: '他の作業はこのワークスペースを使えません。',
    evidence: {
      'launch-receipt': '開始の受領記録',
      question: '質問',
      'check-result': 'チェック結果',
      'earlier-check': '前のステージのチェック',
      recheck: '再実行したチェック',
      'release-receipt': '解放の受領記録',
      session: 'セッション'
    },
    evidenceState: {
      inaccessible: '{name}: ここからは読み取れません',
      missing: '{name}: 見つかりません'
    },
    blockedFor: '待ち時間: {value}',
    orphaned: '停止の証拠がない子タスク: {value}',
    unknownEffects: '結果が不明な依頼: {value}',
    duplicates: '無視した重複回答: {value}',
    notTracked: '追跡なし',
    unknown: '不明',
    omitted: '他 {count} 件は表示していません。'
  },
  ko: {
    title: '이 실행이 기다리는 이유',
    causes: {
      launch_pending: '이 단계는 에이전트가 시작되기를 기다리고 있습니다.',
      launch_unconfirmed:
        'Quirky가 이 단계의 에이전트를 요청했지만 시작되었는지 확인하지 못했습니다. 작업 중일 수 있습니다.',
      launch_refused: '이 단계의 에이전트가 시작되지 않았습니다. Quirky가 다시 요청합니다.',
      launch_unreadable:
        '이 단계의 에이전트를 시작할 때 요청한 내용을 읽을 수 없습니다. 작업 중일 수 있습니다.',
      launch_copies_unconfirmed:
        '에이전트가 시작되었는지 확인하지 못했습니다. 에이전트가 받을 정확한 사본이 아직 허용되는지 프로젝트 리소스가 확인해 줄 때까지 다시 요청할 수 없습니다. 작업 중인 에이전트가 있을 수 있습니다. 이 프로젝트에서 프로젝트 리소스가 켜져 있는지 확인하세요.',
      start_not_confirmed:
        '이 단계의 에이전트가 시작되었는지 확인하지 못했습니다. "확인 필요"에서 답변하세요.',
      question_sending: '이 단계의 질문이 워크스트림에 전달되었는지 확인되지 않았습니다.',
      question_answered:
        '이 단계의 질문에 답변이 있습니다. 실행이 아직 답변을 반영하지 않았습니다.',
      question_with_liaison:
        '연락 담당이 이 단계의 질문을 가지고 있습니다. 제때 답변이 없으면 나에게 넘어옵니다.',
      question_open: '이 단계는 답변을 기다리고 있습니다. "확인 필요"에서 답변하세요.',
      question_not_allowed:
        '이 단계는 답변을 기다리고 있습니다. Workstreams가 질문할 수 있도록 허용해야 합니다.',
      question_in_workstreams: '이 단계는 답변을 기다리고 있습니다. Workstreams에서 답변하세요.',
      question_unsent:
        '이 단계는 답변을 기다리고 있습니다. 질문을 "확인 필요"로 보내지 못했습니다. Quirky가 다시 시도합니다.',
      question_unreadable:
        '이 단계는 답변을 기다리고 있지만, 누가 질문을 가지고 있는지 읽을 수 없습니다.',
      check_running: '이 단계의 검사가 실행 중입니다.',
      check_interrupted: '이 단계의 검사가 결과를 저장하기 전에 중단되었습니다.',
      check_unreported:
        '사람이 이 단계의 검사를 다시 실행했지만 통과하지 못했습니다. 이 단계의 에이전트는 아직 이를 모릅니다.',
      recheck_running: '이 작업에 대해 이전 단계의 검사를 다시 실행하고 있습니다.',
      rechecks_exhausted:
        '이 작업에는 이전 단계의 검사가 다시 필요하지만, 이 파이프라인이 허용하는 횟수만큼 이미 다시 실행했습니다. "확인 필요"에서 답변하세요.',
      earlier_check_failed:
        '이전 단계의 검사가 이 작업에서 더 이상 통과하지 않습니다. "확인 필요"에서 답변하세요.',
      earlier_check_unconfirmed:
        '이전 단계의 검사가 이 작업에도 유효한지 확인할 수 없습니다. "확인 필요"에서 답변하세요.',
      earlier_check_unreported:
        '사람이 이 단계의 검사를 다시 실행했지만, 이전 단계의 검사가 이 작업에는 유효하지 않습니다. 이 단계의 에이전트는 아직 이를 모릅니다.',
      earlier_launch_unconfirmed:
        '이전 단계의 에이전트가 시작되었는지 듣지 못해, 이 단계의 에이전트를 시작하기 전에 다시 묻습니다. 작업 중인 에이전트가 있을 수 있습니다.',
      earlier_start_not_confirmed:
        '이전 단계의 에이전트가 시작되었는지 확인하지 못했습니다. 작업 중일 수 있습니다. "확인 필요"에서 답변하세요.',
      workspace_release_pending: '이 실행은 끝났지만 작업 공간이 아직 점유되어 있습니다.'
    },
    reasons: {
      'needs-proof':
        '두 번째 에이전트가 시작될 수 있습니다. 첫 번째 에이전트가 작업 중이 아니라는 증거가 필요합니다.',
      'nothing-to-check': 'Quirky가 다시 확인할 것이 없습니다.'
    },
    applied: {
      reconcile: 'Quirky가 다시 확인했습니다. 현재 상태를 표시합니다.',
      retry: 'Quirky가 검사를 다시 실행했습니다. 현재 상태를 표시합니다.',
      passed: '검사를 통과했습니다. 현재 상태를 표시합니다.',
      failed: '검사를 다시 실행했지만 통과하지 못했습니다.',
      'check-error': '검사를 다시 실행했지만 완료하지 못했습니다.',
      'stale-discarded': '실행 또는 해당 workstream이 변경되어 결과가 저장되지 않았습니다.'
    },
    refused: {
      'wrong-scope': '이 작업은 이 프로젝트에 없습니다.',
      'not-permitted': '여기에서는 할 수 없습니다.',
      'unsupported-capability': '이 작업에는 사용할 수 없습니다.',
      'owner-unreachable': '워크스트림에 연결하지 못해 아무것도 보내지 않았습니다.',
      'in-progress': 'Quirky가 이미 이 실행을 처리하고 있습니다.',
      'recently-tried': '방금 시도했습니다. 30초 후에 다시 시도하세요.',
      'lease-lost': '이 실행이 더 이상 워크스트림을 점유하지 않아 아무것도 보내지 않았습니다.'
    },
    reconcile: '다시 확인',
    retry: '검사 다시 실행',
    changed: '이미 변경되었습니다. 현재 상태를 표시합니다.',
    stopElsewhere: '이 실행은 실행 중인 컴퓨터에서 중지하세요.',
    unheard: '처리되었는지 확인하지 못했습니다. 여기에 표시된 상태를 확인하세요.',
    stale: '마지막 업데이트 {time}. 최신 상태가 아닐 수 있습니다.',
    noAccess: '이 실행에 더 이상 접근할 수 없습니다.',
    missing:
      '이 호스트의 Pipelines 버전은 복구 상태를 설명할 수 없습니다. 작업이 기다리는 이유를 보려면 업데이트하세요.',
    progress: '작업 진행: {stage}, {status}. 저장 {time}.',
    files: '파일: {workspace}의 커밋 {commit}, {changes}, 기록 {time}.',
    filesNone: '파일: 기록된 커밋이 없습니다.',
    filesNote: 'Quirky는 파일을 복원하지 않습니다.',
    clean: '커밋되지 않은 변경 없음',
    uncommitted: '커밋되지 않은 변경 있음',
    changesUnknown: '커밋되지 않은 변경 확인 안 됨',
    conversation: {
      bound: '대화: 세션 {id}.',
      unconfirmed: '대화: 어느 세션에 있는지 확인할 수 없습니다.',
      none: '대화: 아직 세션이 없습니다.',
      'not-tracked': '대화: 이 실행에서는 추적하지 않습니다.'
    },
    since: '시작 {time}.',
    scheduled: '다음 처리 {time}.',
    overdue: '다음 처리가 {time}에 예정되었지만 아직 이루어지지 않았습니다.',
    wakeUnknown: '다음 처리가 언제인지 알 수 없습니다.',
    tries: '{limit}회 중 {used}회 시도했습니다.',
    held: '다른 작업은 {workspace}을(를) 사용할 수 없습니다.',
    heldElsewhere: '다른 작업은 이 작업 공간을 사용할 수 없습니다.',
    evidence: {
      'launch-receipt': '시작 접수 기록',
      question: '질문',
      'check-result': '검사 결과',
      'earlier-check': '이전 단계의 검사',
      recheck: '다시 실행한 검사',
      'release-receipt': '해제 접수 기록',
      session: '세션'
    },
    evidenceState: {
      inaccessible: '{name}: 여기에서 읽을 수 없음',
      missing: '{name}: 찾을 수 없음'
    },
    blockedFor: '대기 시간: {value}',
    orphaned: '중지 증거가 없는 하위 작업: {value}',
    unknownEffects: '결과를 알 수 없는 요청: {value}',
    duplicates: '무시한 중복 답변: {value}',
    notTracked: '추적 안 함',
    unknown: '알 수 없음',
    omitted: '{count}개는 표시하지 않았습니다.'
  },
  zh: {
    title: '此次运行为何在等待',
    causes: {
      launch_pending: '此阶段正在等待其代理启动。',
      launch_unconfirmed: 'Quirky 请求了此阶段的代理，但一直未得知是否已启动。可能有一个正在工作。',
      launch_refused: '此阶段的代理未启动。Quirky 将再次请求。',
      launch_unreadable: 'Quirky 无法读取启动此阶段代理时的请求。可能有一个正在工作。',
      launch_copies_unconfirmed:
        'Quirky 一直不知道是否有代理已启动。在项目资源确认该代理会收到的精确副本仍被允许之前，Quirky 无法再次请求。可能有代理正在工作。请检查此项目的项目资源是否已开启。',
      start_not_confirmed: 'Quirky 无法确认此阶段的代理是否已启动。请在“需要你”中回答。',
      question_sending: 'Quirky 尚未确认此阶段的问题是否已送达其工作流。',
      question_answered: '此阶段的问题已得到回答。此次运行尚未采用该回答。',
      question_with_liaison: '联络官持有此阶段的问题。若未及时回答，将转给你。',
      question_open: '此阶段正在等待回答。请在“需要你”中回答。',
      question_not_allowed: '此阶段正在等待回答。你需要允许 Workstreams 向你提问。',
      question_in_workstreams: '此阶段正在等待回答。请在 Workstreams 中回答。',
      question_unsent: '此阶段正在等待回答。其问题未能送达“需要你”。Quirky 将重试。',
      question_unreadable: '此阶段正在等待回答，但 Quirky 无法读取问题在谁手中。',
      check_running: '此阶段的检查正在运行。',
      check_interrupted: '此阶段的检查在保存结果之前停止了。',
      check_unreported: '有人重新运行了此阶段的检查，但未通过。此阶段的代理尚未得知。',
      recheck_running: 'Quirky 正在针对这项工作重新运行先前阶段的检查。',
      rechecks_exhausted:
        '这项工作需要再次运行先前阶段的检查，但重新运行次数已达到此流水线允许的上限。请在“需要你”中回答。',
      earlier_check_failed: '先前阶段的检查在这项工作上不再通过。请在“需要你”中回答。',
      earlier_check_unconfirmed:
        'Quirky 无法确认先前阶段的检查对这项工作是否仍然有效。请在“需要你”中回答。',
      earlier_check_unreported:
        '有人重新运行了此阶段的检查，但先前阶段的检查对这项工作无效。此阶段的代理尚未得知。',
      earlier_launch_unconfirmed:
        'Quirky 一直不知道先前阶段的代理是否已启动，会在启动此阶段的代理之前再次询问。可能有代理正在工作。',
      earlier_start_not_confirmed:
        'Quirky 无法确认先前阶段的代理是否已启动。可能有一个正在工作。请在“需要你”中回答。',
      workspace_release_pending: '此次运行已结束，但其工作区仍被占用。'
    },
    reasons: {
      'needs-proof': '可能会启动第二个代理。Quirky 需要证据证明第一个代理没有在工作。',
      'nothing-to-check': 'Quirky 没有可再次检查的内容。'
    },
    applied: {
      reconcile: 'Quirky 已再次检查。正在显示当前状态。',
      retry: 'Quirky 已重新运行检查。正在显示当前状态。',
      passed: '检查已通过。正在显示当前状态。',
      failed: '检查已重新运行，但未通过。',
      'check-error': '检查已重新运行，但未能完成。',
      'stale-discarded': '运行或其 workstream 已更改，因此未保存结果。'
    },
    refused: {
      'wrong-scope': '此工作不在此项目中。',
      'not-permitted': '你无法在此处执行此操作。',
      'unsupported-capability': '此工作不支持该操作。',
      'owner-unreachable': 'Quirky 无法连接工作流，因此未发送任何内容。',
      'in-progress': 'Quirky 已在处理此次运行。',
      'recently-tried': '刚刚已尝试过。请等待 30 秒后重试。',
      'lease-lost': '此次运行不再占用其工作流，因此未发送任何内容。'
    },
    reconcile: '再次检查',
    retry: '重新运行检查',
    changed: '此内容已更改。正在显示当前状态。',
    stopElsewhere: '请在运行它的电脑上停止此次运行。',
    unheard: 'Quirky 未得知操作是否成功。请查看此处显示的状态。',
    stale: '上次更新于 {time}。内容可能已过时。',
    noAccess: '你已无权访问此次运行。',
    missing: '此主机的 Pipelines 版本无法说明恢复情况。请更新以查看工作为何在等待。',
    progress: '任务进度：{stage}，{status}。保存于 {time}。',
    files: '文件：{workspace} 中的提交 {commit}，{changes}，记录于 {time}。',
    filesNone: '文件：没有记录的提交。',
    filesNote: 'Quirky 不会恢复文件。',
    clean: '没有未提交的更改',
    uncommitted: '有未提交的更改',
    changesUnknown: '未检查未提交的更改',
    conversation: {
      bound: '对话：会话 {id}。',
      unconfirmed: '对话：Quirky 无法确认在哪个会话中。',
      none: '对话：还没有会话。',
      'not-tracked': '对话：此次运行不跟踪。'
    },
    since: '开始于 {time}。',
    scheduled: '下一步：{time}。',
    overdue: '下一步原定于 {time}，但尚未发生。',
    wakeUnknown: 'Quirky 不知道下一步何时进行。',
    tries: '已尝试 {used} 次，最多 {limit} 次。',
    held: '其他工作无法使用 {workspace}。',
    heldElsewhere: '其他工作无法使用其工作区。',
    evidence: {
      'launch-receipt': '启动回执',
      question: '问题',
      'check-result': '检查结果',
      'earlier-check': '先前阶段的检查',
      recheck: '重新运行的检查',
      'release-receipt': '释放回执',
      session: '会话'
    },
    evidenceState: {
      inaccessible: '{name}：无法从此处读取',
      missing: '{name}：未找到'
    },
    blockedFor: '等待时间：{value}',
    orphaned: '没有停止证据的子任务：{value}',
    unknownEffects: '结果未知的请求：{value}',
    duplicates: '已忽略的重复回答：{value}',
    notTracked: '未跟踪',
    unknown: '未知',
    omitted: '另有 {count} 项未显示。'
  }
}

export function pickRecoveryLocale(lang) {
  const short = String(lang || 'en')
    .slice(0, 2)
    .toLowerCase()
  return RECOVERY_LOCALES[short] || RECOVERY_LOCALES.en
}
