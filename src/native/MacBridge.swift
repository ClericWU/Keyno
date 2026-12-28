import Cocoa
import ApplicationServices
import Foundation

// Keyno macOS Native Bridge
// Communicates with Electron main process via newline-delimited JSON on stdin/stdout.

final class BridgeState {
    var paused: Bool = false
    var recording: Bool = false
    var cancellable: Bool = false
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

struct MacTargetInfo {
    let pid: Int32
    let windowId: String
    let focusControlId: String
    let processName: String
    let bundleId: String
    let windowTitle: String
    let windowBounds: [String: Any]?
}

func frontmostTargetInfo() -> MacTargetInfo {
    guard let app = NSWorkspace.shared.frontmostApplication else {
        return MacTargetInfo(pid: 0, windowId: "", focusControlId: "", processName: "", bundleId: "", windowTitle: "", windowBounds: nil)
    }
    let pid = app.processIdentifier
    let bundleId = app.bundleIdentifier ?? ""
    let name = app.localizedName ?? bundleId
    var windowId = "pid:\(pid)"
    var focusControlId = ""
    var windowTitle = ""
    var windowBounds: [String: Any]? = nil

    if AXIsProcessTrusted() {
        let appElement = AXUIElementCreateApplication(pid)
        var focusedWinRef: CFTypeRef?
        if AXUIElementCopyAttributeValue(appElement, kAXFocusedWindowAttribute as CFString, &focusedWinRef) == .success,
           let winRef = focusedWinRef {
            let axWin = winRef as! AXUIElement
            windowId = "axwin:\(CFHash(winRef))"
            var titleRef: CFTypeRef?
            if AXUIElementCopyAttributeValue(axWin, kAXTitleAttribute as CFString, &titleRef) == .success,
               let title = titleRef as? String {
                windowTitle = title
            }
            var posRef: CFTypeRef?
            var sizeRef: CFTypeRef?
            if AXUIElementCopyAttributeValue(axWin, kAXPositionAttribute as CFString, &posRef) == .success,
               AXUIElementCopyAttributeValue(axWin, kAXSizeAttribute as CFString, &sizeRef) == .success,
               let posVal = posRef,
               let sizeVal = sizeRef {
                var pt = CGPoint.zero
                var sz = CGSize.zero
                if AXValueGetValue(posVal as! AXValue, .cgPoint, &pt),
                   AXValueGetValue(sizeVal as! AXValue, .cgSize, &sz),
                   sz.width > 0, sz.height > 0 {
                    windowBounds = [
                        "x": Int(pt.x),
                        "y": Int(pt.y),
                        "width": Int(sz.width),
                        "height": Int(sz.height),
                        "coordinateSpace": "dip"
                    ]
                }
            }
        }
        var focusedElemRef: CFTypeRef?
        if AXUIElementCopyAttributeValue(appElement, kAXFocusedUIElementAttribute as CFString, &focusedElemRef) == .success,
           let elemRef = focusedElemRef {
            focusControlId = "axelem:\(CFHash(elemRef))"
        }
    }

    return MacTargetInfo(
        pid: pid,
        windowId: windowId,
        focusControlId: focusControlId,
        processName: name,
        bundleId: bundleId,
        windowTitle: windowTitle,
        windowBounds: windowBounds
    )
}

func matchesExpectedTarget(_ expected: [String: Any]?, actual: MacTargetInfo) -> Bool {
    guard let exp = expected else { return true }
    let expPid = (exp["pid"] as? NSNumber)?.int32Value ?? 0
    let expWin = (exp["windowId"] as? String) ?? ""
    if expPid == 0 || expWin.isEmpty || actual.pid == 0 || actual.windowId.isEmpty {
        return false
    }
    if expPid != actual.pid || expWin != actual.windowId {
        return false
    }
    if let expFocus = exp["focusControlId"] as? String, !expFocus.isEmpty, !actual.focusControlId.isEmpty {
        if expFocus != actual.focusControlId {
            return false
        }
    }
    return true
}

func performCommandV() -> (ok: Bool, reason: String?) {
    guard let src = CGEventSource(stateID: .hidSystemState) else {
        return (false, "cgevent_source_failed")
    }
    let vKeyCode: CGKeyCode = 9 // kVK_ANSI_V
    guard let down = CGEvent(keyboardEventSource: src, virtualKey: vKeyCode, keyDown: true),
          let up = CGEvent(keyboardEventSource: src, virtualKey: vKeyCode, keyDown: false) else {
        return (false, "cgevent_create_failed")
    }
    down.flags = .maskCommand
    up.flags = .maskCommand
    down.post(tap: .cghidEventTap)
    up.post(tap: .cghidEventTap)
    return (true, nil)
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
                let info = frontmostTargetInfo()
                var payload: [String: Any] = [
                    "type": "key",
                    "key": "Trigger",
                    "state": "down",
                    "pid": info.pid,
                    "windowId": info.windowId,
                    "focusControlId": info.focusControlId,
                    "bundleId": info.bundleId,
                    "appName": info.processName,
                    "windowTitle": info.windowTitle
                ]
                if let bounds = info.windowBounds {
                    payload["windowBounds"] = bounds
                }
                emit(payload)
            } else if !match.isDown && state.triggerDown {
                state.triggerDown = false
                let info = frontmostTargetInfo()
                emit([
                    "type": "key",
                    "key": "Trigger",
                    "state": "up",
                    "pid": info.pid,
                    "windowId": info.windowId,
                    "bundleId": info.bundleId,
                    "appName": info.processName,
                    "windowTitle": info.windowTitle
                ])
            }
        }
    } else if type == .keyDown {
        if keyCode == 53 && (state.recording || state.cancellable) { // kVK_Escape
            let info = frontmostTargetInfo()
            emit([
                "type": "key",
                "key": "Escape",
                "state": "down",
                "appName": info.processName,
                "windowTitle": info.windowTitle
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
            case "set_cancellable":
                state.cancellable = (obj["cancellable"] as? Bool) ?? false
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
            case "get_foreground":
                let requestId = (obj["requestId"] as? String) ?? ""
                let info = frontmostTargetInfo()
                var targetDict: [String: Any] = [
                    "pid": info.pid,
                    "windowId": info.windowId,
                    "focusControlId": info.focusControlId,
                    "processName": info.processName,
                    "bundleId": info.bundleId,
                    "windowTitle": info.windowTitle
                ]
                if let bounds = info.windowBounds {
                    targetDict["windowBounds"] = bounds
                }
                emit([
                    "type": "foreground",
                    "requestId": requestId,
                    "target": targetDict
                ])
            case "get_clipboard_seq":
                let requestId = (obj["requestId"] as? String) ?? ""
                emit([
                    "type": "clipboard_seq",
                    "requestId": requestId,
                    "seq": NSPasteboard.general.changeCount
                ])
            case "paste":
                let requestId = (obj["requestId"] as? String) ?? ""
                let expectedTarget = obj["expectedTarget"] as? [String: Any]
                if !matchesExpectedTarget(expectedTarget, actual: frontmostTargetInfo()) {
                    emit([
                        "type": "ack",
                        "cmd": "paste",
                        "requestId": requestId,
                        "status": "not_sent",
                        "reason": "target_changed"
                    ])
                    break
                }
                if let expectedSeq = (obj["expectedSeq"] as? NSNumber)?.intValue {
                    if NSPasteboard.general.changeCount != expectedSeq {
                        emit([
                            "type": "ack",
                            "cmd": "paste",
                            "requestId": requestId,
                            "status": "not_sent",
                            "reason": "clipboard_changed"
                        ])
                        break
                    }
                }
                let res = performCommandV()
                if res.ok {
                    emit(["type": "ack", "cmd": "paste", "requestId": requestId, "status": "sent"])
                } else {
                    emit([
                        "type": "ack",
                        "cmd": "paste",
                        "requestId": requestId,
                        "status": "not_sent",
                        "reason": res.reason ?? "paste_failed"
                    ])
                }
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
