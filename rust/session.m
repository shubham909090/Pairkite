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
