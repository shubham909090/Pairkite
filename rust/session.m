#import <Cocoa/Cocoa.h>
#import <ApplicationServices/ApplicationServices.h>

// Notify Rust synchronously on lock, fast user switch, sleep or display changes.
// Only report the kind of physical event. Never collect keystrokes.
void zoop_observe(void (*event)(int)) {
    void (^stop)(NSNotification *) = ^(NSNotification *note) { (void)note; event(0); };
    [NSDistributedNotificationCenter.defaultCenter addObserverForName:@"com.apple.screenIsLocked" object:nil queue:nil usingBlock:stop];
    for (NSString *name in @[NSWorkspaceWillSleepNotification,NSWorkspaceSessionDidResignActiveNotification,NSWorkspaceScreensDidSleepNotification]) {
        [NSWorkspace.sharedWorkspace.notificationCenter addObserverForName:name object:nil queue:nil usingBlock:stop];
    }
    [NSNotificationCenter.defaultCenter addObserverForName:NSApplicationDidChangeScreenParametersNotification object:nil queue:nil usingBlock:^(NSNotification *n) {(void)n;event(2);}];
}
void *zoop_presence(void (*event)(int)) {
    if (!AXIsProcessTrusted()) return NULL;
    id monitor = [NSEvent addGlobalMonitorForEventsMatchingMask:
        NSEventMaskLeftMouseDown|NSEventMaskRightMouseDown|NSEventMaskOtherMouseDown|NSEventMaskScrollWheel|NSEventMaskKeyDown
        handler:^(NSEvent *e) {
        if(e.CGEvent && CGEventGetIntegerValueField(e.CGEvent,kCGEventSourceUnixProcessID)==0) event(1);
    }];
    return (__bridge_retained void *)monitor;
}
void zoop_remove(void *ptr) {
    [NSEvent removeMonitor:(__bridge_transfer id)ptr];
}

int zoop_confirm(const char *text) {
    if (![NSThread isMainThread]) return 0;
    NSAlert *alert = [[NSAlert alloc] init];
    alert.messageText = @"Add Zoop to your agent?";
    alert.informativeText = [NSString stringWithUTF8String:text];
    [alert addButtonWithTitle:@"Cancel"];
    [alert addButtonWithTitle:@"Add Zoop"];
    return alert.runModal == NSAlertSecondButtonReturn;
}

// Refuse ambiguous, protected and modal targets. Never read the focused value.
static id zoop_attr(AXUIElementRef element, CFStringRef name) {
    CFTypeRef result = NULL;
    if (AXUIElementCopyAttributeValue(element, name, &result) != kAXErrorSuccess) return nil;
    return CFBridgingRelease(result);
}
int zoop_can_type(unsigned int pid, unsigned int wid) {
    @autoreleasepool {
        if (!AXIsProcessTrusted() || !pid || !wid) return 0;
        AXUIElementRef sys = AXUIElementCreateSystemWide();
        AXUIElementSetMessagingTimeout(sys, 0.4);
        id focused = zoop_attr(sys,kAXFocusedUIElementAttribute);
        CFRelease(sys);
        if (!focused || CFGetTypeID((__bridge CFTypeRef)focused)!=AXUIElementGetTypeID()) return 0;
        AXUIElementRef elem = (__bridge AXUIElementRef)focused;
        pid_t actual = 0;
        if (AXUIElementGetPid(elem,&actual)!=kAXErrorSuccess || actual!=(pid_t)pid) return 0;
        NSString *role = zoop_attr(elem,kAXRoleAttribute);
        NSString *sub = zoop_attr(elem,kAXSubroleAttribute);
        if (!role || [sub isEqual:@"AXSecureTextField"] || [role isEqual:@"AXSecureTextField"]) return 0;
        id win = zoop_attr(elem,kAXWindowAttribute);
        if (!win || CFGetTypeID((__bridge CFTypeRef)win)!=AXUIElementGetTypeID()) return 0;
        AXUIElementRef window = (__bridge AXUIElementRef)win;
        if ([zoop_attr(window,kAXModalAttribute) boolValue] ||
            ![zoop_attr(window,kAXSubroleAttribute) isEqual:@"AXStandardWindow"]) return 0;
        NSArray *rows = CFBridgingRelease(CGWindowListCopyWindowInfo(kCGWindowListOptionOnScreenOnly|kCGWindowListExcludeDesktopElements,kCGNullWindowID));
        for (NSDictionary *item in rows) {
            if ([item[(id)kCGWindowLayer] intValue]!=0) continue;
            return [item[(id)kCGWindowNumber] unsignedIntValue]==wid &&
                   [item[(id)kCGWindowOwnerPID] unsignedIntValue]==pid &&
                   NSWorkspace.sharedWorkspace.frontmostApplication.processIdentifier==(pid_t)pid;
        }
        return 0;
    }
}
