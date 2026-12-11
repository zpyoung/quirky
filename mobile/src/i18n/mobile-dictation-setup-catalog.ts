import type { DictationTranslations } from './mobile-dictation-catalog'

export const mobileDictationSetupCatalog: Readonly<
  Record<string, DictationTranslations | undefined>
> = {
  'dictation.setup.alreadyActive': {
    es: 'El dictado ya está en uso en el equipo o en otro teléfono. Actualiza Quirky en el equipo para dictar desde varios dispositivos a la vez.',
    fr: 'La dictée est déjà utilisée sur l’ordinateur ou un autre téléphone. Mettez Quirky à jour sur l’ordinateur pour dicter depuis plusieurs appareils à la fois.',
    ja: 'パソコンまたは別のスマートフォンで音声入力が使用中です。複数の端末で同時に使うには、パソコンの Quirky を更新してください。',
    ko: '컴퓨터나 다른 휴대전화에서 이미 받아쓰기를 사용 중입니다. 여러 기기에서 동시에 사용하려면 컴퓨터의 Quirky를 업데이트하세요.',
    zh: '电脑或另一部手机正在使用听写。请更新电脑上的 Quirky，以便在多个设备上同时听写。'
  },
  'dictation.setup.cloudModelNeedsKey': {
    es: 'Necesita una clave de OpenAI',
    fr: 'Clé OpenAI requise',
    ja: 'OpenAI キーが必要です',
    ko: 'OpenAI 키 필요',
    zh: '需要 OpenAI 密钥'
  },
  'dictation.setup.deleteFailed': {
    es: 'No se pudo eliminar el modelo',
    fr: 'Impossible de supprimer le modèle',
    ja: 'モデルを削除できませんでした',
    ko: '모델을 삭제하지 못했습니다',
    zh: '无法删除模型'
  },
  'dictation.setup.desktopUpdateRequired': {
    es: 'Actualiza Quirky en el equipo emparejado para usar los ajustes de voz desde el teléfono.',
    fr: 'Mettez Quirky à jour sur l’ordinateur appairé pour accéder aux réglages vocaux sur le téléphone.',
    ja: 'スマートフォンで音声設定を使うには、ペアリングしたパソコンの Quirky を更新してください。',
    ko: '휴대전화에서 음성 설정을 사용하려면 연결된 컴퓨터의 Quirky를 업데이트하세요.',
    zh: '请更新配对电脑上的 Quirky，以便在手机上使用语音设置。'
  },
  'dictation.setup.downloadFailed': {
    es: 'No se pudo iniciar la descarga',
    fr: 'Impossible de lancer le téléchargement',
    ja: 'ダウンロードを開始できませんでした',
    ko: '다운로드를 시작하지 못했습니다',
    zh: '无法开始下载'
  },
  'dictation.setup.inUseNeedsUpdate': {
    es: 'El dictado ya está en uso en otro dispositivo. {{update}} para dictar desde ambos.',
    fr: 'La dictée est déjà utilisée sur un autre appareil. {{update}} pour dicter depuis les deux.',
    ja: '別の端末で音声入力が使用中です。両方で使うには、{{update}}。',
    ko: '다른 기기에서 이미 받아쓰기를 사용 중입니다. 두 기기에서 사용하려면 {{update}}.',
    zh: '另一台设备正在听写。要在两台设备上都使用听写，{{update}}。'
  },
  'dictation.setup.loadFailed': {
    es: 'No se pudieron cargar los modelos de dictado',
    fr: 'Impossible de charger les modèles de dictée',
    ja: '音声入力モデルを読み込めませんでした',
    ko: '받아쓰기 모델을 불러오지 못했습니다',
    zh: '无法加载听写模型'
  },
  'dictation.setup.modelBusy': {
    es: 'Otro dispositivo está dictando con un modelo de voz distinto. Vuelve a intentarlo cuando termine.',
    fr: 'Un autre appareil dicte avec un autre modèle vocal. Réessayez une fois la dictée terminée.',
    ja: '別の端末で異なる音声モデルが使用中です。終了してからやり直してください。',
    ko: '다른 기기가 다른 음성 모델을 사용하고 있습니다. 작업이 끝나면 다시 시도하세요.',
    zh: '另一台设备正在使用不同的语音模型听写。请等它结束后重试。'
  },
  'dictation.setup.repairRequired': {
    es: 'Vuelve a emparejar este teléfono con el equipo para usar el dictado.',
    fr: 'Appairez à nouveau ce téléphone à l’ordinateur pour utiliser la dictée.',
    ja: '音声入力を使うには、このスマートフォンをパソコンとペアリングし直してください。',
    ko: '받아쓰기를 사용하려면 이 휴대전화를 컴퓨터와 다시 페어링하세요.',
    zh: '请将此手机与电脑重新配对后再使用听写。'
  },
  'dictation.setup.serverUpdateRequired': {
    es: 'Actualiza Quirky en este servidor para usar el dictado.',
    fr: 'Mettez Quirky à jour sur ce serveur pour utiliser la dictée.',
    ja: '音声入力を使うには、このサーバーの Quirky を更新してください。',
    ko: '받아쓰기를 사용하려면 이 서버의 Quirky를 업데이트하세요.',
    zh: '请更新此服务器上的 Quirky，以使用听写。'
  },
  'dictation.setup.sessionLimit': {
    es: 'Hay demasiados dispositivos dictando en este equipo. Vuelve a intentarlo cuando uno termine.',
    fr: 'Trop d’appareils dictent sur cet ordinateur. Réessayez lorsque l’un d’eux aura terminé.',
    ja: 'このパソコンで音声入力を使っている端末が多すぎます。いずれかが終了してからやり直してください。',
    ko: '이 컴퓨터에서 너무 많은 기기가 받아쓰기를 사용 중입니다. 한 기기가 완료한 후 다시 시도하세요.',
    zh: '在此电脑上听写的设备过多。请等其中一台结束后重试。'
  },
  'dictation.setup.sessionLost': {
    es: 'El dictado perdió la conexión con el equipo. Vuelve a intentarlo.',
    fr: 'La dictée a perdu la connexion à l’ordinateur. Réessayez.',
    ja: '音声入力中にパソコンとの接続が切れました。やり直してください。',
    ko: '받아쓰기 중 컴퓨터와의 연결이 끊겼습니다. 다시 시도하세요.',
    zh: '听写与电脑的连接已断开。请重试。'
  },
  'dictation.setup.updateFailed': {
    es: 'No se pudieron actualizar los ajustes de dictado',
    fr: 'Impossible de mettre à jour les réglages de dictée',
    ja: '音声入力設定を更新できませんでした',
    ko: '받아쓰기 설정을 업데이트하지 못했습니다',
    zh: '无法更新听写设置'
  }
}
