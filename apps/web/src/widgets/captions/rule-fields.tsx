'use client';

import type { CaptionRules } from '@editor/checks';
import { useTranslations } from 'next-intl';
import { Row } from '../inspector/style';

const FIELDS: { key: keyof CaptionRules; min: number; max: number; step: number }[] = [
  { key: 'chars', min: 5, max: 200, step: 1 }, { key: 'lines', min: 1, max: 6, step: 1 }, { key: 'minSeconds', min: 0, max: 10, step: 0.1 }, { key: 'speed', min: 5, max: 60, step: 1 }, { key: 'gap', min: 0, max: 50, step: 1 },
];
/** TX-22. Правила читаемости числами. */
export function RuleFields({ rules, readOnly, put }: { rules: CaptionRules; readOnly: boolean; put: (rules: CaptionRules) => void }) {
  const t = useTranslations('titles');
  return FIELDS.map((f) => (
    <Row key={f.key} label={t(`rule.${f.key}`)}>
      <input
        key={rules[f.key]} type="number" aria-label={t(`rule.${f.key}`)} defaultValue={rules[f.key]} min={f.min} max={f.max} step={f.step} disabled={readOnly} className="h-8 w-20 rounded bg-raised px-2 text-sm"
        onBlur={(e) => { const v = Number(e.target.value); if (e.target.value === '' || !(v >= f.min && v <= f.max)) e.target.value = String(rules[f.key]); else if (v !== rules[f.key]) put({ ...rules, [f.key]: f.step === 1 ? Math.round(v) : v }); }}
      />
    </Row>
  ));
}
