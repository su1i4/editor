import type { ProjectDoc, Tick } from '@editor/schema';

/** Команда, которая исправляет замечание. Её же нажимает человек и вызывает помощник. */
export type Fix = { id: string; args: Record<string, unknown> };
/** Все замечания. У каждого есть текст на трёх языках, за этим следит тест интерфейса. */
export const PROBLEM_KEYS = [
  'gap', 'flash', 'wordCut', 'repeat', 'length', 'captionShift', 'captionZone', 'captionFast', 'captionLines', 'captionShort', 'letters', 'quiet', 'loud', 'peak', 'musicLoud',
  'longShot', 'transitionShort', 'faceCut', 'dark', 'frozen', 'hot', 'fileAbsent', 'phraseAbsent',
  'missing', 'uploading', 'gaps', 'personMissing', 'upscale', 'bars', 'crop', 'silent', 'longAnimation', 'proxy', 'unreadable', 'lutLost', 'fontMissing', 'fontLost',
] as const;
export type ProblemKey = (typeof PROBLEM_KEYS)[number];

/** stop: с этим ролик не выйдет. warn: выйдет, но стоит посмотреть. */
export type Level = 'stop' | 'warn';
export type Problem = {
  /** CH-01…CH-16 из раздела 37 или EX: относится к настройкам файла. */
  rule: string;
  /** По нему интерфейс берёт текст. */
  key: ProblemKey;
  level: Level;
  /** Для автопилота: обязан исправить до сдачи. Человек мог так задумать, ему это совет. */
  strict: Level;
  values?: Record<string, string | number>;
  at?: Tick;
  to?: Tick;
  itemId?: string;
  /** Мешает только этому способу экспорта. */
  runner?: 'browser' | 'server';
  fix?: Fix[];
};

/** Слово расшифровки. Время в тиках исходника. */
export type SpokenWord = { from: Tick; to: Tick; text: string };
export type Span = { from: Tick; to: Tick };

/** Всё необязательное приходит от замеров и разбора. Чего нет, те правила молчат. */
export type CheckInput = {
  doc: ProjectDoc;
  sequenceId: string;
  /** Проверить только эти участки. Без них: вся секвенция. */
  ranges?: Span[];
  words?: Readonly<Record<string, readonly SpokenWord[]>>;
  /** Каких букв текста нет в шрифте. */
  missingLetters?: (font: string, text: string) => string[];
  measured?: {
    lufs?: number | null;
    peakDb?: number;
    hot?: Span[];
    dark?: Span[];
    frozen?: Span[];
    /** Где лицо не помещается в кадр. */
    faceCut?: Span[];
    /** Насколько речь громче музыки в этом месте, дБ. */
    balance?: (Span & { itemId: string; db: number })[];
  };
  /** Правила жанра. */
  norms?: { maxShot?: Tick };
  brief?: {
    target?: Tick;
    /** Файлы, которые обязаны быть в кадре. */
    files?: { id: string; name: string }[];
    /** Фразы исходника, которые обязаны прозвучать. */
    phrases?: { mediaRefId: string; from: Tick; to: Tick; text: string }[];
  };
};
