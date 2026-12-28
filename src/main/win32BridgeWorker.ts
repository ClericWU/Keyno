import { execFile } from 'node:child_process';
import path from 'node:path';
import readline from 'node:readline';
// eslint-disable-next-line @typescript-eslint/no-var-requires
const koffi = require('koffi');

const WH_KEYBOARD_LL = 13;
const WM_KEYDOWN = 0x0100;
const WM_KEYUP = 0x0101;
const WM_SYSKEYDOWN = 0x0104;
const WM_SYSKEYUP = 0x0105;
const PM_REMOVE = 0x0001;

const VK_ESCAPE = 0x1b;
const VK_CONTROL = 0x11;
const VK_V = 0x56;
const VK_MENU = 0x12;
const VK_RMENU = 0xa5;
const VK_LMENU = 0xa4;

const LLKHF_INJECTED = 0x10;
const INPUT_KEYBOARD = 1;
const KEYEVENTF_EXTENDEDKEY = 0x0001;
const KEYEVENTF_KEYUP = 0x0002;
const PROCESS_QUERY_LIMITED_INFORMATION = 0x1000;

const user32 = koffi.load('user32.dll');
const kernel32 = koffi.load('kernel32.dll');

const KBDLLHOOKSTRUCT = koffi.struct('KBDLLHOOKSTRUCT', {
  vkCode: 'uint32',
  scanCode: 'uint32',
  flags: 'uint32',
  time: 'uint32',
  dwExtraInfo: 'uintptr_t',
});

const LowLevelKeyboardProc = koffi.proto(
  'intptr_t __stdcall LowLevelKeyboardProc(int nCode, uintptr_t wParam, void* lParam)',
);

const SetWindowsHookExW = user32.func(
  'void* __stdcall SetWindowsHookExW(int idHook, LowLevelKeyboardProc* lpfn, void* hMod, uint32 dwThreadId)',
);
const UnhookWindowsHookEx = user32.func(
  'bool __stdcall UnhookWindowsHookEx(void* hhk)',
);
const CallNextHookEx = user32.func(
  'intptr_t __stdcall CallNextHookEx(void* hhk, int nCode, uintptr_t wParam, void* lParam)',
);
const PeekMessageW = user32.func(
  'bool __stdcall PeekMessageW(uint8* lpMsg, void* hWnd, uint32 wMsgFilterMin, uint32 wMsgFilterMax, uint32 wRemoveMsg)',
);
const TranslateMessage = user32.func(
  'bool __stdcall TranslateMessage(uint8* lpMsg)',
);
const DispatchMessageW = user32.func(
  'intptr_t __stdcall DispatchMessageW(uint8* lpMsg)',
);
const GetForegroundWindow = user32.func(
  'void* __stdcall GetForegroundWindow()',
);
const GetWindowThreadProcessId = user32.func(
  'uint32 __stdcall GetWindowThreadProcessId(void* hWnd, _Out_ uint32* lpdwProcessId)',
);
const GetWindowTextW = user32.func(
  'int __stdcall GetWindowTextW(void* hWnd, _Out_ uint16* lpString, int nMaxCount)',
);
const SendInput = user32.func(
  'uint32 __stdcall SendInput(uint32 nInputs, uint8* pInputs, int cbSize)',
);
const GetAsyncKeyState = user32.func(
  'int16 __stdcall GetAsyncKeyState(int vKey)',
);
const GetClipboardSequenceNumber = user32.func(
  'uint32 __stdcall GetClipboardSequenceNumber()',
);
const GetGUIThreadInfo = user32.func(
  'bool __stdcall GetGUIThreadInfo(uint32 idThread, uint8* pgui)',
);
const GetWindowRect = user32.func(
  'bool __stdcall GetWindowRect(void* hWnd, _Out_ int32* lpRect)',
);

const GetModuleHandleW = kernel32.func(
  'void* __stdcall GetModuleHandleW(void* lpModuleName)',
);
const OpenProcess = kernel32.func(
  'void* __stdcall OpenProcess(uint32 dwDesiredAccess, bool bInheritHandle, uint32 dwProcessId)',
);
const QueryFullProcessImageNameW = kernel32.func(
  'bool __stdcall QueryFullProcessImageNameW(void* hProcess, uint32 dwFlags, _Out_ uint16* lpExeName, _Inout_ uint32* lpdwSize)',
);
const CloseHandle = kernel32.func(
  'bool __stdcall CloseHandle(void* hObject)',
);

let hookId: unknown = null;
let paused = false;
let recording = false;
let cancellable = false;
let triggerVk = VK_RMENU;
let triggerDown = false;
let escapeSwallowed = false;

function emit(payload: Record<string, unknown>): void {
  process.stdout.write(`${JSON.stringify(payload)}\n`);
}

function utf16BufferToString(arr: Uint16Array, length?: number): string {
  let end = length ?? arr.length;
  for (let i = 0; i < end; i++) {
    if (arr[i] === 0) {
      end = i;
      break;
    }
  }
  return Buffer.from(arr.buffer, arr.byteOffset, end * 2).toString('utf16le');
}

interface Win32TargetInfo {
  pid: number;
  windowId: string;
  focusControlId?: string;
  appName: string;
  windowTitle: string;
  windowBounds?: {
    x: number;
    y: number;
    width: number;
    height: number;
    coordinateSpace: 'physical';
  };
}

function pointerToId(ptr: unknown): string {
  if (!ptr) return '';
  try {
    const addr = koffi.address(ptr);
    if (!addr || addr === 0n || addr === 0) return '';
    return `0x${BigInt(addr).toString(16)}`;
  } catch {
    return String(ptr);
  }
}

function getForegroundAppInfo(): Win32TargetInfo {
  let pid = 0;
  let windowId = '';
  let focusControlId: string | undefined;
  let appName = '';
  let windowTitle = '';
  let windowBounds: Win32TargetInfo['windowBounds'];

  try {
    const hwnd = GetForegroundWindow();
    if (!hwnd) return { pid, windowId, appName, windowTitle };
    windowId = pointerToId(hwnd);

    try {
      const rectOut = [0, 0, 0, 0];
      if (GetWindowRect(hwnd, rectOut)) {
        const w = rectOut[2] - rectOut[0];
        const h = rectOut[3] - rectOut[1];
        if (w > 0 && h > 0) {
          windowBounds = {
            x: rectOut[0],
            y: rectOut[1],
            width: w,
            height: h,
            coordinateSpace: 'physical',
          };
        }
      }
    } catch {
      // Best-effort bounds lookup
    }

    const titleBuf = new Uint16Array(256);
    const titleLen = GetWindowTextW(hwnd, titleBuf, titleBuf.length);
    if (titleLen > 0) {
      windowTitle = utf16BufferToString(titleBuf, titleLen);
    }

    const pidOut = [0];
    const threadId = GetWindowThreadProcessId(hwnd, pidOut);
    pid = pidOut[0] || 0;

    // Best-effort native focus control handle via GetGUIThreadInfo (x64 GUITHREADINFO size = 72 bytes)
    if (threadId > 0) {
      try {
        const guiBuf = Buffer.alloc(72);
        guiBuf.writeUInt32LE(72, 0); // cbSize
        if (GetGUIThreadInfo(threadId, guiBuf)) {
          // On x64: cbSize(0..4), flags(4..8), hwndActive(8..16), hwndFocus(16..24)
          const focusAddr = guiBuf.readBigUInt64LE(16);
          if (focusAddr !== 0n) {
            focusControlId = `0x${focusAddr.toString(16)}`;
          }
        }
      } catch {
        // Best-effort
      }
    }

    if (pid > 0) {
      const hProc = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid);
      if (hProc) {
        try {
          const pathBuf = new Uint16Array(512);
          const sizeInOut = [pathBuf.length];
          const ok = QueryFullProcessImageNameW(hProc, 0, pathBuf, sizeInOut);
          if (ok && sizeInOut[0] > 0) {
            const fullPath = utf16BufferToString(pathBuf, sizeInOut[0]);
            appName = path.basename(fullPath);
          }
        } finally {
          CloseHandle(hProc);
        }
      }
    }
  } catch {
    // Best-effort lookup
  }

  return { pid, windowId, focusControlId, appName, windowTitle, windowBounds };
}

function matchesExpectedTarget(
  expected: Record<string, unknown> | undefined,
  actual: Win32TargetInfo,
): boolean {
  if (!expected) return true;
  const expPid = Number(expected.pid ?? 0);
  const expWin = String(expected.windowId ?? '');
  if (!expPid || !expWin || !actual.pid || !actual.windowId) return false;
  if (expPid !== actual.pid || expWin !== actual.windowId) return false;
  const expFocus = typeof expected.focusControlId === 'string' ? expected.focusControlId : '';
  if (expFocus && actual.focusControlId && expFocus !== actual.focusControlId) {
    return false;
  }
  return true;
}

function writeKeyInput(buf: Buffer, index: number, vk: number, flags: number): void {
  const base = index * 40;
  buf.writeUInt32LE(INPUT_KEYBOARD, base + 0); // type
  buf.writeUInt16LE(vk, base + 8); // ki.wVk
  buf.writeUInt16LE(0, base + 10); // ki.wScan
  buf.writeUInt32LE(flags, base + 12); // ki.dwFlags
  buf.writeUInt32LE(0, base + 16); // ki.time
}

function sendCtrlV(): { sent: number; expected: number } {
  const events: Array<{ vk: number; flags: number }> = [];

  if ((GetAsyncKeyState(VK_RMENU) & 0x8000) !== 0) {
    events.push({ vk: VK_RMENU, flags: KEYEVENTF_KEYUP | KEYEVENTF_EXTENDEDKEY });
  }
  if ((GetAsyncKeyState(VK_LMENU) & 0x8000) !== 0) {
    events.push({ vk: VK_LMENU, flags: KEYEVENTF_KEYUP });
  }
  if ((GetAsyncKeyState(VK_MENU) & 0x8000) !== 0) {
    events.push({ vk: VK_MENU, flags: KEYEVENTF_KEYUP });
  }

  events.push({ vk: VK_CONTROL, flags: 0 });
  events.push({ vk: VK_V, flags: 0 });
  events.push({ vk: VK_V, flags: KEYEVENTF_KEYUP });
  events.push({ vk: VK_CONTROL, flags: KEYEVENTF_KEYUP });

  const buf = Buffer.alloc(events.length * 40);
  for (let i = 0; i < events.length; i++) {
    writeKeyInput(buf, i, events[i].vk, events[i].flags);
  }
  const sent = Number(SendInput(events.length, buf, 40));
  return { sent, expected: events.length };
}

function checkProcessRunning(name: string): void {
  const cleanName = name.replace(/\.exe$/i, '');
  const imageName = `${cleanName}.exe`;
  execFile(
    'tasklist',
    ['/FI', `IMAGENAME eq ${imageName}`, '/NH', '/FO', 'CSV'],
    { windowsHide: true },
    (err, stdout) => {
      if (err) {
        emit({ type: 'process_status', name: cleanName, running: false });
        return;
      }
      const running = stdout.toLowerCase().includes(`"${imageName.toLowerCase()}"`);
      emit({ type: 'process_status', name: cleanName, running });
    },
  );
}

const hookCallback = koffi.register(
  (nCode: number, wParam: number | bigint, lParam: unknown) => {
    try {
      if (nCode >= 0 && !paused) {
        const data = koffi.decode(lParam, KBDLLHOOKSTRUCT) as {
          vkCode: number;
          flags: number;
        };
        const isInjected = (data.flags & LLKHF_INJECTED) !== 0;

        if (!isInjected) {
          const msg = Number(wParam);
          const isDown = msg === WM_KEYDOWN || msg === WM_SYSKEYDOWN;
          const isUp = msg === WM_KEYUP || msg === WM_SYSKEYUP;
          const vk = data.vkCode;

          if (vk === triggerVk) {
            if (isDown) {
              if (!triggerDown) {
                triggerDown = true;
                const info = getForegroundAppInfo();
                emit({
                  type: 'key',
                  key: 'RightAlt',
                  state: 'down',
                  pid: info.pid,
                  windowId: info.windowId,
                  focusControlId: info.focusControlId,
                  appName: info.appName,
                  windowTitle: info.windowTitle,
                  windowBounds: info.windowBounds,
                });
              }
              return 1;
            }
            if (isUp) {
              if (triggerDown) {
                triggerDown = false;
                emit({ type: 'key', key: 'RightAlt', state: 'up' });
              }
              return 1;
            }
          } else if (vk === VK_ESCAPE) {
            if (isDown && (recording || cancellable)) {
              escapeSwallowed = true;
              emit({ type: 'key', key: 'Escape', state: 'down' });
              return 1;
            }
            if (isUp && escapeSwallowed) {
              escapeSwallowed = false;
              return 1;
            }
          }
        }
      }
    } catch (err) {
      emit({ type: 'error', message: `Hook callback error: ${err instanceof Error ? err.message : String(err)}` });
    }

    return CallNextHookEx(hookId, nCode, wParam, lParam);
  },
  koffi.pointer(LowLevelKeyboardProc),
);

function cleanupAndExit(code = 0): void {
  if (hookId) {
    try {
      UnhookWindowsHookEx(hookId);
    } catch {
      // ignore
    }
    hookId = null;
  }
  process.exit(code);
}

const hMod = GetModuleHandleW(null);
hookId = SetWindowsHookExW(WH_KEYBOARD_LL, hookCallback, hMod, 0);
if (!hookId) {
  emit({ type: 'error', message: 'SetWindowsHookExW failed' });
  process.exit(1);
}

emit({ type: 'ready', triggerVk });

// Pump Win32 message queue frequently so WH_KEYBOARD_LL never times out while keeping Node event loop alive
const msgBuf = Buffer.alloc(48);
setInterval(() => {
  while (PeekMessageW(msgBuf, null, 0, 0, PM_REMOVE)) {
    TranslateMessage(msgBuf);
    DispatchMessageW(msgBuf);
  }
}, 5);

const rl = readline.createInterface({ input: process.stdin });
rl.on('line', (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  try {
    const cmdObj = JSON.parse(trimmed) as Record<string, unknown>;
    const cmd = cmdObj.cmd;
    if (cmd === 'set_paused') {
      paused = Boolean(cmdObj.paused);
      if (paused) {
        triggerDown = false;
        escapeSwallowed = false;
      }
      emit({ type: 'ack', cmd: 'set_paused', paused });
    } else if (cmd === 'set_recording') {
      recording = Boolean(cmdObj.recording);
      if (!recording && !cancellable) {
        escapeSwallowed = false;
      }
    } else if (cmd === 'set_cancellable') {
      cancellable = Boolean(cmdObj.cancellable);
      if (!recording && !cancellable) {
        escapeSwallowed = false;
      }
    } else if (cmd === 'set_trigger_vk') {
      const vk = Number(cmdObj.vk);
      if (Number.isInteger(vk) && vk > 0 && vk <= 255) {
        triggerVk = vk;
        triggerDown = false;
      }
      emit({ type: 'ack', cmd: 'set_trigger_vk', vk: triggerVk });
    } else if (cmd === 'check_process') {
      checkProcessRunning(String(cmdObj.name ?? ''));
    } else if (cmd === 'get_foreground') {
      const requestId = String(cmdObj.requestId ?? '');
      const info = getForegroundAppInfo();
      emit({
        type: 'foreground',
        requestId,
        target: {
          pid: info.pid,
          windowId: info.windowId,
          focusControlId: info.focusControlId,
          processName: info.appName,
          windowTitle: info.windowTitle,
          windowBounds: info.windowBounds,
        },
      });
    } else if (cmd === 'get_clipboard_seq') {
      const requestId = String(cmdObj.requestId ?? '');
      const seq = Number(GetClipboardSequenceNumber());
      emit({ type: 'clipboard_seq', requestId, seq });
    } else if (cmd === 'paste') {
      const requestId = String(cmdObj.requestId ?? '');
      const expectedTarget =
        cmdObj.expectedTarget && typeof cmdObj.expectedTarget === 'object'
          ? (cmdObj.expectedTarget as Record<string, unknown>)
          : undefined;
      const expectedSeq =
        typeof cmdObj.expectedSeq === 'number' ? cmdObj.expectedSeq : null;

      if (expectedTarget) {
        const current = getForegroundAppInfo();
        if (!matchesExpectedTarget(expectedTarget, current)) {
          emit({
            type: 'ack',
            cmd: 'paste',
            requestId,
            status: 'not_sent',
            reason: 'target_changed',
          });
          return;
        }
      }

      if (expectedSeq !== null) {
        const currentSeq = Number(GetClipboardSequenceNumber());
        if (currentSeq !== expectedSeq) {
          emit({
            type: 'ack',
            cmd: 'paste',
            requestId,
            status: 'not_sent',
            reason: 'clipboard_changed',
          });
          return;
        }
      }

      const { sent, expected } = sendCtrlV();
      if (sent === expected) {
        emit({ type: 'ack', cmd: 'paste', requestId, status: 'sent' });
      } else if (sent === 0) {
        emit({
          type: 'ack',
          cmd: 'paste',
          requestId,
          status: 'not_sent',
          reason: 'send_input_zero',
        });
      } else {
        emit({
          type: 'ack',
          cmd: 'paste',
          requestId,
          status: 'uncertain',
          reason: `send_input_partial:${sent}/${expected}`,
        });
      }
    } else if (cmd === 'exit') {
      cleanupAndExit(0);
    }
  } catch {
    // Ignore malformed JSON
  }
});

rl.on('close', () => cleanupAndExit(0));
process.on('SIGINT', () => cleanupAndExit(0));
process.on('SIGTERM', () => cleanupAndExit(0));
