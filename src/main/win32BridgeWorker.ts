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

function getForegroundAppInfo(): { appName: string; windowTitle: string } {
  let appName = '';
  let windowTitle = '';

  try {
    const hwnd = GetForegroundWindow();
    if (!hwnd) return { appName, windowTitle };

    const titleBuf = new Uint16Array(256);
    const titleLen = GetWindowTextW(hwnd, titleBuf, titleBuf.length);
    if (titleLen > 0) {
      windowTitle = utf16BufferToString(titleBuf, titleLen);
    }

    const pidOut = [0];
    GetWindowThreadProcessId(hwnd, pidOut);
    const pid = pidOut[0];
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

  return { appName, windowTitle };
}

function writeKeyInput(buf: Buffer, index: number, vk: number, flags: number): void {
  const base = index * 40;
  buf.writeUInt32LE(INPUT_KEYBOARD, base + 0); // type
  buf.writeUInt16LE(vk, base + 8); // ki.wVk
  buf.writeUInt16LE(0, base + 10); // ki.wScan
  buf.writeUInt32LE(flags, base + 12); // ki.dwFlags
  buf.writeUInt32LE(0, base + 16); // ki.time
}

function sendCtrlV(): void {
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
  SendInput(events.length, buf, 40);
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
                  appName: info.appName,
                  windowTitle: info.windowTitle,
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
            if (isDown && recording) {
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
      if (!recording) {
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
    } else if (cmd === 'paste') {
      sendCtrlV();
      emit({ type: 'ack', cmd: 'paste' });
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
