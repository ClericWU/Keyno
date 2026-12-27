using System;
using System.Collections.Concurrent;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;

namespace KeynoNative
{
    internal static class Win32Bridge
    {
        private const int WH_KEYBOARD_LL = 13;
        private const int WM_KEYDOWN = 0x0100;
        private const int WM_KEYUP = 0x0101;
        private const int WM_SYSKEYDOWN = 0x0104;
        private const int WM_SYSKEYUP = 0x0105;
        private const int WM_QUIT = 0x0012;

        private const int VK_ESCAPE = 0x1B;
        private const int VK_CONTROL = 0x11;
        private const int VK_V = 0x56;
        private const int VK_MENU = 0x12;
        private const int VK_RMENU = 0xA5;
        private const int VK_LMENU = 0xA4;

        private const uint LLKHF_INJECTED = 0x10;

        private const uint INPUT_KEYBOARD = 1;
        private const uint KEYEVENTF_KEYUP = 0x0002;
        private const uint KEYEVENTF_EXTENDEDKEY = 0x0001;

        private static IntPtr _hookId = IntPtr.Zero;
        private static LowLevelKeyboardProc _proc = HookCallback;
        private static uint _mainThreadId = 0;

        private static volatile bool _paused = false;
        private static volatile bool _recording = false;
        private static volatile int _triggerVk = VK_RMENU;
        private static volatile bool _triggerDown = false;
        private static volatile bool _escapeSwallowed = false;

        private static readonly object _stdoutLock = new object();
        private static readonly BlockingCollection<Action> _eventQueue = new BlockingCollection<Action>();

        private delegate IntPtr LowLevelKeyboardProc(int nCode, IntPtr wParam, IntPtr lParam);

        [StructLayout(LayoutKind.Sequential)]
        private struct KBDLLHOOKSTRUCT
        {
            public uint vkCode;
            public uint scanCode;
            public uint flags;
            public uint time;
            public IntPtr dwExtraInfo;
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct MSG
        {
            public IntPtr hwnd;
            public uint message;
            public IntPtr wParam;
            public IntPtr lParam;
            public uint time;
            public int ptX;
            public int ptY;
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct INPUT
        {
            public uint type;
            public InputUnion u;
        }

        [StructLayout(LayoutKind.Explicit)]
        private struct InputUnion
        {
            [FieldOffset(0)] public MOUSEINPUT mi;
            [FieldOffset(0)] public KEYBDINPUT ki;
            [FieldOffset(0)] public HARDWAREINPUT hi;
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct MOUSEINPUT
        {
            public int dx;
            public int dy;
            public uint mouseData;
            public uint dwFlags;
            public uint time;
            public IntPtr dwExtraInfo;
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct KEYBDINPUT
        {
            public ushort wVk;
            public ushort wScan;
            public uint dwFlags;
            public uint time;
            public IntPtr dwExtraInfo;
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct HARDWAREINPUT
        {
            public uint uMsg;
            public ushort wParamL;
            public ushort wParamH;
        }

        [DllImport("user32.dll", CharSet = CharSet.Auto, SetLastError = true)]
        private static extern IntPtr SetWindowsHookEx(int idHook, LowLevelKeyboardProc lpfn, IntPtr hMod, uint dwThreadId);

        [DllImport("user32.dll", CharSet = CharSet.Auto, SetLastError = true)]
        [return: MarshalAs(UnmanagedType.Bool)]
        private static extern bool UnhookWindowsHookEx(IntPtr hhk);

        [DllImport("user32.dll", CharSet = CharSet.Auto, SetLastError = true)]
        private static extern IntPtr CallNextHookEx(IntPtr hhk, int nCode, IntPtr wParam, IntPtr lParam);

        [DllImport("kernel32.dll", CharSet = CharSet.Auto, SetLastError = true)]
        private static extern IntPtr GetModuleHandle(string lpModuleName);

        [DllImport("kernel32.dll")]
        private static extern uint GetCurrentThreadId();

        [DllImport("user32.dll")]
        private static extern int GetMessage(out MSG lpMsg, IntPtr hWnd, uint wMsgFilterMin, uint wMsgFilterMax);

        [DllImport("user32.dll")]
        private static extern bool TranslateMessage(ref MSG lpMsg);

        [DllImport("user32.dll")]
        private static extern IntPtr DispatchMessage(ref MSG lpMsg);

        [DllImport("user32.dll", SetLastError = true)]
        [return: MarshalAs(UnmanagedType.Bool)]
        private static extern bool PostThreadMessage(uint idThread, uint Msg, IntPtr wParam, IntPtr lParam);

        [DllImport("user32.dll")]
        private static extern IntPtr GetForegroundWindow();

        [DllImport("user32.dll", SetLastError = true)]
        private static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);

        [DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        private static extern int GetWindowText(IntPtr hWnd, StringBuilder lpString, int nMaxCount);

        [DllImport("user32.dll", SetLastError = true)]
        private static extern uint SendInput(uint nInputs, INPUT[] pInputs, int cbSize);

        [DllImport("user32.dll")]
        private static extern short GetAsyncKeyState(int vKey);

        public static void Main(string[] args)
        {
            Console.InputEncoding = new UTF8Encoding(false);
            Console.OutputEncoding = new UTF8Encoding(false);

            _mainThreadId = GetCurrentThreadId();

            Thread workerThread = new Thread(EventWorkerLoop);
            workerThread.IsBackground = true;
            workerThread.Start();

            Thread stdinThread = new Thread(StdinLoop);
            stdinThread.IsBackground = true;
            stdinThread.Start();

            using (Process curProcess = Process.GetCurrentProcess())
            using (ProcessModule curModule = curProcess.MainModule)
            {
                IntPtr hMod = GetModuleHandle(curModule != null ? curModule.ModuleName : null);
                _hookId = SetWindowsHookEx(WH_KEYBOARD_LL, _proc, hMod, 0);
            }

            if (_hookId == IntPtr.Zero)
            {
                int err = Marshal.GetLastWin32Error();
                EmitJson("{\"type\":\"error\",\"message\":\"SetWindowsHookEx failed with error " + err + "\"}");
                Environment.Exit(1);
                return;
            }

            EmitJson("{\"type\":\"ready\",\"triggerVk\":" + _triggerVk + "}");

            MSG msg;
            while (GetMessage(out msg, IntPtr.Zero, 0, 0) > 0)
            {
                TranslateMessage(ref msg);
                DispatchMessage(ref msg);
            }

            if (_hookId != IntPtr.Zero)
            {
                UnhookWindowsHookEx(_hookId);
                _hookId = IntPtr.Zero;
            }
        }

        private static IntPtr HookCallback(int nCode, IntPtr wParam, IntPtr lParam)
        {
            if (nCode >= 0 && !_paused)
            {
                KBDLLHOOKSTRUCT hookStruct = (KBDLLHOOKSTRUCT)Marshal.PtrToStructure(lParam, typeof(KBDLLHOOKSTRUCT));
                bool isInjected = (hookStruct.flags & LLKHF_INJECTED) != 0;

                if (!isInjected)
                {
                    int msg = wParam.ToInt32();
                    bool isDown = (msg == WM_KEYDOWN || msg == WM_SYSKEYDOWN);
                    bool isUp = (msg == WM_KEYUP || msg == WM_SYSKEYUP);
                    int vk = (int)hookStruct.vkCode;

                    if (vk == _triggerVk)
                    {
                        if (isDown)
                        {
                            if (!_triggerDown)
                            {
                                _triggerDown = true;
                                IntPtr hwnd = GetForegroundWindow();
                                EnqueueKeyEvent("RightAlt", "down", hwnd);
                            }
                            return (IntPtr)1;
                        }
                        else if (isUp)
                        {
                            if (_triggerDown)
                            {
                                _triggerDown = false;
                                EnqueueKeyEvent("RightAlt", "up", IntPtr.Zero);
                            }
                            return (IntPtr)1;
                        }
                    }
                    else if (vk == VK_ESCAPE)
                    {
                        if (isDown && _recording)
                        {
                            _escapeSwallowed = true;
                            EnqueueKeyEvent("Escape", "down", IntPtr.Zero);
                            return (IntPtr)1;
                        }
                        else if (isUp && _escapeSwallowed)
                        {
                            _escapeSwallowed = false;
                            return (IntPtr)1;
                        }
                    }
                }
            }

            return CallNextHookEx(_hookId, nCode, wParam, lParam);
        }

        private static void EnqueueKeyEvent(string keyName, string state, IntPtr hwnd)
        {
            _eventQueue.Add(delegate
            {
                if (hwnd != IntPtr.Zero)
                {
                    string procName = "";
                    string title = "";
                    GetWindowInfo(hwnd, out procName, out title);
                    EmitJson(
                        "{\"type\":\"key\",\"key\":\"" + EscapeJson(keyName) +
                        "\",\"state\":\"" + EscapeJson(state) +
                        "\",\"appName\":\"" + EscapeJson(procName) +
                        "\",\"windowTitle\":\"" + EscapeJson(title) + "\"}"
                    );
                }
                else
                {
                    EmitJson(
                        "{\"type\":\"key\",\"key\":\"" + EscapeJson(keyName) +
                        "\",\"state\":\"" + EscapeJson(state) + "\"}"
                    );
                }
            });
        }

        private static void EventWorkerLoop()
        {
            foreach (Action action in _eventQueue.GetConsumingEnumerable())
            {
                try
                {
                    action();
                }
                catch
                {
                    // Never crash worker loop on transient process lookup errors
                }
            }
        }

        private static void StdinLoop()
        {
            try
            {
                string line;
                while ((line = Console.In.ReadLine()) != null)
                {
                    line = line.Trim();
                    if (line.Length == 0) continue;
                    HandleCommand(line);
                }
            }
            catch
            {
                // Stdin closed
            }
            finally
            {
                PostThreadMessage(_mainThreadId, WM_QUIT, IntPtr.Zero, IntPtr.Zero);
            }
        }

        private static void HandleCommand(string json)
        {
            string cmd = ExtractString(json, "cmd");
            if (cmd == "set_paused")
            {
                _paused = ExtractBool(json, "paused", false);
                if (_paused)
                {
                    _triggerDown = false;
                    _escapeSwallowed = false;
                }
                EmitJson("{\"type\":\"ack\",\"cmd\":\"set_paused\",\"paused\":" + (_paused ? "true" : "false") + "}");
            }
            else if (cmd == "set_recording")
            {
                _recording = ExtractBool(json, "recording", false);
                if (!_recording)
                {
                    _escapeSwallowed = false;
                }
            }
            else if (cmd == "set_trigger_vk")
            {
                int vk = ExtractInt(json, "vk", VK_RMENU);
                if (vk > 0 && vk <= 255)
                {
                    _triggerVk = vk;
                    _triggerDown = false;
                }
                EmitJson("{\"type\":\"ack\",\"cmd\":\"set_trigger_vk\",\"vk\":" + _triggerVk + "}");
            }
            else if (cmd == "check_process")
            {
                string name = ExtractString(json, "name");
                if (name.EndsWith(".exe", StringComparison.OrdinalIgnoreCase))
                {
                    name = name.Substring(0, name.Length - 4);
                }
                bool running = false;
                try
                {
                    Process[] procs = Process.GetProcessesByName(name);
                    running = procs != null && procs.Length > 0;
                    if (procs != null)
                    {
                        for (int i = 0; i < procs.Length; i++) procs[i].Dispose();
                    }
                }
                catch
                {
                    running = false;
                }
                EmitJson(
                    "{\"type\":\"process_status\",\"name\":\"" + EscapeJson(name) +
                    "\",\"running\":" + (running ? "true" : "false") + "}"
                );
            }
            else if (cmd == "paste")
            {
                SendCtrlV();
                EmitJson("{\"type\":\"ack\",\"cmd\":\"paste\"}");
            }
            else if (cmd == "exit")
            {
                PostThreadMessage(_mainThreadId, WM_QUIT, IntPtr.Zero, IntPtr.Zero);
            }
        }

        private static void SendCtrlV()
        {
            // Ensure Alt modifiers are released before sending Ctrl+V
            var inputs = new System.Collections.Generic.List<INPUT>();

            if ((GetAsyncKeyState(VK_RMENU) & 0x8000) != 0)
            {
                inputs.Add(MakeKeyInput(VK_RMENU, KEYEVENTF_KEYUP | KEYEVENTF_EXTENDEDKEY));
            }
            if ((GetAsyncKeyState(VK_LMENU) & 0x8000) != 0)
            {
                inputs.Add(MakeKeyInput(VK_LMENU, KEYEVENTF_KEYUP));
            }
            if ((GetAsyncKeyState(VK_MENU) & 0x8000) != 0)
            {
                inputs.Add(MakeKeyInput(VK_MENU, KEYEVENTF_KEYUP));
            }

            inputs.Add(MakeKeyInput(VK_CONTROL, 0));
            inputs.Add(MakeKeyInput(VK_V, 0));
            inputs.Add(MakeKeyInput(VK_V, KEYEVENTF_KEYUP));
            inputs.Add(MakeKeyInput(VK_CONTROL, KEYEVENTF_KEYUP));

            INPUT[] arr = inputs.ToArray();
            SendInput((uint)arr.Length, arr, Marshal.SizeOf(typeof(INPUT)));
        }

        private static INPUT MakeKeyInput(ushort vk, uint flags)
        {
            INPUT input = new INPUT();
            input.type = INPUT_KEYBOARD;
            input.u.ki.wVk = vk;
            input.u.ki.wScan = 0;
            input.u.ki.dwFlags = flags;
            input.u.ki.time = 0;
            input.u.ki.dwExtraInfo = IntPtr.Zero;
            return input;
        }

        private static void GetWindowInfo(IntPtr hwnd, out string processName, out string windowTitle)
        {
            processName = "";
            windowTitle = "";
            try
            {
                uint pid;
                GetWindowThreadProcessId(hwnd, out pid);
                if (pid != 0)
                {
                    using (Process p = Process.GetProcessById((int)pid))
                    {
                        processName = p.ProcessName + ".exe";
                    }
                }
            }
            catch
            {
                processName = "";
            }

            try
            {
                StringBuilder sb = new StringBuilder(256);
                int len = GetWindowText(hwnd, sb, sb.Capacity);
                if (len > 0)
                {
                    windowTitle = sb.ToString();
                }
            }
            catch
            {
                windowTitle = "";
            }
        }

        private static void EmitJson(string json)
        {
            lock (_stdoutLock)
            {
                Console.Out.WriteLine(json);
                Console.Out.Flush();
            }
        }

        private static string EscapeJson(string s)
        {
            if (string.IsNullOrEmpty(s)) return "";
            StringBuilder sb = new StringBuilder(s.Length + 8);
            for (int i = 0; i < s.Length; i++)
            {
                char c = s[i];
                switch (c)
                {
                    case '\\': sb.Append("\\\\"); break;
                    case '"': sb.Append("\\\""); break;
                    case '\n': sb.Append("\\n"); break;
                    case '\r': sb.Append("\\r"); break;
                    case '\t': sb.Append("\\t"); break;
                    default:
                        if (c < 0x20)
                        {
                            sb.Append("\\u");
                            sb.Append(((int)c).ToString("x4"));
                        }
                        else
                        {
                            sb.Append(c);
                        }
                        break;
                }
            }
            return sb.ToString();
        }

        private static string ExtractString(string json, string key)
        {
            Match m = Regex.Match(json, "\"" + Regex.Escape(key) + "\"\\s*:\\s*\"([^\"]*)\"");
            return m.Success ? m.Groups[1].Value : "";
        }

        private static bool ExtractBool(string json, string key, bool defaultVal)
        {
            Match m = Regex.Match(json, "\"" + Regex.Escape(key) + "\"\\s*:\\s*(true|false)");
            if (!m.Success) return defaultVal;
            return m.Groups[1].Value == "true";
        }

        private static int ExtractInt(string json, string key, int defaultVal)
        {
            Match m = Regex.Match(json, "\"" + Regex.Escape(key) + "\"\\s*:\\s*(-?\\d+)");
            if (!m.Success) return defaultVal;
            int val;
            return int.TryParse(m.Groups[1].Value, out val) ? val : defaultVal;
        }
    }
}
