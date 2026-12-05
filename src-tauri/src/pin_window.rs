use crate::vault::Result;
use tauri::WebviewWindow;

#[cfg(target_os = "macos")]
mod macos {
    use objc2::{
        define_class, msg_send, rc::Retained, runtime::NSObjectProtocol, sel, MainThreadMarker,
        MainThreadOnly,
    };
    use objc2_app_kit::{
        NSApplication, NSBackingStoreType, NSEvent, NSEventType, NSFloatingWindowLevel, NSPanel,
        NSWindow, NSWindowCollectionBehavior, NSWindowStyleMask,
    };
    use std::cell::{Cell, OnceCell};

    define_class!(
        #[unsafe(super(NSPanel))]
        #[thread_kind = MainThreadOnly]
        #[name = "WorkDovePinPanel"]
        struct PinPanel;

        impl PinPanel {
            #[unsafe(method(canBecomeKeyWindow))]
            fn can_become_key_window(&self) -> bool {
                EDITING.with(Cell::get)
            }

            #[unsafe(method(canBecomeMainWindow))]
            fn can_become_main_window(&self) -> bool {
                false
            }
        }
    );

    thread_local! {
        static EDITING: Cell<bool> = const { Cell::new(false) };
        static PANEL: OnceCell<Retained<PinPanel>> = const { OnceCell::new() };
    }

    pub fn show(window: &NSWindow, mtm: MainThreadMarker) {
        PANEL.with(|slot| {
            let panel = slot.get_or_init(|| {
                // AppKit applies the nonactivation style when it creates the panel.
                // Keep Tauri's window hidden and host its existing webview here.
                let panel: Retained<PinPanel> = unsafe {
                    msg_send![
                        super(PinPanel::alloc(mtm).set_ivars(())),
                        initWithContentRect: window.frame(),
                        styleMask: NSWindowStyleMask::NonactivatingPanel | NSWindowStyleMask::Resizable,
                        backing: NSBackingStoreType::Buffered,
                        defer: false,
                    ]
                };
                panel.setTitle(&window.title());
                // The retained panel is owned by PANEL and is only ordered out.
                unsafe { panel.setReleasedWhenClosed(false) };
                panel.setFloatingPanel(true);
                panel.setHidesOnDeactivate(false);
                panel.setExcludedFromWindowsMenu(true);
                panel.setLevel(NSFloatingWindowLevel);
                panel.setCollectionBehavior(
                    NSWindowCollectionBehavior::CanJoinAllSpaces
                        | NSWindowCollectionBehavior::FullScreenAuxiliary,
                );
                panel.setMinSize(window.minSize());
                if let Some(view) = window.contentView() {
                    window.setContentView(None);
                    panel.setContentView(Some(&view));
                }
                panel
            });
            panel.orderFrontRegardless();
        });
    }

    pub fn keyboard(editing: bool, mtm: MainThreadMarker) {
        EDITING.with(|value| value.set(editing));
        PANEL.with(|slot| {
            if let Some(panel) = slot.get() {
                if editing {
                    // Only the explicit title editor requests keyboard focus.
                    let app = NSApplication::sharedApplication(mtm);
                    if app.respondsToSelector(sel!(activate)) {
                        app.activate();
                    } else {
                        #[allow(deprecated)]
                        app.activateIgnoringOtherApps(true);
                    }
                    panel.makeKeyAndOrderFront(None);
                } else if panel.isKeyWindow() {
                    panel.orderOut(None);
                    panel.orderFrontRegardless();
                }
            }
        });
    }

    pub fn hide() {
        EDITING.with(|value| value.set(false));
        PANEL.with(|slot| {
            if let Some(panel) = slot.get() {
                panel.orderOut(None);
            }
        });
    }

    pub fn drag(mtm: MainThreadMarker) {
        PANEL.with(|slot| {
            if let (Some(panel), Some(event)) = (
                slot.get(),
                NSApplication::sharedApplication(mtm).currentEvent(),
            ) {
                if NSEvent::pressedMouseButtons() & 1 == 0 {
                    return;
                }
                if event.r#type() == NSEventType::LeftMouseDown {
                    panel.performWindowDragWithEvent(&event);
                } else if let Some(mouse_down) = NSEvent::mouseEventWithType_location_modifierFlags_timestamp_windowNumber_context_eventNumber_clickCount_pressure(
                    NSEventType::LeftMouseDown,
                    panel.mouseLocationOutsideOfEventStream(),
                    event.modifierFlags(),
                    event.timestamp(),
                    panel.windowNumber(),
                    None,
                    0,
                    1,
                    1.0,
                ) {
                    panel.performWindowDragWithEvent(&mouse_down);
                }
            }
        });
    }
}

pub fn show(window: &WebviewWindow) -> Result<()> {
    #[cfg(target_os = "macos")]
    let result = window.with_webview(|webview| {
        let mtm = objc2::MainThreadMarker::new().expect("AppKit webview callback on main thread");
        // The callback is on AppKit's main thread and owns access to this window.
        let native = unsafe { &*webview.ns_window().cast() };
        macos::show(native, mtm);
    });
    #[cfg(not(target_os = "macos"))]
    let result = window.show();
    result.map_err(|error| error.to_string())
}

pub fn hide(window: &WebviewWindow) -> Result<()> {
    #[cfg(target_os = "macos")]
    let result = window.with_webview(|_| macos::hide());
    #[cfg(not(target_os = "macos"))]
    let result = window.hide();
    result.map_err(|error| error.to_string())
}

pub fn drag(window: &WebviewWindow) -> Result<()> {
    #[cfg(target_os = "macos")]
    let result = window.with_webview(|_| {
        let mtm = objc2::MainThreadMarker::new().expect("AppKit webview callback on main thread");
        macos::drag(mtm);
    });
    #[cfg(not(target_os = "macos"))]
    let result = window.start_dragging();
    result.map_err(|error| error.to_string())
}

pub fn keyboard(window: &WebviewWindow, editing: bool) -> Result<()> {
    #[cfg(target_os = "macos")]
    let result = window
        .with_webview(move |_| macos::keyboard(editing, objc2::MainThreadMarker::new().unwrap()));
    #[cfg(not(target_os = "macos"))]
    let result =
        window.set_focusable(editing).and_then(
            |_| {
                if editing {
                    window.set_focus()
                } else {
                    Ok(())
                }
            },
        );
    result.map_err(|error| error.to_string())
}
