#import <AppKit/AppKit.h>
#import <ApplicationServices/ApplicationServices.h>
#import <QuartzCore/QuartzCore.h>
#import <UserNotifications/UserNotifications.h>
#include <stdatomic.h>

// Status values shared with permissions.rs. Never trigger a prompt during a check.
static atomic_int notifications = -1;
static NSURL *appURL(void) {
    NSURL *url = NSBundle.mainBundle.bundleURL;
    return [url.pathExtension.lowercaseString isEqual:@"app"] ? url : nil;
}

bool roc_screen_allowed(void) {
    if (@available(macOS 10.15, *)) return CGPreflightScreenCaptureAccess();
    return true; // Older macOS releases have no Screen Recording consent pane.
}

int roc_automation(void) {
    if (@available(macOS 10.14, *)) {
        const char idString[] = "net.tunnelblick.tunnelblick";
        AEAddressDesc target = {0};
        if (AECreateDesc(typeApplicationBundleID, idString, sizeof(idString)-1, &target)) return -1;
        OSStatus status = AEDeterminePermissionToAutomateTarget(&target, typeWildCard, typeWildCard, false);
        AEDisposeDesc(&target);
        switch (status) {
            case noErr: return 1;
            case errAEEventNotPermitted: return 0;
            case errAEEventWouldRequireUserConsent: return 2;
            case procNotFound: return 3;
            default: return -1;
        }
    }
    return -1;
}

static void readNotifications(void) {
    if (@available(macOS 10.14, *)) {
        if (!appURL()) return;
        [UNUserNotificationCenter.currentNotificationCenter getNotificationSettingsWithCompletionHandler:^(UNNotificationSettings *s) {
            atomic_store(&notifications, s.authorizationStatus == UNAuthorizationStatusNotDetermined ? 2 :
                         s.authorizationStatus == UNAuthorizationStatusDenied ? 0 : 1);
        }];
    }
}

@interface DoveDragView : NSView <NSDraggingSource>
@property NSPoint origin;
@property BOOL armed;
@end

@implementation DoveDragView
- (NSView *)hitTest:(NSPoint)point { return [super hitTest:point] ? self : nil; }
- (BOOL)acceptsFirstMouse:(NSEvent *)event { return YES; }
- (BOOL)mouseDownCanMoveWindow { return NO; }
- (void)resetCursorRects { [self addCursorRect:self.bounds cursor:NSCursor.openHandCursor]; }
- (void)mouseDown:(NSEvent *)event { self.origin = event.locationInWindow; self.armed = YES; }
- (void)mouseDragged:(NSEvent *)event {
    NSPoint p = event.locationInWindow;
    if (!self.armed || !appURL() || hypot(p.x-self.origin.x,p.y-self.origin.y)<3) return;
    self.armed = NO;
    NSDraggingItem *item = [[NSDraggingItem alloc] initWithPasteboardWriter:appURL()];
    NSBitmapImageRep *rep = [self bitmapImageRepForCachingDisplayInRect:self.bounds];
    [self cacheDisplayInRect:self.bounds toBitmapImageRep:rep];
    NSImage *preview = [[NSImage alloc] initWithSize:self.bounds.size];
    [preview addRepresentation:rep];
    [item setDraggingFrame:self.bounds contents:preview];
    [self beginDraggingSessionWithItems:@[item] event:event source:self];
}
- (NSDragOperation)draggingSession:(NSDraggingSession *)session sourceOperationMaskForDraggingContext:(NSDraggingContext)context {
    return NSDragOperationCopy | NSDragOperationGeneric | NSDragOperationLink;
}
@end

static NSPanel *panel;
static __weak NSWindow *workspace;
static NSTimer *timer;
static int active = -1;

static void dismiss(BOOL restore) {
    [timer invalidate];
    timer = nil;
    [panel orderOut:nil];
    panel = nil;
    active = -1;
    if (restore && workspace) {
        [NSApp activateIgnoringOtherApps:YES];
        [workspace makeKeyAndOrderFront:nil];
    }
}

@interface DoveGuide : NSVisualEffectView
@end
@implementation DoveGuide
- (void)back:(id)sender { dismiss(YES); }
- (void)reveal:(id)sender {
    if (appURL()) [NSWorkspace.sharedWorkspace activateFileViewerSelectingURLs:@[appURL()]];
}
@end

static NSTextField *label(NSView *parent, NSString *text, NSRect rect, CGFloat size, CGFloat weight) {
    NSTextField *field = [NSTextField labelWithString:text];
    field.font = [NSFont systemFontOfSize:size weight:weight];
    field.frame = rect;
    [parent addSubview:field];
    return field;
}

static void showGuide(int kind) {
    panel = [[NSPanel alloc] initWithContentRect:NSMakeRect(0,0,448,126)
        styleMask:NSWindowStyleMaskBorderless | NSWindowStyleMaskNonactivatingPanel
        backing:NSBackingStoreBuffered defer:NO];
    panel.level = NSFloatingWindowLevel;
    panel.hidesOnDeactivate = NO;
    panel.collectionBehavior = NSWindowCollectionBehaviorCanJoinAllSpaces | NSWindowCollectionBehaviorFullScreenAuxiliary;
    panel.backgroundColor = NSColor.clearColor;
    panel.opaque = NO;
    panel.hasShadow = YES;
    panel.movableByWindowBackground = YES;
    panel.releasedWhenClosed = NO;
    NSRect area = (workspace.screen ?: NSScreen.mainScreen).visibleFrame;
    [panel setFrameOrigin:NSMakePoint(NSMinX(area)+22,NSMinY(area)+24)];
    DoveGuide *view = [[DoveGuide alloc] initWithFrame:panel.contentView.bounds];
    view.material = NSVisualEffectMaterialPopover;
    view.state = NSVisualEffectStateActive;
    view.blendingMode = NSVisualEffectBlendingModeBehindWindow;
    view.wantsLayer = YES;
    view.layer.cornerRadius = 17;
    view.layer.masksToBounds = YES;
    panel.contentView = view;
    NSTextField *arrow = label(view,@"↑",NSMakeRect(17,84,32,38),30,NSFontWeightBold);
    arrow.textColor = NSColor.systemBlueColor;
    NSTextField *title = label(view,kind ? @"拖到「辅助功能」列表，再打开开关" : @"拖到「屏幕录制」列表，再打开开关",
                               NSMakeRect(54,91,382,21),14,NSFontWeightSemibold);
    DoveDragView *row = [[DoveDragView alloc] initWithFrame:NSMakeRect(54,40,376,44)];
    row.wantsLayer = YES;
    row.layer.cornerRadius = 10;
    row.layer.backgroundColor = [NSColor colorWithWhite:0.55 alpha:0.15].CGColor;
    [view addSubview:row];
    NSImageView *icon = [[NSImageView alloc] initWithFrame:NSMakeRect(10,6,32,32)];
    icon.image = NSApp.applicationIconImage;
    [row addSubview:icon];
    label(row,@"ROC Dove",NSMakeRect(51,11,220,21),15,NSFontWeightMedium);
    label(row,@"按住拖动",NSMakeRect(305,12,66,18),12,NSFontWeightRegular).textColor = [NSColor.labelColor colorWithAlphaComponent:0.82];
    row.toolTip = appURL().path;
    NSButton *back = [NSButton buttonWithTitle:@"‹" target:view action:@selector(back:)];
    back.bezelStyle = NSBezelStyleCircular;
    back.toolTip = @"返回 ROC Dove";
    back.frame = NSMakeRect(10,45,36,34);
    [view addSubview:back];
    label(view,@"已有此应用可直接开启。拖不进去？点列表下方的 ＋",NSMakeRect(17,11,310,18),11,NSFontWeightRegular).textColor = [NSColor.labelColor colorWithAlphaComponent:0.82];
    NSButton *finder = [NSButton buttonWithTitle:@"在 Finder 中显示" target:view action:@selector(reveal:)];
    finder.frame = NSMakeRect(318,6,120,28);
    [view addSubview:finder];
    [panel orderFrontRegardless];
    active = kind;
    __block int ticks = 0;
    __block BOOL done = NO;
    timer = [NSTimer scheduledTimerWithTimeInterval:1 repeats:YES block:^(__unused NSTimer *t) {
        if (done || ++ticks >= 180) { dismiss(done); return; }
        if (kind ? AXIsProcessTrusted() : roc_screen_allowed()) {
            title.stringValue = @"已授权，可以返回 ROC Dove";
            arrow.stringValue = @"✓";
            arrow.textColor = NSColor.systemGreenColor;
            done = YES;
        }
    }];
}

// Called only on the main queue from the main workspace.
int roc_permission(int action, void *parent) {
    if (action == 10) return AXIsProcessTrusted();
    if (action == 11) { readNotifications(); return atomic_load(&notifications); }
    if (action == 12) return active;
    dismiss(NO);
    if (action == 4) return 1;
    workspace = (__bridge NSWindow *)parent;
    if (action == 3 && appURL() && atomic_load(&notifications) == 2) {
        if (@available(macOS 10.14, *)) {
            [UNUserNotificationCenter.currentNotificationCenter requestAuthorizationWithOptions:UNAuthorizationOptionAlert
                completionHandler:^(__unused BOOL granted, __unused NSError *error) { readNotifications(); }];
            return 1;
        }
    }
    if (action < 2 && !appURL()) return 0;
    if (action == 0) {
        if (@available(macOS 10.15, *)) {
            if (!roc_screen_allowed() && CGRequestScreenCaptureAccess()) return 1;
        } else { return 0; }
    }
    NSArray *pages = @[@"com.apple.preference.security?Privacy_ScreenCapture",
                       @"com.apple.preference.security?Privacy_Accessibility",
                       @"com.apple.preference.security?Privacy_Automation",
                       @"com.apple.Notifications-Settings.extension"];
    NSString *link = [@"x-apple.systempreferences:" stringByAppendingString:pages[action]];
    if (![NSWorkspace.sharedWorkspace openURL:[NSURL URLWithString:link]]) return 0;
    if ((action == 0 && !roc_screen_allowed()) || (action == 1 && !AXIsProcessTrusted())) showGuide(action);
    return 1;
}
