use crate::{
    from,
    screenshot_capture::OVERLAY,
    screenshot_settings::{self, Format},
    vault::Result,
    Desktop,
};
use base64::{engine::general_purpose::STANDARD, Engine};
use clipboard_rs::{
    common::{RustImage, RustImageData},
    Clipboard, ClipboardContext,
};
use image::{
    codecs::{jpeg::JpegEncoder, png::PngEncoder},
    imageops, DynamicImage, ExtendedColorType, ImageEncoder, RgbaImage,
};
use serde::Serialize;
use std::{
    collections::HashMap,
    io::Cursor,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
};
use tauri::{
    ipc::{InvokeBody, Request},
    AppHandle, Emitter, Manager, State, WebviewWindow,
};
use tauri_plugin_dialog::DialogExt;

pub(crate) const MAX_PIXELS: u64 = 48_000_000;

#[derive(Clone, Default)]
struct Session {
    image: Option<Arc<RgbaImage>>,
    last_frame: Option<Arc<RgbaImage>>,
    frames: usize,
}

#[derive(Default)]
pub struct Screenshots {
    session: Mutex<Session>,
    busy: AtomicBool,
    history: Mutex<Vec<Shot>>,
    floats: Mutex<HashMap<String, Arc<RgbaImage>>>,
}

pub(crate) struct Busy<'a>(&'a AtomicBool);

impl Drop for Busy<'_> {
    fn drop(&mut self) {
        self.0.store(false, Ordering::Release);
    }
}

impl Screenshots {
    pub(crate) fn start(&self) -> Result<Busy<'_>> {
        self.busy
            .compare_exchange(false, true, Ordering::Acquire, Ordering::Relaxed)
            .map_err(|_| "截图操作尚未结束。")?;
        Ok(Busy(&self.busy))
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Preview {
    width: u32,
    height: u32,
    frames: usize,
    url: String,
}

fn encode(image: &RgbaImage) -> Result<Vec<u8>> {
    let mut output = Cursor::new(Vec::new());
    PngEncoder::new(&mut output)
        .write_image(
            image.as_raw(),
            image.width(),
            image.height(),
            ExtendedColorType::Rgba8,
        )
        .map_err(|_| "无法编码截图。")?;
    Ok(output.into_inner())
}

fn png_data_url(image: &RgbaImage) -> Result<String> {
    Ok(format!(
        "data:image/png;base64,{}",
        STANDARD.encode(encode(image)?)
    ))
}

pub(crate) fn desktop_preview(picture: &RgbaImage) -> Result<Preview> {
    Ok(Preview {
        width: picture.width(),
        height: picture.height(),
        frames: 0,
        url: png_data_url(picture)?,
    })
}

pub(crate) fn preview(picture: &RgbaImage, frames: usize) -> Result<Preview> {
    let (width, height) = picture.dimensions();
    let scale = (1440.0 / f64::from(width)).min(2200.0 / f64::from(height));
    let scaled = (scale < 1.0).then(|| {
        imageops::thumbnail(
            picture,
            (f64::from(width) * scale).round().max(1.0) as u32,
            (f64::from(height) * scale).round().max(1.0) as u32,
        )
    });
    Ok(Preview {
        width,
        height,
        frames,
        url: png_data_url(scaled.as_ref().unwrap_or(picture))?,
    })
}

pub(crate) fn commit(state: &Screenshots, frame: RgbaImage, append: bool) -> Result<Preview> {
    let frame = Arc::new(frame);
    if frame.width() == 0
        || frame.height() == 0
        || frame.width() > 16_384
        || frame.height() > 16_384
        || u64::from(frame.width()) * u64::from(frame.height()) > MAX_PIXELS
    {
        return Err("截图尺寸超出支持范围。".into());
    }
    let old = state.session.lock().unwrap().clone();
    let next = if append {
        match (&old.image, &old.last_frame) {
            (Some(image), Some(last)) => Session {
                image: Some(Arc::new(stitch(image, last, &frame)?)),
                last_frame: Some(frame),
                frames: old.frames + 1,
            },
            _ => Session {
                image: Some(frame.clone()),
                last_frame: Some(frame),
                frames: 1,
            },
        }
    } else {
        Session {
            image: Some(frame),
            ..Session::default()
        }
    };
    let display = preview(next.image.as_ref().unwrap(), next.frames)?;
    *state.session.lock().unwrap() = next;
    Ok(display)
}

// Match row fingerprints within the shared viewport, then copy only newly exposed rows.
pub(crate) fn stitch(
    image: &RgbaImage,
    previous: &RgbaImage,
    next: &RgbaImage,
) -> Result<RgbaImage> {
    if previous.dimensions() != next.dimensions() || next.height() < 32 {
        return Err("请保持每段截图的选区大小一致。".into());
    }
    let rows = |picture: &RgbaImage| {
        (0..picture.height())
            .map(|y| {
                (0..picture.width())
                    .step_by(1 + picture.width() as usize / 48)
                    .fold(0xcbf29ce484222325u64, |hash, x| {
                        (hash ^ u64::from(u32::from_le_bytes(picture.get_pixel(x, y).0)))
                            .wrapping_mul(0x100000001b3)
                    })
            })
            .collect::<Vec<_>>()
    };
    let before = rows(previous);
    let after = rows(next);
    if before == after {
        return Err("没有检测到滚动后的新内容。".into());
    }
    // First try the entire frame. For sticky headers or footers, search only the moving band.
    let match_rows = |top: usize, end: usize| -> Option<usize> {
        let content = end.checked_sub(top)?;
        if content < 32 {
            return None;
        }
        let mut changes = vec![0];
        for pair in after[top..end].windows(2) {
            changes.push(
                changes.last().copied().unwrap_or_default() + usize::from(pair[0] != pair[1]),
            );
        }
        let mut candidates = (8..=content - 24).filter(|&shift| {
            let shared = content - shift;
            if changes[shared - 1] < 3 {
                return false;
            }
            let misses = before[top + shift..end]
                .iter()
                .zip(&after[top..end])
                .filter(|(a, b)| a != b);
            misses.take(shared * 6 / 100 + 1).count() <= shared * 6 / 100
        });
        candidates.next().filter(|_| candidates.next().is_none())
    };
    let fixed = |reverse: bool| {
        let mut count = 0;
        for i in 0..before.len() / 3 {
            let j = if reverse { before.len() - 1 - i } else { i };
            if before[j] != after[j] {
                break;
            }
            count += 1;
        }
        if count >= 4 {
            count
        } else {
            0
        }
    };
    let top = fixed(false);
    let bottom = fixed(true);
    let shift = match_rows(top, after.len() - bottom)
        .or_else(|| match_rows(0, after.len()))
        .ok_or("未找到可靠的重叠区域。请向下滚动少量距离，保留上一段的部分内容再截图。")?
        as u32;
    let footer = bottom as u32;
    let height = image
        .height()
        .checked_add(shift)
        .filter(|&h| u64::from(h) * u64::from(image.width()) <= MAX_PIXELS)
        .ok_or("长图尺寸超出支持范围，请分段保存。")?;
    let mut joined = RgbaImage::new(image.width(), height);
    imageops::replace(&mut joined, image, 0, 0);
    let bottom = imageops::crop_imm(
        next,
        0,
        next.height() - shift - footer,
        next.width(),
        shift + footer,
    );
    imageops::replace(&mut joined, &*bottom, 0, i64::from(image.height() - footer));
    Ok(joined)
}

#[tauri::command]
pub async fn read_screenshot_clipboard(
    window: WebviewWindow,
    app: AppHandle,
    append: bool,
) -> Result<Preview> {
    from(&window, OVERLAY)?;
    let state = app.state::<Screenshots>();
    let _busy = state.start()?;
    let handle = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let context = ClipboardContext::new().map_err(|_| "无法访问剪贴板。")?;
        let image = context.get_image().map_err(|_| "剪贴板中没有截图。")?;
        let frame = image
            .get_dynamic_image()
            .map_err(|_| "无法读取剪贴板图片。")?;
        commit(&handle.state::<Screenshots>(), frame.into_rgba8(), append)
    })
    .await
    .map_err(|_| "读取截图时发生错误。")?
}

#[tauri::command]
pub async fn output_screenshot(window: WebviewWindow, app: AppHandle, save: bool) -> Result<bool> {
    from(&window, OVERLAY)?;
    let picture = app.state::<Screenshots>().current()?;
    let settings = app
        .state::<Desktop>()
        .state
        .lock()
        .unwrap()
        .settings
        .capture
        .clone();
    tauri::async_runtime::spawn_blocking(move || {
        if save {
            let extension = match settings.format {
                Format::Png => "png",
                Format::Jpg => "jpg",
            };
            let timestamp = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map_err(|_| "无法获取保存时间。")?
                .as_millis();
            let filename = format!("{}-{}.{}", settings.prefix, timestamp, extension);
            let automatic = settings.folder.is_some();
            let path = if let Some(folder) = settings.folder {
                folder.join(filename)
            } else {
                let Some(file) = app
                    .dialog()
                    .file()
                    .set_parent(&window)
                    .add_filter("截图", &[extension])
                    .set_file_name(filename)
                    .blocking_save_file()
                else {
                    return Ok(false);
                };
                file.into_path().map_err(|_| "无法访问保存位置。")?
            };
            let bytes = match settings.format {
                Format::Png => encode(&picture)?,
                Format::Jpg => {
                    let background = image::Rgba([255, 255, 255, 255]);
                    let mut opaque =
                        RgbaImage::from_pixel(picture.width(), picture.height(), background);
                    imageops::overlay(&mut opaque, picture.as_ref(), 0, 0);
                    let rgb = DynamicImage::ImageRgba8(opaque).into_rgb8();
                    let mut output = Vec::new();
                    JpegEncoder::new_with_quality(&mut output, 90)
                        .encode(
                            rgb.as_raw(),
                            rgb.width(),
                            rgb.height(),
                            ExtendedColorType::Rgb8,
                        )
                        .map_err(|_| "无法编码 JPG 截图。")?;
                    output
                }
            };
            crate::vault::write_atomic(&path, &bytes, automatic)?;
        } else {
            copy_image(DynamicImage::ImageRgba8(picture.as_ref().clone()))?;
            copy_feedback(&app, &settings);
        }
        remember_shot(&app, &picture);
        if save && settings.sound {
            screenshot_settings::sound(&app);
        }
        Ok(true)
    })
    .await
    .map_err(|_| "处理截图时发生错误。")?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn history_is_bounded_and_omits_raw_pixels() {
        let mut list = Vec::new();
        for created in 0..14 {
            push_shot(
                &mut list,
                Shot {
                    id: uuid::Uuid::new_v4(),
                    created,
                    width: 1,
                    height: 1,
                    thumbnail: String::new(),
                    pixels: Arc::new(RgbaImage::new(1, 1)),
                },
                100,
            );
        }
        assert_eq!(list.len(), 12);
        assert_eq!(list[0].created, 13);
        assert!(serde_json::to_value(&list[0])
            .unwrap()
            .get("pixels")
            .is_none());
        let latest = list[0].clone();
        push_shot(&mut list, latest, 8);
        assert_eq!(list.len(), 2);
    }

    use image::Rgba;

    #[test]
    fn desktop_preview_preserves_pixel_detail_on_wide_displays() {
        let screen = RgbaImage::from_fn(2560, 32, |x, y| {
            let shade = if (x + y) % 2 == 0 { 0 } else { 255 };
            Rgba([shade, shade, shade, 255])
        });
        let backdrop = desktop_preview(&screen).unwrap();
        let png = STANDARD
            .decode(backdrop.url.strip_prefix("data:image/png;base64,").unwrap())
            .unwrap();
        let decoded = image::load_from_memory_with_format(&png, image::ImageFormat::Png)
            .unwrap()
            .into_rgba8();
        assert_eq!(decoded, screen);
    }

    #[test]
    fn sticky_bars_are_kept_once() {
        let src = RgbaImage::from_fn(80, 150, |x, y| Rgba([x as u8, y as u8, (y * 3) as u8, 255]));
        let frame = |start: u32| {
            RgbaImage::from_fn(80, 110, |x, y| {
                if !(15..95).contains(&y) {
                    Rgba([0, 0, 0, 255])
                } else {
                    *src.get_pixel(x, start + y - 15)
                }
            })
        };
        let a = frame(0);
        let b = frame(40);
        let c = frame(70);
        let result = stitch(&stitch(&a, &a, &b).unwrap(), &b, &c).unwrap();
        assert_eq!(result.height(), 180);
        assert_eq!(imageops::crop_imm(&result, 0, 15, 80, 150).to_image(), src);
    }
    #[test]
    fn history_reedit_preserves_original_and_clear_blocks_lookup() {
        let state = Screenshots::default();
        let id = uuid::Uuid::new_v4();
        let image = RgbaImage::from_pixel(64, 48, Rgba([23, 12, 56, 255]));
        state.history.lock().unwrap().push(Shot {
            width: 64,
            height: 48,
            thumbnail: String::new(),
            created: 0,
            id,
            pixels: Arc::new(image.clone()),
        });
        let opened = state.open_history(id).unwrap();
        assert_eq!((opened.width, opened.height), (64, 48));
        commit(&state, RgbaImage::new(10, 10), false).unwrap();
        state.open_history(id).unwrap();
        assert_eq!(*state.current().unwrap(), image);
        state.forget_history();
        assert!(state.open_history(id).is_err());
    }
    #[test]
    fn joins_only_new_rows_and_rejects_unrelated_or_duplicate_frames() {
        let source =
            RgbaImage::from_fn(64, 150, |x, y| Rgba([x as u8, y as u8, (x + y) as u8, 255]));
        let first = imageops::crop_imm(&source, 0, 0, 64, 80).to_image();
        let second = imageops::crop_imm(&source, 0, 37, 64, 80).to_image();
        let third = imageops::crop_imm(&source, 0, 70, 64, 80).to_image();
        let merged = stitch(&first, &first, &second).unwrap();
        assert_eq!(stitch(&merged, &second, &third).unwrap(), source);
        assert!(stitch(&merged, &second, &second).is_err());
        assert!(stitch(&merged, &second, &RgbaImage::new(64, 80)).is_err());
    }
}

pub const FLOAT_PREFIX: &str = "screenshot-float-";

impl Screenshots {
    pub(crate) fn forget_history(&self) {
        self.history.lock().unwrap().clear();
    }
    pub(crate) fn open_history(&self, id: uuid::Uuid) -> Result<Preview> {
        let image = self
            .history
            .lock()
            .unwrap()
            .iter()
            .find(|s| s.id == id)
            .ok_or("图片已不在记录中。")?
            .pixels
            .clone();
        let display = preview(&image, 0)?;
        *self.session.lock().unwrap() = Session {
            image: Some(image),
            ..Session::default()
        };
        Ok(display)
    }
    pub fn clear(&self) {
        *self.session.lock().unwrap() = Session::default();
    }

    pub fn remove_float(&self, label: &str) {
        self.floats.lock().unwrap().remove(label);
    }

    fn current(&self) -> Result<Arc<RgbaImage>> {
        self.session
            .lock()
            .unwrap()
            .image
            .clone()
            .ok_or_else(|| "请先截图。".into())
    }
}

#[tauri::command]
pub async fn original_screenshot(
    window: WebviewWindow,
    state: State<'_, Screenshots>,
) -> Result<String> {
    from(&window, OVERLAY)?;
    let image = state.current()?;
    tauri::async_runtime::spawn_blocking(move || png_data_url(&image))
        .await
        .map_err(|_| "无法读取原图。")?
}

#[tauri::command]
pub async fn apply_screenshot(
    window: WebviewWindow,
    app: AppHandle,
    request: Request<'_>,
) -> Result<Preview> {
    from(&window, OVERLAY)?;
    let state = app.state::<Screenshots>();
    let _busy = state.start()?;
    let InvokeBody::Raw(data) = request.body() else {
        return Err("无法读取标注图片。".into());
    };
    if data.len() > 66_000_000 {
        return Err("标注后的图片太大，请先裁剪。".into());
    }
    let data = data.clone();
    let handle = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let image = decode_edited_png(&data)?.into_rgba8();
        commit_long(&handle.state::<Screenshots>(), image, 0)
    })
    .await
    .map_err(|_| "应用标注时发生错误。")?
}

fn decode_edited_png(data: &[u8]) -> Result<DynamicImage> {
    let mut reader = image::ImageReader::with_format(Cursor::new(data), image::ImageFormat::Png);
    let mut limits = image::Limits::default();
    limits.max_image_width = Some(16_384);
    limits.max_image_height = Some(32_768);
    limits.max_alloc = Some(MAX_PIXELS * 4);
    reader.limits(limits);
    reader.decode().map_err(|_| "无法读取标注图片。".into())
}

#[tauri::command]
pub async fn copy_edited_screenshot(
    window: WebviewWindow,
    app: AppHandle,
    request: Request<'_>,
) -> Result<()> {
    from(&window, OVERLAY)?;
    let InvokeBody::Raw(png) = request.body() else {
        return Err("无法读取标注图片。".into());
    };
    if png.len() > 66_000_000 {
        return Err("标注后的图片太大，请先裁剪。".into());
    }
    let png = png.clone();
    let settings = app
        .state::<Desktop>()
        .state
        .lock()
        .unwrap()
        .settings
        .capture
        .clone();
    tauri::async_runtime::spawn_blocking(move || {
        let image = decode_edited_png(&png)?;
        copy_image(image.clone())?;
        copy_feedback(&app, &settings);
        remember_shot(&app, &image.into_rgba8());
        Ok(())
    })
    .await
    .map_err(|_| "复制截图失败。")?
}

fn copy_feedback(app: &AppHandle, settings: &screenshot_settings::ScreenshotSettings) {
    if settings.sound {
        screenshot_settings::sound(app);
    }
    if settings.copy_feedback {
        let _ = app.emit_to("main", "screenshot-copied", ());
    }
}

#[tauri::command]
pub async fn recognize_screenshot(
    window: WebviewWindow,
    state: State<'_, Screenshots>,
) -> Result<String> {
    from(&window, OVERLAY)?;
    let picture = state.current()?;
    tauri::async_runtime::spawn_blocking(move || {
        crate::screenshot_ocr::recognize(&encode(&picture)?)
    })
    .await
    .map_err(|_| "识别截图时发生错误。")?
}

#[tauri::command]
pub fn copy_screenshot_text(window: WebviewWindow, text: String) -> Result<()> {
    from(&window, OVERLAY)?;
    crate::pins::copy(text)
}

#[tauri::command]
pub async fn pin_screenshot(window: WebviewWindow, app: AppHandle) -> Result<()> {
    use tauri::{WebviewUrl, WebviewWindowBuilder};
    from(&window, OVERLAY)?;
    let state = app.state::<Screenshots>();
    let image = state.current()?;
    let (width, height) = (f64::from(image.width()), f64::from(image.height()));
    let scale = (560.0 / width).min(520.0 / height).min(1.0);
    let label = format!("{FLOAT_PREFIX}{}", uuid::Uuid::new_v4());
    {
        let mut floats = state.floats.lock().unwrap();
        if floats.len() >= 8 {
            return Err("最多同时显示 8 张贴图，请先关闭一张。".into());
        }
        floats.insert(label.clone(), image.clone());
    }
    let built = WebviewWindowBuilder::new(&app, &label, WebviewUrl::App("index.html".into()))
        .title("ROC Dove · 截图贴图")
        .always_on_top(true)
        .skip_taskbar(true)
        .focused(false)
        .inner_size(
            (width * scale).max(220.0),
            (height * scale).max(100.0) + 36.0,
        )
        .min_inner_size(150.0, 90.0)
        .accept_first_mouse(true)
        .build();
    if built.is_err() {
        state.remove_float(&label);
        return Err("无法打开截图贴图。".into());
    }
    let _task = tauri::async_runtime::spawn_blocking(move || remember_shot(&app, &image));
    Ok(())
}

fn float_for(window: &WebviewWindow, state: &Screenshots) -> Result<Arc<RgbaImage>> {
    state
        .floats
        .lock()
        .unwrap()
        .get(window.label())
        .cloned()
        .ok_or_else(|| "图片已关闭。".into())
}

#[tauri::command]
pub async fn floating_screenshot(
    window: WebviewWindow,
    state: State<'_, Screenshots>,
) -> Result<String> {
    let picture = float_for(&window, &state)?;
    tauri::async_runtime::spawn_blocking(move || preview(&picture, 0).map(|data| data.url))
        .await
        .map_err(|_| "无法加载贴图。")?
}

#[tauri::command]
pub async fn copy_floating_screenshot(
    window: WebviewWindow,
    state: State<'_, Screenshots>,
) -> Result<()> {
    let picture = float_for(&window, &state)?;
    tauri::async_runtime::spawn_blocking(move || {
        copy_image(DynamicImage::ImageRgba8(picture.as_ref().clone()))
    })
    .await
    .map_err(|_| "复制贴图失败。")?
}

fn copy_image(image: DynamicImage) -> Result<()> {
    let image = RustImageData::from_dynamic_image(image);
    ClipboardContext::new()
        .and_then(|context| context.set_image(image))
        .map_err(|_| "无法写入剪贴板。".into())
}

pub(crate) fn commit_long(
    state: &Screenshots,
    picture: RgbaImage,
    frames: usize,
) -> Result<Preview> {
    let display = preview(&picture, frames)?;
    *state.session.lock().unwrap() = Session {
        image: Some(Arc::new(picture)),
        last_frame: None,
        frames,
    };
    Ok(display)
}

// Session-only. Do not write copies of screenshots to the user's disk.
#[derive(Serialize, Clone)]
pub struct Shot {
    id: uuid::Uuid,
    created: u64,
    width: u32,
    height: u32,
    thumbnail: String,
    #[serde(skip)]
    pixels: Arc<RgbaImage>,
}
fn remember_shot(app: &AppHandle, image: &RgbaImage) {
    let max = 64 * 1024 * 1024;
    if !app
        .state::<Desktop>()
        .state
        .lock()
        .unwrap()
        .settings
        .capture
        .history_enabled
    {
        return;
    }
    if image.len() > max {
        let _ = app.emit_to(
            "main",
            "shot-skipped",
            "截图已输出，单张超过 64 MiB，未加入历史。",
        );
        return;
    }
    let scale = (440.0 / image.width() as f64)
        .min(360.0 / image.height() as f64)
        .min(1.0);
    let thumb = imageops::thumbnail(
        image,
        ((image.width() as f64 * scale).round() as u32).max(1),
        ((image.height() as f64 * scale).round() as u32).max(1),
    );
    let Ok(thumbnail) = png_data_url(&thumb) else {
        return;
    };
    let shot = Shot {
        id: uuid::Uuid::new_v4(),
        created: crate::vault::now(),
        width: image.width(),
        height: image.height(),
        thumbnail,
        pixels: Arc::new(image.clone()),
    };
    let state = app.state::<Screenshots>();
    let mut list = state.history.lock().unwrap();
    if !app
        .state::<Desktop>()
        .state
        .lock()
        .unwrap()
        .settings
        .capture
        .history_enabled
    {
        return;
    }
    push_shot(&mut list, shot, max);
    drop(list);
    let _ = app.emit_to("main", "shot-history-changed", ());
}

fn push_shot(list: &mut Vec<Shot>, shot: Shot, max: usize) {
    list.insert(0, shot);
    list.truncate(12);
    while list.iter().map(|v| v.pixels.len()).sum::<usize>() > max {
        list.pop();
    }
}

#[tauri::command]
pub fn shot_history(window: WebviewWindow, state: State<'_, Screenshots>) -> Result<Vec<Shot>> {
    from(&window, "main")?;
    Ok(state.history.lock().unwrap().clone())
}

#[tauri::command]
pub async fn shot_history_action(
    window: WebviewWindow,
    app: AppHandle,
    id: Option<uuid::Uuid>,
    action: String,
) -> Result<Option<String>> {
    from(&window, "main")?;
    let image = {
        let state = app.state::<Screenshots>();
        let mut list = state.history.lock().unwrap();
        if action == "clear" {
            list.clear();
            return Ok(None);
        }
        let i = list
            .iter()
            .position(|s| Some(s.id) == id)
            .ok_or("该截图已不在记录中。")?;
        if action == "delete" {
            list.remove(i);
            return Ok(None);
        }
        list[i].pixels.clone()
    };
    tauri::async_runtime::spawn_blocking(move || match action.as_str() {
        "copy" => {
            copy_image(DynamicImage::ImageRgba8(image.as_ref().clone()))?;
            Ok(None)
        }
        "ocr" => crate::screenshot_ocr::recognize(&encode(&image)?).map(Some),
        "preview" => png_data_url(&image).map(Some),
        _ => Err("不支持的操作。".into()),
    })
    .await
    .map_err(|_| "无法访问截图。".to_string())?
}
