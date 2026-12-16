import Cocoa
import ApplicationServices

// Observe hardware intent only. No characters, key codes or positions leave this process.
if CommandLine.arguments.dropFirst().first == "--presence" {
    guard AXIsProcessTrusted() else { exit(1) }
    _ = NSApplication.shared
    let output = FileHandle.standardOutput
    FileHandle.standardInput.readabilityHandler = { _ in exit(0) }
    guard let observer = NSEvent.addGlobalMonitorForEvents(matching:
            [.leftMouseDown, .rightMouseDown, .otherMouseDown, .scrollWheel, .keyDown], handler: { event in
        guard event.cgEvent?.getIntegerValueField(.eventSourceUnixProcessID) == 0 else { return }
        output.write(Data((event.type == .keyDown ? "key\n" : "pointer\n").utf8))
    }) else { exit(1) }
    output.write(Data("ready\n".utf8))
    withExtendedLifetime(observer) { NSApplication.shared.run() }
    exit(0)
}

// Read only public window metadata. The requested point must belong to the
// foremost, originally selected application, including when screens overlap.
func click() -> Bool {
    let args = CommandLine.arguments.dropFirst().compactMap { Int($0) }
    guard (args.count == 4 || args.count == 5), args[0] > 0, args[1] > 0,
          AXIsProcessTrusted(), let app = NSWorkspace.shared.frontmostApplication,
          Int(app.processIdentifier) == args[1],
          let entries = CGWindowListCopyWindowInfo([.optionOnScreenOnly,.excludeDesktopElements],kCGNullWindowID) as? [[String:Any]] else {return false}
    var windows: [(Int,CGRect,Int,Int)] = []
    for entry in entries {
        guard let bounds = entry[kCGWindowBounds as String] as? NSDictionary,
              let rect = CGRect(dictionaryRepresentation: bounds),
              let id = entry[kCGWindowNumber as String] as? Int,
              let pid = entry[kCGWindowOwnerPID as String] as? Int else {continue}
        windows.append((id,rect,pid,entry[kCGWindowLayer as String] as? Int ?? -1))
    }
    let point = CGPoint(x: args[2],y: args[3])
    // The Dock owns a screen-sized, click-through tracking window. Bounds
    // alone cannot tell what receives input. Verify the actual AX hit PID
    // and require the frontmost matching app window to be the shared one.
    var hit: AXUIElement?
    var hitPID: pid_t = 0
    guard AXUIElementCopyElementAtPosition(AXUIElementCreateSystemWide(),Float(point.x),Float(point.y),&hit) == .success,
          let hit, AXUIElementGetPid(hit,&hitPID) == .success, hitPID == app.processIdentifier,
          windows.first(where: { ($0.3 == 0 || $0.2 == args[1]) && $0.1.contains(point) })?.0 == args[0],
          NSWorkspace.shared.frontmostApplication?.processIdentifier == app.processIdentifier,
          let down = CGEvent(mouseEventSource:nil, mouseType:.leftMouseDown,mouseCursorPosition:point,mouseButton:.left),
          let up = CGEvent(mouseEventSource:nil, mouseType:.leftMouseUp,mouseCursorPosition:point,mouseButton:.left) else {return false}
    let units = args.count == 5 ? Array((String(data:FileHandle.standardInput.readDataToEndOfFile(),encoding:.utf8) ?? "").utf16) : []
    guard units.count <= 256, args.count == 4 || !units.isEmpty else { return false }
    down.post(tap:.cghidEventTap)
    up.post(tap:.cghidEventTap)
    if !units.isEmpty {
        Thread.sleep(forTimeInterval:0.10)
        var offset = 0
        while offset < units.count {
            var end = min(offset + 16, units.count)
            if end < units.count && (0xD800...0xDBFF).contains(units[end-1]) { end -= 1 }
            let chunk = Array(units[offset..<end])
            guard NSWorkspace.shared.frontmostApplication?.processIdentifier == app.processIdentifier,
                  let now = CGWindowListCopyWindowInfo([.optionOnScreenOnly,.excludeDesktopElements],kCGNullWindowID) as? [[String:Any]],
                  let front = now.first(where:{ ($0[kCGWindowOwnerPID as String] as? Int)==args[1] && ($0[kCGWindowLayer as String] as? Int)==0 }),
                  (front[kCGWindowNumber as String] as? Int)==args[0],
                  let event = CGEvent(keyboardEventSource:nil,virtualKey:0,keyDown:true),
                  let release = CGEvent(keyboardEventSource:nil,virtualKey:0,keyDown:false) else {return false}
            event.flags = []
            event.keyboardSetUnicodeString(stringLength:chunk.count,unicodeString:chunk)
            event.postToPid(app.processIdentifier)
            release.postToPid(app.processIdentifier)
            offset = end
        }
    }
    return true
}
exit(click() ? 0 : 1)
