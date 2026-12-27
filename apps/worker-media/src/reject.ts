import type { AssetError } from '@editor/schema';

/** С файлом что-то не так, повтор не поможет. Код увидит пользователь. */
export class Rejected extends Error {
  constructor(readonly code: AssetError, detail = '') {
    super(detail ? `${code}: ${detail}` : code);
  }
}
