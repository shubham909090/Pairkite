import Cocoa
import ApplicationServices

// Quit is an application request, never a process signal. Bind the displayed
// name and window owner again immediately before asking the app to quit.
if CommandLine.arguments.dropFirst().first == "--quit" {
    let args = CommandLine.arguments
    guard args.count == 5, let id = UInt32(args[2]), id > 0,
          let pid = Int32(args[3]), pid > 1, pid != getppid(),
          AXIsProcessTrusted(), let app = NSRunningApplication(processIdentifier: pid),
          app.activationPolicy == .regular, !app.isTerminated,
          let name = app.localizedName, name == args[4],
          let bundle = app.bundleIdentifier?.lowercased(),
          !["com.apple.finder","com.apple.systempreferences","com.apple.systemevents",
            "com.apple.securityagent","com.apple.loginwindow","com.apple.keychainaccess"].contains(bundle),
          !["zoop","pairkite","windowharbor"].contains(name.lowercased()),
          let rows = CGWindowListCopyWindowInfo(.optionIncludingWindow,id) as? [[String:Any]],
          rows.contains(where:{ ($0[kCGWindowNumber as String] as? UInt32)==id &&
              ($0[kCGWindowOwnerPID as String] as? Int32)==pid &&
              ($0[kCGWindowLayer as String] as? Int)==0 }),
          !app.isTerminated else { exit(2) }
    guard app.terminate() else { exit(3) }
    let deadline = Date().addingTimeInterval(2)
    while !app.isTerminated && Date() < deadline {
        RunLoop.current.run(until: Date().addingTimeInterval(0.05))
    }
    print(app.isTerminated ? "confirmed" : "pending")
    exit(0)
}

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

// Never fetch the field value. If the target cannot be checked after
// activation, do not type into an unknown (possibly secure) field.
func safeField(_ owner: pid_t) -> Bool {
    var item:CFTypeRef?
    let system=AXUIElementCreateSystemWide()
    AXUIElementSetMessagingTimeout(system,0.4)
    guard AXUIElementCopyAttributeValue(system,kAXFocusedUIElementAttribute as CFString,&item) == .success,
          let item, CFGetTypeID(item)==AXUIElementGetTypeID() else {return false}
    let field=item as! AXUIElement
    var pid:pid_t=0
    guard AXUIElementGetPid(field,&pid) == .success && pid==owner else {return false}
    func attr(_ name:String)->String? {
        var v:CFTypeRef?
        guard AXUIElementCopyAttributeValue(field,name as CFString,&v) == .success else {return nil}
        return v as? String
    }
    guard let role=attr(kAXRoleAttribute),role != "AXSecureTextField",
          attr(kAXSubroleAttribute) != "AXSecureTextField" else {return false}
    return true
}

// Read only public window metadata. The requested point must belong to the
// foremost, originally selected application, including when screens overlap.
func click() -> Bool {
    let raw = Array(CommandLine.arguments.dropFirst())
    let mode = raw.count > 4 ? raw[4] : "click"
    let expected = mode == "drop" ? 9 : mode == "drag" ? 7 : mode == "click" ? 4 : 5
    guard raw.count == expected, ["1","click","hover","double","right","drag","drop"].contains(mode) else { return false }
    let args = raw.prefix(mode == "1" ? 5 : 4).compactMap { Int($0) }
    guard args.count == (mode == "1" ? 5 : 4) else { return false }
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
    func owns(_ p: CGPoint) -> Bool {
        var item: AXUIElement?
        var pid: pid_t = 0
        return windows.first(where: { ($0.3 == 0 || $0.2 == args[1]) && $0.1.contains(p) })?.0 == args[0]
            && AXUIElementCopyElementAtPosition(AXUIElementCreateSystemWide(),Float(p.x),Float(p.y),&item) == .success
            && item != nil && AXUIElementGetPid(item!,&pid) == .success && pid == app.processIdentifier
            && NSWorkspace.shared.frontmostApplication?.processIdentifier == pid
    }
    if mode == "hover" {
        guard let move = CGEvent(mouseEventSource:nil,mouseType:.mouseMoved,mouseCursorPosition:point,mouseButton:.left) else {return false}
        move.post(tap:.cghidEventTap)
        return true
    }
    if mode == "right" {
        guard let press = CGEvent(mouseEventSource:nil,mouseType:.rightMouseDown,mouseCursorPosition:point,mouseButton:.right),
              let release = CGEvent(mouseEventSource:nil,mouseType:.rightMouseUp,mouseCursorPosition:point,mouseButton:.right) else {return false}
        press.post(tap:.cghidEventTap)
        release.post(tap:.cghidEventTap)
        return true
    }
    if mode == "drag" || mode == "drop" {
        guard let x=Int32(raw[5]), let y=Int32(raw[6]) else { return false }
        let end=CGPoint(x:Int(x),y:Int(y))
        guard end != point else { return false }
        func validDestination()->Bool{
            if mode != "drop" { return owns(end) }
            var dest: AXUIElement?
            var pid: pid_t=0
            guard let id=Int(raw[7]),let target=Int32(raw[8]),id != args[0],target>0,
                  let window=windows.first(where: { ($0.3 == 0 || $0.2 == Int(target)) && $0.1.contains(end) }),
                  window.0==id,window.2==Int(target),window.3==0,
                  AXUIElementCopyElementAtPosition(AXUIElementCreateSystemWide(),Float(x),Float(y),&dest) == .success,
                  let dest,AXUIElementGetPid(dest,&pid) == .success,pid==target,
                  NSRunningApplication(processIdentifier:pid)?.activationPolicy == .regular else { return false }
            var role:CFTypeRef?
            if AXUIElementCopyAttributeValue(dest,kAXSubroleAttribute as CFString,&role) == .success,
               (role as? String) == "AXSecureTextField" {return false}
            return true
        }
        guard validDestination() else {return false}
        // Preflight the path and allocate every event before pressing the button.
        var events=[down]
        for i in 1...16 {
            let t=CGFloat(i)/16
            let p=CGPoint(x:point.x+(end.x-point.x)*t,y:point.y+(end.y-point.y)*t)
            guard mode == "drop" || owns(p), let move=CGEvent(mouseEventSource:nil,mouseType:.leftMouseDragged,mouseCursorPosition:p,mouseButton:.left) else {return false}
            events.append(move)
        }
        // Give hover-triggered controls a chance to settle, then recheck
        // both endpoints before submitting the down/drag/up transaction.
        guard let hover=CGEvent(mouseEventSource:nil,mouseType:.mouseMoved,mouseCursorPosition:point,mouseButton:.left) else {return false}
        hover.post(tap:.cghidEventTap)
        usleep(65000)
        guard validDestination(),owns(point),let release=CGEvent(mouseEventSource:nil,mouseType:.leftMouseUp,mouseCursorPosition:end,mouseButton:.left) else {return false}
        events.append(release)
        for event in events {
            event.flags=[]
            event.post(tap:.cghidEventTap)
        }
        return true
    }
    if mode == "double" {
        for count in 1...2 {
            for event in [down,up] {
                event.setIntegerValueField(.mouseEventClickState,value:Int64(count))
                event.post(tap:.cghidEventTap)
            }
        }
        return true
    }
    down.post(tap:.cghidEventTap)
    up.post(tap:.cghidEventTap)
    if !units.isEmpty {
        Thread.sleep(forTimeInterval:0.10)
        var offset = 0
        while offset < units.count {
            var end = min(offset + 16, units.count)
            if end < units.count && (0xD800...0xDBFF).contains(units[end-1]) { end -= 1 }
            let chunk = Array(units[offset..<end])
            guard safeField(app.processIdentifier), NSWorkspace.shared.frontmostApplication?.processIdentifier == app.processIdentifier,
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
