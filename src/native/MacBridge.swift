import Cocoa
import ApplicationServices
import Foundation

// Keyno macOS Native Bridge
// Communicates with Electron main process via newline-delimited JSON on stdin/stdout.

final class BridgeState {
    var paused: Bool = false
    var recording: Bool = false
    var triggerKey: String = "fn" // "fn" | "rightOption" | "rightCommand"
    var triggerDown: Bool = false
    var eventTap: CFMachPort?
}

let state = BridgeState()
let outputQueue = DispatchQueue(label: "com.keyno.macbridge.output")

func emit(_ dict: [String: Any]) {
    outputQueue.async {
        guard let data = try? JSONSerialization.data(withJSONObject: dict, options: []),
              let str = String(data: data, encoding: .utf8) else { return }
        print(str)
        fflush(stdout)
    }
}

func frontmostAppInfo() -> (String, String) {
    guard let app = NSWorkspace.shared.frontmostApplication else {
        return ("", "")
    }
    let name = app.localizedName ?? app.bundleIdentifier ?? ""
    return (name, name)
}

func isProcessRunning(name: String) -> Bool {
    let target = name.lowercased()
    for app in NSWorkspace.shared.runningApplications {
        if let localized = app.localizedName?.lowercased(), localized == target {
            return true
        }
        if let bundle = app.bundleIdentifier?.lowercased(), bundle.contains(target) {
            return true
        }
    }
    return false
}

func performCommandV() {
    guard let src = CGEventSource(stateID: .hidSystemState) else { return }
    let vKeyCode: CGKeyCode = 9 // kVK_ANSI_V
    if let down = CGEvent(keyboardEventSource: src, virtualKey: vKeyCode, keyDown: true),
       let up = CGEvent(keyboardEventSource: src, virtualKey: vKeyCode, keyDown: false) {
        down.flags = .maskCommand
        up.flags = .maskCommand
        down.post(tap: .cghidEventTap)
        up.post(tap: .cghidEventTap)
    }
}

func matchesTriggerKey(keyCode: Int64, flags: CGEventFlags) -> (matched: Bool, isDown: Bool) {
    switch state.triggerKey {
    case "rightOption":
        if keyCode == 61 { // kVK_RightOption
            return (true, flags.contains(.maskAlternate))
        }
    case "rightCommand":
        if keyCode == 54 { // kVK_RightCommand
            return (true, flags.contains(.maskCommand))
        }
    default: // "fn"
        if keyCode == 63 { // kVK_Function / Globe
            return (true, flags.contains(.maskSecondaryFn))
        }
    }
    return (false, false)
}

func eventTapCallback(
    proxy: CGEventTapProxy,
    type: CGEventType,
    event: CGEvent,
    refcon: UnsafeMutableRawPointer?
) -> Unmanaged<CGEvent>? {
    if type == .tapDisabledByTimeout || type == .tapDisabledByUserInput {
        if let tap = state.eventTap {
            CGEvent.tapEnable(tap: tap, enable: true)
        }
        return Unmanaged.passUnretained(event)
    }

    if state.paused {
        return Unmanaged.passUnretained(event)
    }

    let keyCode = event.getIntegerValueField(.keyboardEventKeycode)

    if type == .flagsChanged {
        let flags = event.flags
        let match = matchesTriggerKey(keyCode: keyCode, flags: flags)
        if match.matched {
            if match.isDown && !state.triggerDown {
                state.triggerDown = true
                let (appName, windowTitle) = frontmostAppInfo()
                emit([
                    "type": "key",
                    "key": "Trigger",
                    "state": "down",
                    "appName": appName,
                    "windowTitle": windowTitle
                ])
            } else if !match.isDown && state.triggerDown {
                state.triggerDown = false
                let (appName, windowTitle) = frontmostAppInfo()
                emit([
                    "type": "key",
                    "key": "Trigger",
                    "state": "up",
                    "appName": appName,
                    "windowTitle": windowTitle
                ])
            }
        }
    } else if type == .keyDown {
        if keyCode == 53 && state.recording { // kVK_Escape
            let (appName, windowTitle) = frontmostAppInfo()
            emit([
                "type": "key",
                "key": "Escape",
                "state": "down",
                "appName": appName,
                "windowTitle": windowTitle
            ])
            return nil
        }
    }

    return Unmanaged.passUnretained(event)
}

func startEventTap() -> Bool {
    guard AXIsProcessTrusted() else {
        return false
    }
    let mask = (1 << CGEventType.flagsChanged.rawValue) | (1 << CGEventType.keyDown.rawValue)
    guard let tap = CGEvent.tapCreate(
        tap: .cgSessionEventTap,
        place: .headInsertEventTap,
        options: .defaultTap,
        eventsOfInterest: CGEventMask(mask),
        callback: eventTapCallback,
        userInfo: nil
    ) else {
        return false
    }

    state.eventTap = tap
    let source = CFMachPortCreateRunLoopSource(kCFAllocatorDefault, tap, 0)
    CFRunLoopAddSource(CFRunLoopGetMain(), source, .commonModes)
    CGEvent.tapEnable(tap: tap, enable: true)
    return true
}

func startStdinReader() {
    DispatchQueue.global(qos: .userInitiated).async {
        while let line = readLine() {
            guard let data = line.data(using: .utf8),
                  let obj = try? JSONSerialization.jsonObject(with: data, options: []) as? [String: Any],
                  let cmd = obj["cmd"] as? String else {
                continue
            }

            switch cmd {
            case "set_paused":
                state.paused = (obj["paused"] as? Bool) ?? false
            case "set_recording":
                state.recording = (obj["recording"] as? Bool) ?? false
            case "set_trigger_key":
                if let key = obj["key"] as? String {
                    state.triggerKey = key
                    state.triggerDown = false
                }
            case "check_process":
                let name = (obj["name"] as? String) ?? ""
                emit([
                    "type": "process_status",
                    "name": name,
                    "running": isProcessRunning(name: name)
                ])
            case "check_permissions":
                let granted = AXIsProcessTrusted()
                emit([
                    "type": "permission_status",
                    "accessibilityGranted": granted
                ])
                if granted && state.eventTap == nil {
                    DispatchQueue.main.async {
                        if startEventTap() {
                            emit(["type": "ready"])
                        }
                    }
                }
            case "paste":
                performCommandV()
                emit(["type": "ack", "cmd": "paste"])
            case "exit":
                exit(0)
            default:
                break
            }
        }
        exit(0)
    }
}

startStdinReader()

if startEventTap() {
    emit(["type": "permission_status", "accessibilityGranted": true])
    emit(["type": "ready"])
} else {
    emit(["type": "permission_status", "accessibilityGranted": false])
}

CFRunLoopRun()
