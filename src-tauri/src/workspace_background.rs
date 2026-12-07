use crate::{from, vault, Desktop};
use base64::{engine::general_purpose::STANDARD, Engine};
use image::{DynamicImage, ImageDecoder, ImageFormat, ImageReader, Limits};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{
    fs::{self, File},
    io::{Cursor, Read},
    path::Path,
};
use tauri::{AppHandle, Manager, State, WebviewWindow};
use tauri_plugin_dialog::DialogExt;
use uuid::Uuid;
use vault::Result;

const MAX_UPLOAD_BYTES: u64 = 10 * 1024 * 1024;
const MAX_STORED_BYTES: u64 = 24 * 1024 * 1024;
const FILE: &str = "workspace-background.json";

#[derive(Serialize, Deserialize)]
pub struct Metadata {
    pub id: Uuid,
    pub name: String,
}

#[derive(Serialize, Deserialize)]
pub struct Background {
    pub meta: Metadata,
    data: String,
}

fn read_limited(path: &Path, max: u64) -> std::io::Result<Vec<u8>> {
    if !fs::metadata(path)?.is_file() {
        return Err(std::io::Error::other("not a regular file"));
    }
    let mut bytes = Vec::new();
    File::open(path)?.take(max + 1).read_to_end(&mut bytes)?;
    if bytes.len() as u64 > max {
        return Err(std::io::Error::new(
            std::io::ErrorKind::InvalidData,
            "file too large",
        ));
    }
    Ok(bytes)
}

impl Background {
    pub fn load(data_dir: &Path) -> Option<Self> {
        let stored = read_limited(&data_dir.join(FILE), MAX_STORED_BYTES).ok()?;
        serde_json::from_slice(&stored).ok()
    }
}

fn process(path: &Path) -> Result<Background> {
    let bytes = read_limited(path, MAX_UPLOAD_BYTES).map_err(|error| {
        if error.kind() == std::io::ErrorKind::InvalidData {
            "背景图最大支持 10 MB。"
        } else {
            "无法读取选中的图片。"
        }
    })?;
    let format = image::guess_format(&bytes).map_err(|_| "请选择 JPG、PNG 或 WebP 图片。")?;
    if !matches!(
        format,
        ImageFormat::Jpeg | ImageFormat::Png | ImageFormat::WebP
    ) {
        return Err("请选择 JPG、PNG 或 WebP 图片。".into());
    }
    let mut limits = Limits::default();
    limits.max_image_width = Some(8192);
    limits.max_image_height = Some(8192);
    limits.max_alloc = Some(128 * 1024 * 1024);
    let mut reader = ImageReader::with_format(Cursor::new(bytes), format);
    reader.limits(limits);
    let mut decoder = reader.into_decoder().map_err(|_| "图片损坏或尺寸过大。")?;
    let (width, height) = decoder.dimensions();
    if u64::from(width) * u64::from(height) > 32_000_000 {
        return Err("背景图最大支持 3200 万像素。".into());
    }
    let orientation = decoder.orientation().map_err(|_| "无法读取图片方向。")?;
    let mut image = DynamicImage::from_decoder(decoder).map_err(|_| "无法解码图片。")?;
    image.apply_orientation(orientation);
    let mut output = Cursor::new(Vec::new());
    DynamicImage::ImageRgba8(image.thumbnail(1920, 1920).to_rgba8())
        .write_to(&mut output, ImageFormat::WebP)
        .map_err(|_| "无法保存背景图。")?;
    Ok(Background {
        meta: Metadata {
            id: Uuid::new_v4(),
            name: path
                .file_name()
                .unwrap_or_default()
                .to_string_lossy()
                .into_owned(),
        },
        data: STANDARD.encode(output.into_inner()),
    })
}

#[tauri::command]
pub async fn choose_workspace_background(
    window: WebviewWindow,
    app: AppHandle,
) -> Result<Option<Value>> {
    from(&window, "main")?;
    let selected = app
        .dialog()
        .file()
        .set_parent(&window)
        .set_title("选择 ROC Dove 背景图")
        .add_filter("背景图片", &["jpg", "jpeg", "png", "webp"])
        .blocking_pick_file();
    let Some(selected) = selected else {
        return Ok(None);
    };
    let path = selected.into_path().map_err(|_| "无法访问选中的图片。")?;
    tauri::async_runtime::spawn_blocking(move || {
        let background = process(&path)?;
        let bytes = serde_json::to_vec(&background).map_err(|_| "无法保存背景图。")?;
        let desktop = app.state::<Desktop>();
        let mut inner = desktop.state.lock().unwrap();
        vault::write_atomic(&desktop.data.join(FILE), &bytes, false)?;
        inner.background = Some(background);
        Ok(Some(desktop.view(&inner)))
    })
    .await
    .map_err(|_| "无法处理选中的图片。".to_owned())?
}

#[tauri::command]
pub fn get_workspace_background(
    window: WebviewWindow,
    desktop: State<Desktop>,
    id: Uuid,
) -> Result<Option<String>> {
    from(&window, "main")?;
    let inner = desktop.state.lock().unwrap();
    Ok(inner
        .background
        .as_ref()
        .filter(|item| item.meta.id == id)
        .map(|item| format!("data:image/webp;base64,{}", item.data)))
}

#[tauri::command]
pub fn clear_workspace_background(window: WebviewWindow, desktop: State<Desktop>) -> Result<Value> {
    from(&window, "main")?;
    let mut inner = desktop.state.lock().unwrap();
    match fs::remove_file(desktop.data.join(FILE)) {
        Ok(()) => {}
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
        Err(_) => return Err("无法清除背景图。".into()),
    }
    inner.background = None;
    Ok(desktop.view(&inner))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn copies_and_scales_a_valid_image_independently_of_the_original() {
        let dir = tempfile::tempdir().unwrap();
        let source = dir.path().join("示例.png");
        DynamicImage::new_rgba8(2200, 20).save(&source).unwrap();
        let background = process(&source).unwrap();
        assert_eq!(background.meta.name, "示例.png");
        assert_eq!(
            image::load_from_memory(&STANDARD.decode(&background.data).unwrap())
                .unwrap()
                .width(),
            1920
        );
        vault::write_atomic(
            &dir.path().join(FILE),
            &serde_json::to_vec(&background).unwrap(),
            false,
        )
        .unwrap();
        fs::remove_file(source).unwrap();
        assert_eq!(
            Background::load(dir.path()).unwrap().meta.id,
            background.meta.id
        );
    }

    #[test]
    fn invalid_and_oversized_inputs_are_rejected() {
        let dir = tempfile::tempdir().unwrap();
        let source = dir.path().join("photo.png");
        fs::write(&source, b"<svg xmlns='http://www.w3.org/2000/svg'/>").unwrap();
        assert!(process(&source).is_err());
        let file = fs::File::options().write(true).open(&source).unwrap();
        file.set_len(MAX_UPLOAD_BYTES + 1).unwrap();
        assert!(process(&source).err().unwrap().contains("10 MB"));
    }
}
