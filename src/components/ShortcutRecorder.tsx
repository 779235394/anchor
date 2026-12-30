import { useEffect, useState } from 'react';
import { Keyboard, RotateCcw } from 'lucide-react';
import { defaultQuickCaptureShortcut, isMacPlatform } from '@/services/storage';
import { getDict } from '@/i18n';
import type { Lang } from '@/domain/types';

const MODIFIER_CODES = new Set([
  'ShiftLeft',
  'ShiftRight',
  'ControlLeft',
  'ControlRight',
  'AltLeft',
  'AltRight',
  'MetaLeft',
  'MetaRight',
  'OSLeft',
  'OSRight',
]);

const CODE_TO_KEY: Record<string, string> = {
  Space: 'Space',
  Minus: 'Minus',
  Equal: 'Equal',
  BracketLeft: 'BracketLeft',
  BracketRight: 'BracketRight',
  Backslash: 'Backslash',
  Semicolon: 'Semicolon',
  Quote: 'Quote',
  Comma: 'Comma',
  Period: 'Period',
  Slash: 'Slash',
  Backquote: 'Backquote',
  Enter: 'Enter',
  Backspace: 'Backspace',
  Tab: 'Tab',
  Delete: 'Delete',
  Insert: 'Insert',
  Home: 'Home',
  End: 'End',
  PageUp: 'PageUp',
  PageDown: 'PageDown',
  ArrowUp: 'ArrowUp',
  ArrowDown: 'ArrowDown',
  ArrowLeft: 'ArrowLeft',
  ArrowRight: 'ArrowRight',
  CapsLock: 'CapsLock',
  NumLock: 'NumLock',
  ScrollLock: 'ScrollLock',
  PrintScreen: 'PrintScreen',
  Pause: 'Pause',
  Escape: 'Escape',
  NumpadAdd: 'NumpadAdd',
  NumpadSubtract: 'NumpadSubtract',
  NumpadMultiply: 'NumpadMultiply',
  NumpadDivide: 'NumpadDivide',
  NumpadDecimal: 'NumpadDecimal',
  NumpadEnter: 'NumpadEnter',
  NumpadEqual: 'NumpadEqual',
  AudioVolumeUp: 'AudioVolumeUp',
  AudioVolumeDown: 'AudioVolumeDown',
  AudioVolumeMute: 'AudioVolumeMute',
  MediaPlay: 'MediaPlay',
  MediaPause: 'MediaPause',
  MediaPlayPause: 'MediaPlayPause',
  MediaStop: 'MediaStop',
  MediaTrackNext: 'MediaTrackNext',
  MediaTrackPrevious: 'MediaTrackPrevious',
};

const KEY_CAP_LABELS: Record<string, string> = {
  space: 'Space',
  minus: '-',
  equal: '=',
  bracketleft: '[',
  bracketright: ']',
  backslash: '\\',
  semicolon: ';',
  quote: "'",
  comma: ',',
  period: '.',
  slash: '/',
  backquote: '`',
  escape: 'Esc',
  delete: 'Del',
  insert: 'Ins',
  pageup: 'PgUp',
  pagedown: 'PgDn',
  arrowup: '↑',
  arrowdown: '↓',
  arrowleft: '←',
  arrowright: '→',
  printscreen: 'PrtSc',
  scrolllock: 'ScrLk',
  numpadadd: 'Num+',
  numpadsubtract: 'Num-',
  numpadmultiply: 'Num*',
  numpaddivide: 'Num/',
  numpaddecimal: 'Num.',
  numpadenter: 'NumEnter',
  numpadequal: 'Num=',
  audiovolumeup: 'Vol+',
  audiovolumedown: 'Vol-',
  audiovolumemute: 'Mute',
  mediaplay: 'Play',
  mediapause: 'Pause',
  mediaplaypause: 'Play/Pause',
  mediastop: 'Stop',
  mediatracknext: 'Next',
  mediatrackprevious: 'Prev',
};

/** 将浏览器物理键码映射为 Tauri global-hotkey 可解析的主键名称 */
function codeToPrimaryKey(code: string): string | null {
  if (/^Key[A-Z]$/.test(code)) return code.slice(3);
  if (/^Digit[0-9]$/.test(code)) return code.slice(5);
  if (/^Numpad[0-9]$/.test(code)) return code;
  if (/^F([1-9]|1[0-9]|2[0-4])$/.test(code)) return code;
  return CODE_TO_KEY[code] || null;
}

/** 将标准快捷键字符串拆分为适配当前平台的键帽显示文本数组 */
export function formatShortcutCaps(shortcut: string, mac = isMacPlatform()): string[] {
  if (!shortcut) return [];
  return shortcut
    .split('+')
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part) => {
      const low = part.toLowerCase();
      if (low === 'commandorcontrol' || low === 'cmdorctrl' || low === 'super' || low === 'meta') {
        return mac ? '⌘' : 'Ctrl';
      }
      if (low === 'control' || low === 'ctrl') return mac ? '⌃' : 'Ctrl';
      if (low === 'alt' || low === 'option') return mac ? '⌥' : 'Alt';
      if (low === 'shift') return mac ? '⇧' : 'Shift';
      if (low === 'backspace') return mac ? '⌫' : 'Backspace';
      if (/^numpad[0-9]$/.test(low)) return `Num${low.slice(6)}`;
      if (KEY_CAP_LABELS[low]) return KEY_CAP_LABELS[low];
      return part.length === 1 ? part.toUpperCase() : part;
    });
}

interface ShortcutRecorderProps {
  value: string;
  defaultValue?: string;
  disabled?: boolean;
  lang: Lang;
  /** 紧凑矩阵模式：单键帽框直接点击录制，非默认值时在左侧展示轻量重置图标，确保多行控件垂直对齐 */
  compact?: boolean;
  onChange: (nextShortcut: string) => Promise<{ ok: boolean; error?: string }>;
}

/** 全局快捷键录制组件：支持任意单个非修饰键及任意修饰键组合，按单独 Esc 取消录制 */
export function ShortcutRecorder({
  value,
  defaultValue,
  disabled,
  lang,
  compact = false,
  onChange,
}: ShortcutRecorderProps) {
  const t = getDict(lang);
  const mac = isMacPlatform();
  const [recording, setRecording] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!recording) return;

    const handleKeyDown = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();

      if (e.code === 'Escape' && !e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey) {
        setRecording(false);
        setError(null);
        return;
      }

      if (MODIFIER_CODES.has(e.code)) return;

      const primary = codeToPrimaryKey(e.code);
      if (!primary) return;

      const parts: string[] = [];
      if (mac) {
        if (e.metaKey) parts.push('CommandOrControl');
        if (e.ctrlKey) parts.push('Control');
      } else {
        if (e.ctrlKey) parts.push('CommandOrControl');
        if (e.metaKey) parts.push('Super');
      }
      if (e.altKey) parts.push('Alt');
      if (e.shiftKey) parts.push('Shift');
      parts.push(primary);

      const nextShortcut = parts.join('+');
      setRecording(false);
      setError(null);
      setSaving(true);
      void onChange(nextShortcut).then((res) => {
        setSaving(false);
        if (!res.ok && res.error) {
          setError(res.error);
        }
      });
    };

    window.addEventListener('keydown', handleKeyDown, true);
    return () => window.removeEventListener('keydown', handleKeyDown, true);
  }, [recording, mac, onChange]);

  const caps = formatShortcutCaps(value, mac);
  const defaultSc = defaultValue || defaultQuickCaptureShortcut();

  let recorderBody: React.ReactNode = <span>{t.qcRecordBtn}</span>;
  if (recording) {
    recorderBody = <span>{t.qcRecordingHint}</span>;
  } else if (caps.length > 0) {
    recorderBody = (
      <span className="inline-flex items-center gap-1">
        {caps.map((cap, idx) => (
          <kbd
            key={`${cap}-${idx}`}
            className="ap-kbd ap-din px-2 py-0.5 text-[12px] font-semibold"
            style={{
              color: 'var(--text-1)',
            }}
          >
            {cap}
          </kbd>
        ))}
      </span>
    );
  }

  if (compact) {
    return (
      <div className="inline-flex flex-col items-end gap-1">
        <div className="inline-flex items-center gap-1.5">
          {value !== defaultSc && (
            <button
              type="button"
              disabled={disabled || saving}
              title={t.qcResetShortcut}
              aria-label={t.qcResetShortcut}
              onClick={() => {
                setError(null);
                setRecording(false);
                setSaving(true);
                void onChange(defaultSc).then((res) => {
                  setSaving(false);
                  if (!res.ok && res.error) setError(res.error);
                });
              }}
              className="w-6 h-6 rounded-[6px] inline-flex items-center justify-center ap-ease hover:opacity-85 disabled:opacity-40"
              style={{
                color: 'var(--text-3)',
                background: 'transparent',
              }}
            >
              <RotateCcw className="w-3.5 h-3.5" />
            </button>
          )}

          <button
            type="button"
            disabled={disabled || saving}
            title={t.qcRecordBtn}
            onClick={() => {
              setError(null);
              setRecording((v) => !v);
            }}
            className="h-[30px] min-w-[112px] px-2.5 rounded-[8px] inline-flex items-center justify-center gap-1.5 text-[12px] font-medium ap-ease disabled:opacity-40"
            style={{
              background: recording ? 'var(--accent-soft)' : 'var(--bg-subtle)',
              color: recording ? 'var(--accent)' : 'var(--text-1)',
              border: recording
                ? '1.5px solid var(--accent)'
                : '1px solid var(--hairline)',
            }}
          >
            {recorderBody}
          </button>
        </div>

        {error && (
          <div
            className="text-[11.5px] px-2.5 py-1 rounded-[7px] max-w-[300px] text-right"
            style={{
              background: 'var(--status-red-soft)',
              color: 'var(--status-red)',
            }}
          >
            {error}
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          disabled={disabled || saving}
          onClick={() => {
            setError(null);
            setRecording((v) => !v);
          }}
          className="px-3.5 py-2 rounded-[10px] inline-flex items-center gap-2.5 text-[13px] font-medium ap-ease disabled:opacity-50"
          style={{
            background: recording ? 'var(--accent-soft)' : 'var(--bg-subtle)',
            color: recording ? 'var(--accent)' : 'var(--text-1)',
            border: recording
              ? '1.5px solid var(--accent)'
              : '1px solid var(--hairline)',
          }}
        >
          <Keyboard className="w-4 h-4 shrink-0" />
          {recorderBody}
        </button>

        {!recording && (
          <button
            type="button"
            disabled={disabled || saving}
            onClick={() => {
              setError(null);
              setRecording(true);
            }}
            className="ap-btn ap-btn-sm disabled:opacity-50"
          >
            {t.qcRecordBtn}
          </button>
        )}

        {value !== defaultSc && (
          <button
            type="button"
            disabled={disabled || saving}
            onClick={() => {
              setError(null);
              setRecording(false);
              setSaving(true);
              void onChange(defaultSc).then((res) => {
                setSaving(false);
                if (!res.ok && res.error) setError(res.error);
              });
            }}
            className="ap-btn ap-btn-sm disabled:opacity-50"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            {t.qcResetShortcut}
          </button>
        )}
      </div>

      {error && (
        <div
          className="text-[12px] px-3 py-1.5 rounded-[8px]"
          style={{
            background: 'var(--status-red-soft)',
            color: 'var(--status-red)',
          }}
        >
          {error}
        </div>
      )}
    </div>
  );
}
