use crate::{
    screenshots::{float_for, Screenshots},
    vault::Result,
};
use tauri::{State, WebviewWindow};

// All coordinates here are window-local points, including on Retina displays.
pub fn initial(width: u32, height: u32) -> [f64; 2] {
    let w = f64::from(width);
    let h = f64::from(height);
    let fit = (560.0 / w)
        .min(520.0 / h)
        .min(1.)
        .max((120. / w).min(76. / h));
    [(w * fit).round().max(1.), (h * fit).round().max(1.)]
}

fn axis(
    base: f64,
    zoom: f64,
    cursor: f64,
    fraction: f64,
    left: f64,
    right: f64,
    crop: bool,
) -> [f64; 3] {
    let image = (base * zoom).round().max(1.);
    let viewport = image.min((0.88 * (right - left)).floor()).max(32.);
    // Grow around the pointer. At a screen edge move the viewport inward,
    // and use the cropped image's offset to keep the same pixel underneath.
    let wanted = cursor - fraction * image;
    // At an edge, a full-size viewport would force the entire image away
    // from the cursor before it reaches the normal 88% clipping threshold.
    let viewport = if crop {
        viewport
            .min((wanted + image - left).round())
            .min((right - wanted).round())
            .max(32.)
    } else {
        viewport
    };
    let shift = wanted.max(left).min(right - viewport);
    let offset = (wanted - shift).max(viewport - image).min(0.);
    [viewport, shift, offset]
}

#[tauri::command]
pub async fn zoom_floating_screenshot(
    window: WebviewWindow,
    state: State<'_, Screenshots>,
    zoom: f64,
    locked: Option<bool>,
    wheel: Option<bool>,
    cursor: [f64; 2],
    fraction: [f64; 2],
) -> Result<[[f64; 4]; 2]> {
    let picture = float_for(&window, &state)?;
    let base = initial(picture.width(), picture.height());
    if !(0.1..=32.).contains(&zoom)
        || !fraction.iter().all(|v| (0.0..=1.).contains(v))
        || !cursor.iter().all(|v| v.is_finite() && v.abs() < 100000.)
    {
        return Err("缩放参数无效".into());
    }
    let geometry = move |left: f64, top: f64, width: f64, height: f64| {
        let crop = wheel == Some(true) && locked != Some(true);
        let mut x = axis(
            base[0],
            zoom,
            cursor[0],
            fraction[0],
            left,
            left + width,
            crop,
        );
        let mut y = axis(
            base[1],
            zoom,
            cursor[1],
            fraction[1],
            top,
            top + height,
            crop,
        );
        if locked == Some(true) {
            for (i, d) in [&mut x, &mut y].into_iter().enumerate() {
                let len = (base[i] * zoom).round().max(1.);
                d[0] = d[0].min(([left, top][i] + [width, height][i]).max(32.));
                d[1] = 0.;
                d[2] = (cursor[i] - fraction[i] * len).max(d[0] - len).min(0.);
            }
        }

        (x, y)
    };
    #[cfg(target_os = "macos")]
    let (x, y, delta) = {
        let (tx, mut rx) = tauri::async_runtime::channel(1);
        window
            .with_webview(move |webview| {
                // One AppKit transaction avoids a cross-thread round trip for every measurement.
                let native = unsafe { &*webview.ns_window().cast::<objc2_app_kit::NSWindow>() };
                let Some(screen) = native.screen() else {
                    return;
                };
                let visible = screen.visibleFrame();
                let old = native.frame();
                let mut frame = old;
                let (x, y) = geometry(
                    visible.origin.x - frame.origin.x,
                    frame.origin.y + frame.size.height - visible.origin.y - visible.size.height,
                    visible.size.width,
                    visible.size.height,
                );
                frame.origin.x += x[1].round();
                frame.origin.y += frame.size.height - y[0] - y[1].round();
                frame.size.width = x[0];
                frame.size.height = y[0];
                if wheel == Some(true) {
                    extern "C" {
                        fn roc_zoom_frame(
                            window: *mut std::ffi::c_void,
                            pixels: *const u8,
                            width: u32,
                            height: u32,
                            frame: *const f64,
                            image: *const f64,
                        );
                    }
                    let rect = [frame.origin.x, frame.origin.y, x[0], y[0]];
                    let image = [
                        x[2],
                        y[2],
                        (base[0] * zoom).round().max(1.),
                        (base[1] * zoom).round().max(1.),
                    ];
                    unsafe {
                        roc_zoom_frame(
                            webview.ns_window().cast(),
                            picture.as_raw().as_ptr(),
                            picture.width(),
                            picture.height(),
                            rect.as_ptr(),
                            image.as_ptr(),
                        );
                    }
                } else if frame != old {
                    native.setFrame_display(frame, true);
                }
                let actual = native.frame();
                let delta = [
                    actual.origin.x - old.origin.x,
                    old.origin.y + old.size.height - actual.origin.y - actual.size.height,
                ];
                let _ = tx.try_send((x, y, delta));
            })
            .map_err(|e| e.to_string())?;
        rx.recv().await.ok_or("无法定位贴图窗口")?
    };
    #[cfg(not(target_os = "macos"))]
    let (x, y, delta) = {
        let monitor = window
            .current_monitor()
            .map_err(|e| e.to_string())?
            .ok_or("找不到当前显示器")?;
        let area = monitor.work_area();
        let scale = monitor.scale_factor();
        let pos = window.outer_position().map_err(|e| e.to_string())?;
        let left = (f64::from(area.position.x) - f64::from(pos.x)) / scale;
        let top = (f64::from(area.position.y) - f64::from(pos.y)) / scale;
        let (x, y) = geometry(
            left,
            top,
            f64::from(area.size.width) / scale,
            f64::from(area.size.height) / scale,
        );
        window
            .set_size(tauri::LogicalSize::new(x[0], y[0]))
            .map_err(|e| e.to_string())?;
        window
            .set_position(tauri::PhysicalPosition::new(
                pos.x + (x[1] * scale).round() as i32,
                pos.y + (y[1] * scale).round() as i32,
            ))
            .map_err(|e| e.to_string())?;
        let _ = wheel;
        (
            x,
            y,
            [
                (x[1] * scale).round() / scale,
                (y[1] * scale).round() / scale,
            ],
        )
    };
    Ok([
        [x[0], (base[0] * zoom).round().max(1.), x[2], delta[0]],
        [y[0], (base[1] * zoom).round().max(1.), y[2], delta[1]],
    ])
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn fit_and_pointer() {
        assert_eq!(initial(2000, 1000), [560., 280.]);
        assert_eq!(initial(200, 1000), [104., 520.]);
        assert_eq!(
            axis(400., 1.5, 100., 0.25, -300., 1100., true),
            [600., -50., 0.]
        );
    }
    #[test]
    fn reversing_wheel_does_not_accumulate_rounding_drift() {
        let mut origin = 150.0;
        let pointer = 493.0;
        let fraction = (pointer - origin) / 560.;
        for zoom in [1.09, 1.31, 1.7, 3.1, 2.4, 1.03, 0.41, 1.]
            .into_iter()
            .cycle()
            .take(800)
        {
            let [_, delta, offset] = axis(
                560.,
                zoom,
                pointer - origin,
                fraction,
                -origin,
                1440. - origin,
                true,
            );
            origin += delta.round();
            let actual = origin + offset + (560. * zoom).round() * fraction;
            assert!((pointer - actual).abs() <= 0.5);
        }
        assert_eq!(origin, 150.);
    }
    #[test]
    fn clip_at_display_edge() {
        let [size, shift, offset] = axis(500., 3., 200., 0.4, -100., 900., true);
        assert_eq!(size, 880.);
        assert_eq!(shift, -100.);
        assert_eq!(offset, -300.);
        assert_eq!(shift + offset + 0.4 * 1500., 200.);
    }
}
