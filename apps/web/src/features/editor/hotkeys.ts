import { transitionPrefs } from './prefs';
import type { EditorSession, Tool } from './session';

export type KeyGroup = 'play' | 'edit' | 'tools' | 'view' | 'marks';
export type Hotkey = {
  id: string;
  group: KeyGroup;
  /** Физические клавиши: работают и в русской, и в кыргызской раскладке. mod: Ctrl, на Mac Cmd. */
  keys: string[];
  run: (s: EditorSession) => void;
  /** Повторять, пока клавиша зажата. */
  repeat?: boolean;
};

const tool = (id: Tool, key: string): Hotkey => ({ id: `tool.${id}`, group: 'tools', keys: [key], run: (s) => s.ui.setState({ tool: id }) });

/** Раздел 17.3 ТЗ. Редактор клавиш появится позже, список уже один на всё приложение. */
export const HOTKEYS: Hotkey[] = [
  { id: 'toggle', group: 'play', keys: ['Space'], run: (s) => s.toggle() },
  { id: 'forward', group: 'play', keys: ['KeyL'], run: (s) => s.shuttle(1) },
  { id: 'back', group: 'play', keys: ['KeyJ'], run: (s) => s.shuttle(-1) },
  { id: 'stop', group: 'play', keys: ['KeyK'], run: (s) => s.hold(true) },
  { id: 'frameBack', group: 'play', keys: ['ArrowLeft'], run: (s) => s.nudge(-1), repeat: true },
  { id: 'frameForward', group: 'play', keys: ['ArrowRight'], run: (s) => s.nudge(1), repeat: true },
  { id: 'fiveBack', group: 'play', keys: ['Shift+ArrowLeft'], run: (s) => s.nudge(-5), repeat: true },
  { id: 'fiveForward', group: 'play', keys: ['Shift+ArrowRight'], run: (s) => s.nudge(5), repeat: true },
  { id: 'prevCut', group: 'play', keys: ['ArrowUp'], run: (s) => s.jump(-1), repeat: true },
  { id: 'nextCut', group: 'play', keys: ['ArrowDown'], run: (s) => s.jump(1), repeat: true },
  { id: 'timecode', group: 'play', keys: ['0–9'], run: () => {} },
  { id: 'home', group: 'play', keys: ['Home'], run: (s) => s.home() },
  { id: 'end', group: 'play', keys: ['End'], run: (s) => s.end() },

  { id: 'markIn', group: 'marks', keys: ['KeyI'], run: (s) => s.mark('in') },
  { id: 'markOut', group: 'marks', keys: ['KeyO'], run: (s) => s.mark('out') },
  { id: 'clearMarks', group: 'marks', keys: ['Alt+KeyX'], run: (s) => s.clearMarks() },
  { id: 'markSelection', group: 'marks', keys: ['Slash'], run: (s) => s.markSelection() },
  { id: 'marker', group: 'marks', keys: ['KeyM'], run: (s) => s.marker() },
  { id: 'nextMarker', group: 'marks', keys: ['Shift+KeyM'], run: (s) => s.jumpMarker(1) },
  { id: 'prevMarker', group: 'marks', keys: ['Mod+Shift+KeyM'], run: (s) => s.jumpMarker(-1) },

  { id: 'insert', group: 'edit', keys: ['Comma'], run: (s) => s.insertSource('insert') },
  { id: 'overwrite', group: 'edit', keys: ['Period'], run: (s) => s.insertSource('overwrite') },
  { id: 'lift', group: 'edit', keys: ['Semicolon'], run: (s) => s.removeMarked(false) },
  { id: 'extract', group: 'edit', keys: ['Quote'], run: (s) => s.removeMarked(true) },
  { id: 'cutHere', group: 'edit', keys: ['Mod+KeyK'], run: (s) => s.razor() },
  { id: 'cutAll', group: 'edit', keys: ['Mod+Shift+KeyK'], run: (s) => s.razor(true) },
  { id: 'trimHead', group: 'edit', keys: ['KeyQ'], run: (s) => s.trimToPlayhead('start') },
  { id: 'trimTail', group: 'edit', keys: ['KeyW'], run: (s) => s.trimToPlayhead('end') },
  { id: 'remove', group: 'edit', keys: ['Delete', 'Backspace'], run: (s) => s.removeSelected(false) },
  { id: 'rippleRemove', group: 'edit', keys: ['Shift+Delete', 'Shift+Backspace'], run: (s) => s.removeSelected(true) },
  { id: 'nudgeLeft', group: 'edit', keys: ['Alt+ArrowLeft'], run: (s) => s.moveBy(-s.step), repeat: true },
  { id: 'nudgeRight', group: 'edit', keys: ['Alt+ArrowRight'], run: (s) => s.moveBy(s.step), repeat: true },
  { id: 'link', group: 'edit', keys: ['Mod+KeyL'], run: (s) => s.toggleLink() },
  { id: 'enable', group: 'edit', keys: ['Shift+KeyE'], run: (s) => s.toggleEnabled() },
  { id: 'speed', group: 'edit', keys: ['Mod+KeyR'], run: (s) => s.state.selection.size > 0 && s.ui.setState({ dialog: { kind: 'speed' } }) },
  { id: 'gain', group: 'edit', keys: ['KeyG'], run: (s) => s.state.selection.size > 0 && s.ui.setState({ dialog: { kind: 'gain' } }) },
  { id: 'copy', group: 'edit', keys: ['Mod+KeyC'], run: (s) => s.copy() },
  { id: 'cut', group: 'edit', keys: ['Mod+KeyX'], run: (s) => s.copy(true) },
  { id: 'paste', group: 'edit', keys: ['Mod+KeyV'], run: (s) => s.paste('overwrite') },
  { id: 'pasteInsert', group: 'edit', keys: ['Mod+Shift+KeyV'], run: (s) => s.paste('insert') },
  { id: 'pasteAttributes', group: 'edit', keys: ['Mod+Alt+KeyV'], run: (s) => s.copied && s.state.selection.size > 0 && s.ui.setState({ dialog: { kind: 'attributes' } }) },
  { id: 'transition', group: 'edit', keys: ['Mod+KeyD'], run: (s) => s.applyTransition(transitionPrefs().video) },
  { id: 'soundTransition', group: 'edit', keys: ['Mod+Shift+KeyD'], run: (s) => s.applyTransition(transitionPrefs().sound) },
  { id: 'freeze', group: 'edit', keys: ['Shift+KeyH'], run: (s) => s.freeze() },
  { id: 'speedLines', group: 'view', keys: ['Shift+KeyR'], run: (s) => s.ui.setState((x) => ({ speedLines: !x.speedLines })) },
  { id: 'volumeLines', group: 'view', keys: ['Shift+KeyG'], run: (s) => s.ui.setState((x) => ({ volumeLines: !x.volumeLines })) },
  { id: 'prevKey', group: 'edit', keys: ['BracketLeft'], run: (s) => s.jumpKey(-1), repeat: true },
  { id: 'nextKey', group: 'edit', keys: ['BracketRight'], run: (s) => s.jumpKey(1), repeat: true },
  { id: 'selectAll', group: 'edit', keys: ['Mod+KeyA'], run: (s) => s.selectAll() },
  { id: 'selectClip', group: 'edit', keys: ['KeyD'], run: (s) => s.selectUnder() },
  { id: 'matchFrame', group: 'edit', keys: ['KeyF'], run: (s) => s.matchFrame() },
  { id: 'reverseMatch', group: 'edit', keys: ['Shift+KeyF'], run: (s) => s.reverseMatch() },
  { id: 'undo', group: 'edit', keys: ['Mod+KeyZ'], run: (s) => s.travel('undo'), repeat: true },
  { id: 'redo', group: 'edit', keys: ['Mod+Shift+KeyZ', 'Mod+KeyY'], run: (s) => s.travel('redo'), repeat: true },

  tool('select', 'KeyV'), tool('forward', 'KeyA'), tool('ripple', 'KeyB'), tool('roll', 'KeyN'),
  tool('rate', 'KeyR'), tool('razor', 'KeyC'), tool('slip', 'KeyY'), tool('slide', 'KeyU'),

  { id: 'snap', group: 'view', keys: ['KeyS'], run: (s) => s.ui.setState((x) => ({ snapping: !x.snapping })) },
  { id: 'zoomIn', group: 'view', keys: ['Equal'], run: (s) => s.zoom(1 / 1.5), repeat: true },
  { id: 'zoomOut', group: 'view', keys: ['Minus'], run: (s) => s.zoom(1.5), repeat: true },
  { id: 'fit', group: 'view', keys: ['Backslash'], run: (s) => s.fit() },
  { id: 'maximize', group: 'view', keys: ['Backquote'], run: (s) => s.ui.setState((x) => ({ maximized: x.maximized ? null : x.focus })) },
  { id: 'panelLibrary', group: 'view', keys: ['Shift+Digit1'], run: (s) => focusPanel(s, 'library') },
  { id: 'panelSource', group: 'view', keys: ['Shift+Digit2'], run: (s) => focusPanel(s, 'source') },
  { id: 'panelProps', group: 'view', keys: ['Shift+Digit5'], run: (s) => s.setSide('props') },
  { id: 'panelEffects', group: 'view', keys: ['Shift+Digit6'], run: (s) => s.setSide('effects') },
  { id: 'panelScopes', group: 'view', keys: ['Shift+Digit7'], run: (s) => s.setSide('scopes') },
  { id: 'panelTimeline', group: 'view', keys: ['Shift+Digit3'], run: (s) => focusPanel(s, 'timeline') },
  { id: 'panelProgram', group: 'view', keys: ['Shift+Digit4'], run: (s) => focusPanel(s, 'program') },
  { id: 'export', group: 'view', keys: ['Mod+KeyM', 'Mod+KeyE'], run: (s) => s.ui.setState({ dialog: { kind: 'export' } }) },
  { id: 'keys', group: 'view', keys: ['F1', 'Shift+Slash'], run: (s) => s.ui.setState({ dialog: { kind: 'keys' } }) },
];

function focusPanel(s: EditorSession, focus: 'library' | 'source' | 'timeline' | 'program'): void {
  s.ui.setState({ focus });
  if (focus === 'source') s.setSide('source');
  const panel = document.querySelector<HTMLElement>(`[data-panel="${focus}"]`);
  // В медиатеке встаём на первый файл: дальше работают стрелки и Enter.
  (panel?.querySelector<HTMLElement>('[data-media] button[aria-pressed]') ?? panel)?.focus();
}

const isMac = () => /Mac|iPhone|iPad/.test(navigator.platform);

export function chordOf(e: KeyboardEvent): string {
  const mod = isMac() ? e.metaKey : e.ctrlKey;
  return `${mod ? 'Mod+' : ''}${e.altKey ? 'Alt+' : ''}${e.shiftKey ? 'Shift+' : ''}${e.code}`;
}

const NAMES: Record<string, string> = {
  Comma: ',', Period: '.', Semicolon: ';', Quote: "'", BracketLeft: '[', BracketRight: ']', Slash: '/', Backslash: '\\', Backquote: '`', Equal: '+', Minus: '−', ArrowLeft: '←', ArrowRight: '→', ArrowUp: '↑', ArrowDown: '↓', Delete: 'Del',
};
export function keyLabel(chord: string): string {
  const mac = typeof navigator !== 'undefined' && isMac();
  return chord
    .split('+')
    .map((k) => (k === 'Mod' ? (mac ? '⌘' : 'Ctrl') : k === 'Alt' && mac ? '⌥' : (NAMES[k] ?? k.replace(/^(Key|Digit)/, ''))))
    .join('+');
}

/** Цифры и знак сразу открывают поле таймкода, как в Premiere: +15 и Enter. */
function timecodeStart(e: KeyboardEvent): string | null {
  if (e.ctrlKey || e.metaKey || e.altKey) return null;
  if (e.code === 'NumpadAdd' || e.key === '+') return '+';
  if (e.code === 'NumpadSubtract') return '-';
  if (/^[0-9]$/.test(e.key) && !e.shiftKey) return e.key;
  return e.shiftKey && e.code === 'Minus' ? '-' : null;
}

const byChord = new Map(HOTKEYS.flatMap((h) => h.keys.map((k) => [k, h] as const)));

/** Поле ввода и окно забирают клавиши себе. */
const typing = (t: EventTarget | null) =>
  t instanceof HTMLElement && (t.closest('input:not([type=range]):not([type=checkbox]), textarea, select, dialog, [role=menu]') !== null || t.isContentEditable);

export function installHotkeys(s: EditorSession): () => void {
  const down = (e: KeyboardEvent) => {
    if (typing(e.target)) return;
    const text = timecodeStart(e);
    if (text) {
      e.preventDefault();
      return s.ui.setState({ typing: { which: s.active, text } });
    }
    const h = byChord.get(chordOf(e));
    if (!h) return;
    // Стрелки и Enter внутри медиатеки ходят по файлам.
    if (e.target instanceof HTMLElement && e.target.closest('[data-panel=library]') && (/^Arrow|^Home|^End/.test(e.code) || (e.code === 'Delete') || (e.code === 'KeyA' && (e.ctrlKey || e.metaKey)))) return;
    // Без этого Ctrl+R перезагрузил бы страницу, а пробел нажал бы кнопку в фокусе.
    e.preventDefault();
    if (e.repeat && !h.repeat) return;
    if (e.target instanceof HTMLButtonElement && h.id === 'toggle') e.target.blur();
    h.run(s);
  };
  const up = (e: KeyboardEvent) => {
    if (e.code === 'KeyK') s.hold(false);
  };
  addEventListener('keydown', down);
  addEventListener('keyup', up);
  return () => {
    removeEventListener('keydown', down);
    removeEventListener('keyup', up);
  };
}
