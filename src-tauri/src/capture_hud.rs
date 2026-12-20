use tauri::AppHandle;
#[cfg(target_os = "macos")]
pub fn display(
    app: &AppHandle,
    bytes: Vec<u8>,
    monitor: u32,
    region: [f64; 4],
    frames: usize,
    miss: bool,
) {
    extern "C" {
        fn roc_capture_hud(
            bytes: *const u8,
            length: usize,
            display: u32,
            l: f64,
            t: f64,
            r: f64,
            b: f64,
            frames: i32,
            mismatch: i32,
        );
    }
    let _ = app.run_on_main_thread(move || {
        let [l, t, r, b] = region;
        unsafe {
            roc_capture_hud(
                bytes.as_ptr(),
                bytes.len(),
                monitor,
                l,
                t,
                r,
                b,
                frames as i32,
                miss as i32,
            )
        }
    });
}
#[cfg(not(target_os = "macos"))]
pub fn display(_: &AppHandle, _: Vec<u8>, _: u32, _: [f64; 4], _: usize, _: bool) {}
pub fn hide(app: &AppHandle) {
    display(app, Vec::new(), 0, [0.; 4], 0, false)
}

#[cfg(target_os = "macos")]
pub async fn pointer_screen(app: &AppHandle) -> u32 {
    extern "C" {
        fn roc_pointer_screen() -> u32;
    }
    let (tx, mut rx) = tauri::async_runtime::channel(1);
    if app
        .run_on_main_thread(move || {
            let _ = tx.try_send(unsafe { roc_pointer_screen() });
        })
        .is_err()
    {
        return 0;
    }
    rx.recv().await.unwrap_or_default()
}
#[cfg(target_os = "macos")]
pub fn locate(window: &tauri::WebviewWindow, display: u32, index: i32) {
    extern "C" {
        fn roc_on_screen(window: *mut std::ffi::c_void, display: u32, index: i32);
    }
    let _ = window.with_webview(move |v| unsafe { roc_on_screen(v.ns_window(), display, index) });
}
