#import <AppKit/AppKit.h>
#import <QuartzCore/QuartzCore.h>

static NSPanel *hud;
static NSTimer *expiry;
static BOOL dragging;
static void removeHUD(void) {
    [expiry invalidate];
    expiry = nil;
    [hud orderOut:nil];
    hud = nil;
}
static void scheduleDismiss(void) {
    [expiry invalidate];
    expiry = [NSTimer scheduledTimerWithTimeInterval:6 repeats:NO block:^(__unused NSTimer *t){
        if(!dragging) removeHUD();
    }];
}

@interface DoveShotTile : NSImageView <NSDraggingSource>
@property(nonatomic,strong) NSData *png;
@property(nonatomic,strong) NSURL *file;
@end
@implementation DoveShotTile
- (BOOL)acceptsFirstMouse:(NSEvent *)event { return YES; }
- (void)rightMouseDown:(NSEvent *)event { removeHUD(); }
- (void)mouseDown:(NSEvent *)event { scheduleDismiss(); }
- (void)mouseDragged:(NSEvent *)event {
    if(!self.png || dragging) return;
    dragging=YES;
    // Only materialize a temporary file when the user actually starts a drag.
    NSString *name=[NSString stringWithFormat:@"ROC-Dove-%@.png",NSUUID.UUID.UUIDString];
    NSURL *file=[NSURL fileURLWithPath:[NSTemporaryDirectory() stringByAppendingPathComponent:name]];
    NSPasteboardItem *payload=[[NSPasteboardItem alloc] init];
    [payload setData:self.png forType:NSPasteboardTypePNG];
    if([self.png writeToURL:file options:NSDataWritingWithoutOverwriting error:nil]){
        self.file=file;
        [payload setString:file.absoluteString forType:NSPasteboardTypeFileURL];
    }
    NSDraggingItem *item=[[NSDraggingItem alloc] initWithPasteboardWriter:payload];
    [item setDraggingFrame:self.bounds contents:self.image];
    [self beginDraggingSessionWithItems:@[item] event:event source:self];
}
- (NSDragOperation)draggingSession:(NSDraggingSession *)session sourceOperationMaskForDraggingContext:(NSDraggingContext)context {
    return NSDragOperationCopy;
}
- (void)draggingSession:(NSDraggingSession *)session endedAtPoint:(NSPoint)point operation:(NSDragOperation)operation {
    dragging=NO;
    NSURL *url=self.file;
    if(url)dispatch_after(dispatch_time(DISPATCH_TIME_NOW,60*NSEC_PER_SEC),dispatch_get_global_queue(QOS_CLASS_UTILITY,0),^{
        [NSFileManager.defaultManager removeItemAtURL:url error:nil];
    });
    if(self.window==hud)removeHUD();
}
@end

// Called on the AppKit main thread. Live stitch previews must never overlap the capture area.
void roc_capture_hud(const unsigned char *bytes, size_t length, unsigned int display,
                     double l,double t,double r,double b,int frames,int mismatch) {
    if(dragging)return;
    if(!length){removeHUD();return;}
    NSScreen *screen=nil;
    for(NSScreen *s in NSScreen.screens){
        if(display ? [s.deviceDescription[@"NSScreenNumber"] unsignedIntValue]==display :
                     NSPointInRect(NSEvent.mouseLocation,s.frame)){screen=s;break;}
    }
    if(!screen)screen=NSScreen.mainScreen;
    NSRect area=NSInsetRect(screen.visibleFrame,15,15);
    BOOL live=frames>0;
    CGFloat w=live?138:192, h=live?180:136;
    NSRect rect=NSMakeRect(NSMaxX(area)-w,NSMinY(area),w,h);
    if(live){
        NSRect f=screen.frame;
        NSRect capture=NSMakeRect(f.origin.x+l*f.size.width,NSMaxY(f)-b*f.size.height,(r-l)*f.size.width,(b-t)*f.size.height);
        if(NSIntersectsRect(rect,capture)){
            if(NSMinX(capture)-NSMinX(area)>85){
                rect.origin.x=NSMinX(area);
                rect.size.width=MIN(w,NSMinX(capture)-NSMinX(area)-8);
            }else if(NSMaxX(area)-NSMaxX(capture)>85){
                rect.size.width=MIN(w,NSMaxX(area)-NSMaxX(capture)-8);
                rect.origin.x=NSMaxX(area)-rect.size.width;
            }else if(NSMaxY(area)-NSMaxY(capture)>70){
                rect.size.height=MIN(h,NSMaxY(area)-NSMaxY(capture)-8);
                rect.origin.y=NSMaxY(area)-rect.size.height;
            }else if(NSMinY(capture)-NSMinY(area)>70){
                rect.size.height=MIN(h,NSMinY(capture)-NSMinY(area)-8);
            }else{
                NSScreen *other=nil;
                for(NSScreen *candidate in NSScreen.screens)if(candidate!=screen){other=candidate;break;}
                if(!other){removeHUD();return;}
                rect.origin=NSMakePoint(NSMinX(other.visibleFrame)+15,NSMinY(other.visibleFrame)+15);
            }
        }
    }
    w=rect.size.width;h=rect.size.height;
    NSData *data=[NSData dataWithBytes:bytes length:length];
    NSImage *image=[[NSImage alloc] initWithData:data];
    if(!image)return;
    if(!hud){
        hud=[[NSPanel alloc] initWithContentRect:rect styleMask:NSWindowStyleMaskBorderless|NSWindowStyleMaskNonactivatingPanel backing:NSBackingStoreBuffered defer:NO];
        hud.level=NSFloatingWindowLevel;
        hud.collectionBehavior=NSWindowCollectionBehaviorCanJoinAllSpaces|NSWindowCollectionBehaviorFullScreenAuxiliary;
        hud.backgroundColor=NSColor.clearColor;
        hud.opaque=NO;
        hud.hidesOnDeactivate=NO;
        hud.releasedWhenClosed=NO;
    }
    hud.ignoresMouseEvents=live;
    hud.hasShadow=!live;
    [hud setFrame:rect display:NO];
    NSView *view=[[NSView alloc]initWithFrame:NSMakeRect(0,0,w,h)];
    view.wantsLayer=YES;view.layer.cornerRadius=12;view.layer.masksToBounds=YES;
    view.layer.backgroundColor=[NSColor colorWithRed:.08 green:.115 blue:.17 alpha:.94].CGColor;
    DoveShotTile *tile=[[DoveShotTile alloc] initWithFrame:NSMakeRect(5,25,w-10,h-30)];
    tile.image=image;tile.imageScaling=NSImageScaleProportionallyUpOrDown;
    if(!live)tile.png=data;
    [view addSubview:tile];
    NSString *message=live?[NSString stringWithFormat:@"%d 帧 · %@",frames,mismatch?@"回滚重试":@"拼接中"]:@"拖动分享  ·  右键收起";
    NSTextField *caption=[NSTextField labelWithString:message];
    caption.alignment=NSTextAlignmentCenter;
    caption.textColor=mismatch?NSColor.systemOrangeColor:NSColor.whiteColor;
    caption.font=[NSFont systemFontOfSize:11 weight:NSFontWeightMedium];
    caption.frame=NSMakeRect(2,4,w-4,17);
    [view addSubview:caption];
    hud.contentView=view;
    [hud orderFrontRegardless];
    [expiry invalidate]; expiry=nil;
    if(!live)scheduleDismiss();
}

void roc_pin_corners(void *window,int rounded) {
    NSWindow *pin=(__bridge NSWindow *)window;
    pin.opaque=NO;
    pin.backgroundColor=NSColor.clearColor;
    pin.contentView.wantsLayer=YES;
    pin.contentView.layer.masksToBounds=YES;
    pin.contentView.layer.cornerRadius=rounded ? 9 : 0;
    [pin invalidateShadow];
}

unsigned int roc_pointer_screen(void) {
    for(NSScreen *s in NSScreen.screens){
        if(NSPointInRect(NSEvent.mouseLocation,s.frame))
            return [s.deviceDescription[@"NSScreenNumber"] unsignedIntValue];
    }
    return 0;
}

void roc_on_screen(void *window, unsigned int display, int index) {
    NSWindow *w=(__bridge NSWindow *)window;
    if(!display) display=roc_pointer_screen();
    for(NSScreen *s in NSScreen.screens){
        if([s.deviceDescription[@"NSScreenNumber"] unsignedIntValue]!=display)continue;
        if(index<0){
            [w setFrame:s.frame display:NO];
        }else{
            NSRect area=s.visibleFrame;
            NSRect rect=w.frame;
            rect.origin.x=MIN(NSMaxX(area)-rect.size.width,NSMidX(area)-rect.size.width/2+index*18);
            rect.origin.y=MAX(NSMinY(area),NSMidY(area)-rect.size.height/2-index*18);
            [w setFrame:rect display:NO];
        }
        break;
    }
}

// WKWebView commits a resized backing store asynchronously. Cover it during
// a wheel burst with the same image, composited in the window transaction.
@interface DoveZoomSurface : NSView
@property(nonatomic,strong) CALayer *picture;
@property(nonatomic,strong) NSTimer *expiry;
@property(nonatomic,assign) const unsigned char *source;
@end
@implementation DoveZoomSurface
- (NSView *)hitTest:(NSPoint)point { return nil; }
@end

void roc_zoom_frame(void *window, const unsigned char *pixels, unsigned int width,
                    unsigned int height, const double *rect, const double *image) {
    NSWindow *w = (__bridge NSWindow *)window;
    NSView *host = w.contentView;
    DoveZoomSurface *surface = nil;
    for (NSView *child in host.subviews) {
        if ([child isKindOfClass:DoveZoomSurface.class]) {
            surface = (DoveZoomSurface *)child;
            break;
        }
    }
    [CATransaction begin];
    [CATransaction setDisableActions:YES];
    if (!surface) {
        surface = [[DoveZoomSurface alloc] initWithFrame:host.bounds];
        surface.wantsLayer = YES;
        surface.layer.masksToBounds = YES;
        surface.layer.backgroundColor = [NSColor colorWithSRGBRed:246./255 green:247./255 blue:249./255 alpha:1].CGColor;
        surface.picture = [CALayer layer];
        surface.picture.contentsGravity = kCAGravityResizeAspect;
        [surface.layer addSublayer:surface.picture];
        [host addSubview:surface positioned:NSWindowAbove relativeTo:nil];
    }
    if (surface.source != pixels) {
        NSData *bytes = [NSData dataWithBytes:pixels length:(size_t)width*height*4];
        CGDataProviderRef data = CGDataProviderCreateWithCFData((__bridge CFDataRef)bytes);
        CGColorSpaceRef rgb = CGColorSpaceCreateWithName(kCGColorSpaceSRGB);
        CGImageRef cg = CGImageCreate(width,height,8,32,(size_t)width*4,rgb,
            kCGImageAlphaLast | kCGBitmapByteOrder32Big,data,NULL,true,kCGRenderingIntentDefault);
        surface.picture.contents = (__bridge id)cg;
        CGImageRelease(cg);
        CGColorSpaceRelease(rgb);
        CGDataProviderRelease(data);
        surface.source = pixels;
    }
    NSRect next = NSMakeRect(rect[0], rect[1], rect[2], rect[3]);
    if (!NSEqualRects(w.frame, next)) [w setFrame:next display:NO];
    surface.frame = host.bounds;
    CGFloat widthPt = MAX(image[2],rect[2]), heightPt = MAX(image[3],rect[3]);
    surface.picture.frame = CGRectMake(image[0],rect[3]-heightPt-image[1],widthPt,heightPt);
    [CATransaction commit];
    [surface.expiry invalidate];
    __weak DoveZoomSurface *weak = surface;
    surface.expiry = [NSTimer scheduledTimerWithTimeInterval:0.12 repeats:NO block:^(__unused NSTimer *timer) {
        [weak removeFromSuperview];
    }];
}
