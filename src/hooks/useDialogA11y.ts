import { useEffect, useRef } from 'react';

interface DialogStackEntry {
  id: number;
  onClose: () => void;
  disableEscape: boolean;
}

const dialogStack: DialogStackEntry[] = [];
let nextDialogId = 1;
let listenerAttached = false;

/** 判断键盘事件是否处于中文/日文等输入法组合态，避免选词回车或取消误触快捷键 */
export function isImeComposing(
  e: KeyboardEvent | { nativeEvent?: KeyboardEvent; isComposing?: boolean; keyCode?: number },
): boolean {
  const native = 'nativeEvent' in e && e.nativeEvent ? e.nativeEvent : (e as KeyboardEvent);
  return Boolean(native.isComposing || native.keyCode === 229);
}

/** 查询当前是否已有活跃弹窗挂载（供全局快捷键屏蔽视图切换与新建动作） */
export function hasOpenDialog(): boolean {
  return dialogStack.length > 0;
}

/** 全局捕获阶段 Escape 处理器：严格按 LIFO 栈仅关闭最顶层弹窗并阻止穿透 */
function handleGlobalDialogKeyDown(e: KeyboardEvent) {
  if (dialogStack.length === 0) return;
  if (e.key !== 'Escape') return;
  if (isImeComposing(e)) return;
  const top = dialogStack[dialogStack.length - 1];
  if (!top) return;
  if (top.disableEscape) {
    e.preventDefault();
    e.stopImmediatePropagation();
    return;
  }
  e.preventDefault();
  e.stopImmediatePropagation();
  top.onClose();
}

function syncGlobalListener() {
  if (typeof window === 'undefined') return;
  if (dialogStack.length > 0 && !listenerAttached) {
    window.addEventListener('keydown', handleGlobalDialogKeyDown, true);
    listenerAttached = true;
  } else if (dialogStack.length === 0 && listenerAttached) {
    window.removeEventListener('keydown', handleGlobalDialogKeyDown, true);
    listenerAttached = false;
  }
}

/**
 * 统一弹窗无障碍与 Escape 栈钩子：
 * - 打开时压入全局 LIFO 弹窗栈，按 Escape 仅关闭最顶层弹窗且自动跳过输入法组合态
 * - 自动维护全局 hasOpenDialog() 状态，避免弹窗开启期间误触 Cmd/Ctrl+1..9 或 Cmd/Ctrl+N
 */
export function useDialogA11y(
  open: boolean,
  onClose: () => void,
  options?: { disableEscape?: boolean },
): void {
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const disableEscape = Boolean(options?.disableEscape);
  const disableEscapeRef = useRef(disableEscape);
  disableEscapeRef.current = disableEscape;

  const entryRef = useRef<DialogStackEntry | null>(null);

  useEffect(() => {
    if (!open) {
      entryRef.current = null;
      return;
    }
    const id = nextDialogId++;
    const entry: DialogStackEntry = {
      id,
      onClose: () => onCloseRef.current(),
      disableEscape: disableEscapeRef.current,
    };
    entryRef.current = entry;
    dialogStack.push(entry);
    syncGlobalListener();

    return () => {
      entryRef.current = null;
      const idx = dialogStack.findIndex((item) => item.id === id);
      if (idx >= 0) {
        dialogStack.splice(idx, 1);
      }
      syncGlobalListener();
    };
  }, [open]);

  useEffect(() => {
    if (entryRef.current) {
      entryRef.current.disableEscape = disableEscape;
    }
  }, [disableEscape]);
}
