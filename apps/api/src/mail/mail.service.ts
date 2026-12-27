import { Injectable, Logger } from '@nestjs/common';
import type { Locale } from '@editor/schema';
import nodemailer from 'nodemailer';
import { config } from '../config.js';

export type Letter = { to: string; subject: string; text: string };
type Kind = 'verify' | 'reset' | 'invite';

const TEXT: Record<Locale, Record<Kind, (link: string, extra: string) => [string, string]>> = {
  ru: {
    verify: (l) => ['Подтвердите почту', `Чтобы подтвердить почту, откройте ссылку:\n${l}\n\nСсылка работает 24 часа. Если вы не регистрировались, ничего делать не нужно.`],
    reset: (l) => ['Новый пароль', `Чтобы задать новый пароль, откройте ссылку:\n${l}\n\nСсылка работает 1 час. Если вы не просили её, просто удалите письмо.`],
    invite: (l, w) => [`Приглашение в «${w}»`, `Вас пригласили в рабочее пространство «${w}». Принять приглашение:\n${l}\n\nСсылка работает 7 дней.`],
  },
  ky: {
    verify: (l) => ['Почтаңызды ырастаңыз', `Почтаңызды ырастоо үчүн шилтемени ачыңыз:\n${l}\n\nШилтеме 24 саат иштейт. Эгер катталбаган болсоңуз, эч нерсе кылуунун кереги жок.`],
    reset: (l) => ['Жаңы сырсөз', `Жаңы сырсөз коюу үчүн шилтемени ачыңыз:\n${l}\n\nШилтеме 1 саат иштейт. Эгер сурабасаңыз, катты өчүрүп салыңыз.`],
    invite: (l, w) => [`«${w}» мейкиндигине чакыруу`, `Сизди «${w}» жумуш мейкиндигине чакырышты. Чакырууну кабыл алуу:\n${l}\n\nШилтеме 7 күн иштейт.`],
  },
  en: {
    verify: (l) => ['Confirm your email', `To confirm your email, open this link:\n${l}\n\nThe link works for 24 hours. If you did not sign up, you can ignore this email.`],
    reset: (l) => ['New password', `To set a new password, open this link:\n${l}\n\nThe link works for 1 hour. If you did not ask for it, delete this email.`],
    invite: (l, w) => [`Invitation to "${w}"`, `You have been invited to the workspace "${w}". Accept the invitation:\n${l}\n\nThe link works for 7 days.`],
  },
};

const PATH: Record<Kind, string> = { verify: '/verify', reset: '/reset', invite: '/invite' };

@Injectable()
export class MailService {
  private readonly log = new Logger('Mail');
  private readonly transport = config.SMTP_URL ? nodemailer.createTransport(config.SMTP_URL) : null;

  /** Письмо не должно ронять запрос: при сбое пользователь просит его ещё раз. */
  send(kind: Kind, locale: Locale, to: string, token: string, extra = ''): void {
    // Токен после #: так он не попадает в логи серверов и в Referer.
    const link = `${config.WEB_ORIGIN}${PATH[kind]}#${token}`;
    const [subject, text] = TEXT[locale][kind](link, extra.replace(/[\r\n]+/g, ' '));
    this.deliver({ to, subject: subject.replace(/[\r\n]+/g, ' '), text }).catch((e: unknown) =>
      this.log.error(`Письмо не ушло (${kind})`, e instanceof Error ? e.stack : String(e)),
    );
  }

  async deliver(letter: Letter): Promise<void> {
    if (this.transport) await this.transport.sendMail({ from: config.MAIL_FROM, ...letter });
    else if (config.NODE_ENV !== 'production') this.log.log(`${letter.to}: ${letter.subject}\n${letter.text}`);
    else throw new Error('SMTP_URL не задан');
  }
}
