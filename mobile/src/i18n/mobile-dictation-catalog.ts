import type { SupportedUiLocale } from '../../../src/shared/ui-locale'

export type DictationTranslations = Record<Exclude<SupportedUiLocale, 'en'>, string>

export const mobileDictationCatalog: Readonly<Record<string, DictationTranslations | undefined>> = {
  'dictation.announce.cancelled': {
    es: 'Dictado cancelado.',
    fr: 'Dictée annulée.',
    ja: '音声入力をキャンセルしました。',
    ko: '받아쓰기를 취소했습니다.',
    zh: '听写已取消。'
  },
  'dictation.announce.finishing': {
    es: 'Terminando.',
    fr: 'Finalisation en cours.',
    ja: '処理を完了しています。',
    ko: '마무리 중입니다.',
    zh: '正在完成。'
  },
  'dictation.announce.inserted': {
    es: 'Texto insertado.',
    fr: 'Texte inséré.',
    ja: 'テキストを挿入しました。',
    ko: '텍스트를 삽입했습니다.',
    zh: '文本已插入。'
  },
  'dictation.announce.insertedIn': {
    es: 'Texto insertado en {{target}}',
    fr: 'Texte inséré dans {{target}}',
    ja: '{{target}} に挿入しました',
    ko: '{{target}}에 삽입했습니다',
    zh: '已插入到 {{target}}'
  },
  'dictation.announce.listeningOn': {
    es: 'Escuchando. Transcribiendo en {{computer}}.',
    fr: 'À l’écoute. Transcription sur {{computer}}.',
    ja: '聞き取り中です。{{computer}} で文字起こししています。',
    ko: '음성을 듣고 있습니다. {{computer}}에서 텍스트로 변환 중입니다.',
    zh: '正在聆听，由 {{computer}} 转录。'
  },
  'dictation.announce.listeningOnComputer': {
    es: 'Escuchando. Transcribiendo en el equipo.',
    fr: 'À l’écoute. Transcription sur l’ordinateur.',
    ja: '聞き取り中です。パソコンで文字起こししています。',
    ko: '음성을 듣고 있습니다. 컴퓨터에서 텍스트로 변환 중입니다.',
    zh: '正在聆听，由电脑转录。'
  },
  'dictation.announce.listeningOnPhone': {
    es: 'Escuchando. Transcribiendo en este teléfono.',
    fr: 'À l’écoute. Transcription sur ce téléphone.',
    ja: '聞き取り中です。このスマートフォンで文字起こししています。',
    ko: '음성을 듣고 있습니다. 이 휴대전화에서 텍스트로 변환 중입니다.',
    zh: '正在聆听，由此手机转录。'
  },
  'dictation.announce.movedTo': {
    es: 'El teléfono dejó de transcribir. La transcripción continúa en {{computer}}.',
    fr: 'Ce téléphone ne transcrit plus. La transcription continue sur {{computer}}.',
    ja: 'このスマートフォンでの文字起こしが停止しました。{{computer}} で続けます。',
    ko: '이 휴대전화에서 변환이 중단되었습니다. {{computer}}에서 계속합니다.',
    zh: '此手机已停止转录，将在 {{computer}} 上继续。'
  },
  'dictation.announce.movedToComputer': {
    es: 'El teléfono dejó de transcribir. La transcripción continúa en el equipo.',
    fr: 'Ce téléphone ne transcrit plus. La transcription continue sur l’ordinateur.',
    ja: 'このスマートフォンでの文字起こしが停止しました。パソコンで続けます。',
    ko: '이 휴대전화에서 변환이 중단되었습니다. 컴퓨터에서 계속합니다.',
    zh: '此手机已停止转录，将在电脑上继续。'
  },
  'dictation.announce.stillListening': {
    es: 'El dictado sigue escuchando.',
    fr: 'Toujours à l’écoute.',
    ja: '聞き取りを続けています。',
    ko: '계속 듣고 있습니다.',
    zh: '仍在聆听。'
  },
  'dictation.announce.stoppedKept': {
    es: 'Dictado detenido. {{reason}}. Se conservó la grabación.',
    fr: 'Dictée arrêtée. {{reason}}. Votre enregistrement a été conservé.',
    ja: '音声入力が停止しました。{{reason}}。録音は保持されています。',
    ko: '받아쓰기가 중단되었습니다. {{reason}}. 녹음은 보관되었습니다.',
    zh: '听写已停止。{{reason}}。录音已保留。'
  },
  'dictation.announce.stoppedKeptGeneric': {
    es: 'Dictado detenido. Se conservó la grabación.',
    fr: 'Dictée arrêtée. Votre enregistrement a été conservé.',
    ja: '音声入力が停止しました。録音は保持されています。',
    ko: '받아쓰기가 중단되었습니다. 녹음은 보관되었습니다.',
    zh: '听写已停止。录音已保留。'
  },
  'dictation.announce.typedInto': {
    es: 'Texto escrito en {{target}}',
    fr: 'Texte saisi dans {{target}}',
    ja: '{{target}} に入力しました',
    ko: '{{target}}에 입력했습니다',
    zh: '已输入到 {{target}}'
  },
  'dictation.controls.cancel': {
    es: 'Cancelar dictado',
    fr: 'Annuler la dictée',
    ja: '音声入力をキャンセル',
    ko: '받아쓰기 취소',
    zh: '取消听写'
  },
  'dictation.controls.discard': {
    es: 'Descartar grabación',
    fr: 'Abandonner l’enregistrement',
    ja: '録音を破棄',
    ko: '녹음 버리기',
    zh: '丢弃录音'
  },
  'dictation.controls.durationMinutesSeconds': {
    es: '{{minutes}} y {{seconds}}',
    fr: '{{minutes}} et {{seconds}}',
    ja: '{{minutes}}{{seconds}}',
    ko: '{{minutes}} {{seconds}}',
    zh: '{{minutes}}{{seconds}}'
  },
  'dictation.controls.durationMinutes_one': {
    es: '{{count}} minuto',
    fr: '{{count}} minute',
    ja: '{{count}}分',
    ko: '{{count}}분',
    zh: '{{count}} 分钟'
  },
  'dictation.controls.durationMinutes_other': {
    es: '{{count}} minutos',
    fr: '{{count}} minutes',
    ja: '{{count}}分',
    ko: '{{count}}분',
    zh: '{{count}} 分钟'
  },
  'dictation.controls.durationSeconds_one': {
    es: '{{count}} segundo',
    fr: '{{count}} seconde',
    ja: '{{count}}秒',
    ko: '{{count}}초',
    zh: '{{count}} 秒'
  },
  'dictation.controls.durationSeconds_other': {
    es: '{{count}} segundos',
    fr: '{{count}} secondes',
    ja: '{{count}}秒',
    ko: '{{count}}초',
    zh: '{{count}} 秒'
  },
  'dictation.controls.finishing': {
    es: 'Terminando el dictado',
    fr: 'Finalisation de la dictée',
    ja: '音声入力の処理中',
    ko: '받아쓰기 마무리 중',
    zh: '正在完成听写'
  },
  'dictation.controls.meter': {
    es: 'Grabando, {{duration}}',
    fr: 'Enregistrement en cours, {{duration}}',
    ja: '録音中、{{duration}}',
    ko: '녹음 중, {{duration}}',
    zh: '正在录音，{{duration}}'
  },
  'dictation.controls.meterOn': {
    es: 'Grabando, {{duration}}, en {{computer}}',
    fr: 'Enregistrement sur {{computer}}, {{duration}}',
    ja: '{{computer}} で録音中、{{duration}}',
    ko: '{{computer}}에서 녹음 중, {{duration}}',
    zh: '正在 {{computer}} 上录音，{{duration}}'
  },
  'dictation.controls.meterOnComputer': {
    es: 'Grabando, {{duration}}, en el equipo',
    fr: 'Enregistrement sur l’ordinateur, {{duration}}',
    ja: 'パソコンで録音中、{{duration}}',
    ko: '컴퓨터에서 녹음 중, {{duration}}',
    zh: '正在电脑上录音，{{duration}}'
  },
  'dictation.controls.meterOnPhone': {
    es: 'Grabando, {{duration}}, en este teléfono',
    fr: 'Enregistrement sur ce téléphone, {{duration}}',
    ja: 'このスマートフォンで録音中、{{duration}}',
    ko: '이 휴대전화에서 녹음 중, {{duration}}',
    zh: '正在此手机上录音，{{duration}}'
  },
  'dictation.controls.retry': {
    es: 'Reintentar el dictado',
    fr: 'Réessayer la dictée',
    ja: '音声入力をやり直す',
    ko: '받아쓰기 다시 시도',
    zh: '重试听写'
  },
  'dictation.controls.retryShort': {
    es: 'Reintentar',
    fr: 'Réessayer',
    ja: '再試行',
    ko: '다시 시도',
    zh: '重试'
  },
  'dictation.controls.start': {
    es: 'Dictar',
    fr: 'Dicter',
    ja: '音声入力',
    ko: '받아쓰기',
    zh: '听写'
  },
  'dictation.controls.starting': {
    es: 'Iniciando el dictado',
    fr: 'Démarrage de la dictée',
    ja: '音声入力を開始中',
    ko: '받아쓰기 시작 중',
    zh: '正在开始听写'
  },
  'dictation.controls.stop': {
    es: 'Detener e insertar',
    fr: 'Arrêter et insérer',
    ja: '停止して挿入',
    ko: '중지하고 삽입',
    zh: '停止并插入'
  },
  'dictation.failure.connectionLost': {
    es: 'Se perdió la conexión',
    fr: 'Connexion perdue',
    ja: '接続が切れました',
    ko: '연결이 끊겼습니다',
    zh: '连接已断开'
  },
  'dictation.failure.connectionSlow': {
    es: 'Conexión demasiado lenta',
    fr: 'Connexion trop lente',
    ja: '接続が遅すぎます',
    ko: '연결이 너무 느립니다',
    zh: '连接速度过慢'
  },
  'dictation.failure.phoneStopped': {
    es: 'Se detuvo en este teléfono',
    fr: 'Arrêt sur ce téléphone',
    ja: 'このスマートフォンで停止しました',
    ko: '이 휴대전화에서 중단되었습니다',
    zh: '已在此手机上停止'
  },
  'dictation.failure.recordingKept': {
    es: 'Grabación conservada',
    fr: 'Enregistrement conservé',
    ja: '録音を保持しました',
    ko: '녹음 보관됨',
    zh: '录音已保留'
  },
  'dictation.failure.stopped': {
    es: 'Dictado detenido',
    fr: 'Dictée arrêtée',
    ja: '音声入力が停止しました',
    ko: '받아쓰기 중단됨',
    zh: '听写已停止'
  },
  'dictation.pill.finishing': {
    es: 'Terminando',
    fr: 'Finalisation',
    ja: '処理中',
    ko: '마무리 중',
    zh: '正在完成'
  },
  'dictation.pill.hint': {
    es: 'Toca dos veces para volver',
    fr: 'Touchez deux fois pour revenir',
    ja: 'ダブルタップで戻る',
    ko: '두 번 탭하여 돌아가기',
    zh: '轻点两下返回'
  },
  'dictation.pill.label': {
    es: 'Dictado en {{target}}, {{duration}}',
    fr: 'Dictée dans {{target}}, {{duration}}',
    ja: '{{target}} への音声入力、{{duration}}',
    ko: '{{target}}에 받아쓰기 중, {{duration}}',
    zh: '正在向 {{target}} 听写，{{duration}}'
  },
  'dictation.pill.listening': {
    es: 'Escuchando',
    fr: 'À l’écoute',
    ja: '聞き取り中',
    ko: '듣는 중',
    zh: '正在聆听'
  },
  'dictation.pill.open': {
    es: 'Abrir',
    fr: 'Ouvrir',
    ja: '開く',
    ko: '열기',
    zh: '打开'
  },
  'dictation.pill.starting': {
    es: 'Iniciando',
    fr: 'Démarrage',
    ja: '開始中',
    ko: '시작 중',
    zh: '正在开始'
  },
  'dictation.pill.stopped': {
    es: 'Dictado detenido',
    fr: 'Dictée arrêtée',
    ja: '音声入力が停止しました',
    ko: '받아쓰기 중단됨',
    zh: '听写已停止'
  },
  'dictation.status.finishingOn': {
    es: 'Terminando en {{computer}}',
    fr: 'Finalisation sur {{computer}}',
    ja: '{{computer}} で処理中',
    ko: '{{computer}}에서 마무리 중',
    zh: '正在 {{computer}} 上完成'
  },
  'dictation.status.finishingOnComputer': {
    es: 'Terminando en el equipo',
    fr: 'Finalisation sur l’ordinateur',
    ja: 'パソコンで処理中',
    ko: '컴퓨터에서 마무리 중',
    zh: '正在电脑上完成'
  },
  'dictation.status.movedTo': {
    es: 'Transferido a {{computer}}',
    fr: 'Transféré vers {{computer}}',
    ja: '{{computer}} に切り替えました',
    ko: '{{computer}}로 전환했습니다',
    zh: '已转移到 {{computer}}'
  },
  'dictation.status.movedToComputer': {
    es: 'Transferido al equipo',
    fr: 'Transféré vers l’ordinateur',
    ja: 'パソコンに切り替えました',
    ko: '컴퓨터로 전환했습니다',
    zh: '已转移到电脑'
  },
  'hooks.dictationDesktopStart.recordingFailed': {
    es: 'No se pudo iniciar la grabación con el micrófono',
    fr: 'Impossible de démarrer l’enregistrement au microphone',
    ja: 'マイクで録音を開始できませんでした',
    ko: '마이크 녹음을 시작하지 못했습니다',
    zh: '无法开始麦克风录音'
  },
  'hooks.useMobileDictation.inputClosed': {
    es: 'El dictado se detuvo porque esta sesión ya no acepta texto. Vuelve a intentarlo.',
    fr: 'La dictée s’est arrêtée car cette session n’accepte plus de saisie. Réessayez.',
    ja: 'このセッションは入力を受け付けなくなったため、音声入力が停止しました。やり直してください。',
    ko: '이 세션이 더 이상 입력을 받지 않아 받아쓰기가 중단되었습니다. 다시 시도하세요.',
    zh: '此会话不再接受输入，听写已停止。请重试。'
  },
  'hooks.useMobileDictation.microphoneInitFailed': {
    es: 'No se pudo iniciar el micrófono',
    fr: 'Impossible d’initialiser le microphone',
    ja: 'マイクを初期化できませんでした',
    ko: '마이크를 초기화하지 못했습니다',
    zh: '无法初始化麦克风'
  },
  'hooks.useMobileDictation.microphoneInterrupted': {
    es: 'El dictado se detuvo porque se interrumpió el micrófono. Vuelve a intentarlo.',
    fr: 'La dictée s’est arrêtée car le microphone a été interrompu. Réessayez.',
    ja: 'マイクが中断されたため、音声入力が停止しました。やり直してください。',
    ko: '마이크 사용이 중단되어 받아쓰기가 멈췄습니다. 다시 시도하세요.',
    zh: '麦克风被中断，听写已停止。请重试。'
  },
  'hooks.useMobileDictation.microphonePermissionDenied': {
    es: 'No se concedió acceso al micrófono',
    fr: 'Accès au microphone refusé',
    ja: 'マイクへのアクセスが拒否されました',
    ko: '마이크 권한이 거부되었습니다',
    zh: '麦克风权限被拒绝'
  },
  'hooks.useMobileDictation.noSpeech': {
    es: 'No se detectó voz.',
    fr: 'Aucune parole détectée.',
    ja: '音声を検出できませんでした。',
    ko: '음성이 감지되지 않았습니다.',
    zh: '未检测到语音。'
  },
  'hooks.useMobileDictation.phoneBusy': {
    es: 'El dictado se está iniciando en este teléfono. Vuelve a intentarlo en un momento.',
    fr: 'La dictée démarre encore sur ce téléphone. Réessayez dans un instant.',
    ja: 'このスマートフォンで音声入力を開始しています。少し待ってからやり直してください。',
    ko: '이 휴대전화에서 받아쓰기를 시작하는 중입니다. 잠시 후 다시 시도하세요.',
    zh: '此手机正在启动听写。请稍后重试。'
  },
  'hooks.useMobileDictation.phoneFailed': {
    es: 'El dictado dejó de funcionar en este teléfono. Vuelve a intentarlo.',
    fr: 'La dictée a cessé de fonctionner sur ce téléphone. Réessayez.',
    ja: 'このスマートフォンで音声入力が停止しました。やり直してください。',
    ko: '이 휴대전화에서 받아쓰기가 중단되었습니다. 다시 시도하세요.',
    zh: '此手机上的听写已停止。请重试。'
  },
  'hooks.useMobileDictation.phoneUnavailable': {
    es: 'El dictado no está listo en este teléfono. Descárgalo en los ajustes de Voz o elige Automático.',
    fr: 'La dictée n’est pas prête sur ce téléphone. Téléchargez-la dans les réglages Voix ou choisissez Automatique.',
    ja: 'このスマートフォンで音声入力を使う準備ができていません。「音声」設定でダウンロードするか、「自動」を選んでください。',
    ko: '이 휴대전화에서 받아쓰기를 사용할 준비가 되지 않았습니다. 음성 설정에서 다운로드하거나 자동을 선택하세요.',
    zh: '此手机尚未准备好听写。请在语音设置中下载，或选择自动。'
  },
  'session.useNativeChatDictation.insertFailed': {
    es: 'No se pudo insertar el dictado',
    fr: 'Impossible d’insérer la dictée',
    ja: '音声入力のテキストを挿入できませんでした',
    ko: '받아쓴 내용을 삽입하지 못했습니다',
    zh: '无法插入听写文本'
  },
  'session.useNativeChatDictation.insertFailedCopied': {
    es: 'No se pudo insertar el dictado, así que se copió al portapapeles',
    fr: 'La dictée n’a pas pu être insérée et a été copiée dans le presse-papiers',
    ja: 'テキストを挿入できなかったため、クリップボードにコピーしました',
    ko: '받아쓴 내용을 삽입할 수 없어 클립보드에 복사했습니다',
    zh: '无法插入听写文本，已复制到剪贴板'
  },
  'session.useNativeChatDictation.inserted': {
    es: 'Dictado insertado',
    fr: 'Dictée insérée',
    ja: '音声入力のテキストを挿入しました',
    ko: '받아쓴 내용을 삽입했습니다',
    zh: '已插入听写文本'
  },
  'session.useNativeChatDictation.stoppedAfterSilenceSeconds': {
    es: 'Se detuvo tras {{seconds}} segundos de silencio',
    fr: 'Arrêt après {{seconds}} secondes de silence',
    ja: '{{seconds}} 秒間無音だったため停止しました',
    ko: '{{seconds}}초 동안 소리가 없어 중단되었습니다',
    zh: '静音 {{seconds}} 秒后已停止'
  },
  'session.useNativeChatDictation.stoppedAtCloudLimit': {
    es: 'El dictado se detuvo al alcanzar el límite de 10 minutos en la nube.',
    fr: 'La dictée s’est arrêtée à la limite de 10 minutes du service cloud.',
    ja: 'クラウドでの音声入力は上限の10分に達したため停止しました。',
    ko: '클라우드 받아쓰기의 10분 제한에 도달하여 중단되었습니다.',
    zh: '达到云端 10 分钟上限，听写已停止。'
  }
}
