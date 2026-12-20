use super::*;
use serde::Deserialize;
use std::{fs, path::Path};
const LIMIT: usize = 64 * 1024 * 1024;
#[derive(Serialize, Deserialize)]
struct Entry {
    id: uuid::Uuid,
    created: u64,
    favorite: bool,
}

fn keep(created: u64, days: u32, now: u64) -> bool {
    matches!(days, 1 | 7 | 30) && created <= now && now - created < (days as u64) * 86400
}

fn sync(dir: &Path, items: &[Shot], days: u32) -> Result<()> {
    if days == 0 && !dir.exists() {
        return Ok(());
    }
    let mut index = Vec::new();
    if days > 0 {
        for s in items {
            let file = dir.join(format!("{}.png", s.id));
            if !file.exists() {
                crate::vault::write_atomic(&file, &encode(&s.pixels)?, true)?;
            }
            index.push(Entry {
                id: s.id,
                created: s.created,
                favorite: s.favorite,
            });
        }
    }
    let entries = dir.join("shots.json");
    if index.is_empty() {
        if entries.exists() {
            fs::remove_file(entries).map_err(|_| "无法清理历史索引")?;
        }
    } else {
        crate::vault::write_atomic(
            &entries,
            &serde_json::to_vec(&index).map_err(|_| "无法保存历史")?,
            false,
        )?;
    }
    if dir.exists() {
        for entry in fs::read_dir(dir).map_err(|_| "无法读取历史目录")?.flatten() {
            let path = entry.path();
            if path.extension().and_then(|s| s.to_str()) != Some("png") {
                continue;
            }
            let Some(id) = path
                .file_stem()
                .and_then(|v| v.to_str())
                .and_then(|s| s.parse::<uuid::Uuid>().ok())
            else {
                continue;
            };
            if !index.iter().any(|s| s.id == id) {
                fs::remove_file(path).map_err(|_| "无法移除本机历史图片")?;
            }
        }
    }
    Ok(())
}
fn restore(dir: &Path, days: u32, now: u64) -> Vec<Shot> {
    let mut items = Vec::new();
    if days == 0 {
        return items;
    }
    let Some(entries) = fs::read(dir.join("shots.json"))
        .ok()
        .and_then(|data| serde_json::from_slice::<Vec<Entry>>(&data).ok())
    else {
        return items;
    };
    let mut remaining = LIMIT;
    for s in entries.into_iter().take(12) {
        if !keep(s.created, days, now) {
            continue;
        }
        let path = dir.join(format!("{}.png", s.id));
        if !fs::symlink_metadata(&path).is_ok_and(|m| m.is_file() && m.len() < 70_000_000) {
            continue;
        }
        let Some(image) = fs::read(path)
            .ok()
            .and_then(|bytes| decode_edited_png(&bytes).ok())
        else {
            continue;
        };
        let pixels = image.into_rgba8();
        if pixels.len() > remaining {
            continue;
        }
        remaining -= pixels.len();
        let Ok(thumbnail) = thumbnail(&pixels) else {
            continue;
        };
        items.push(Shot {
            id: s.id,
            created: s.created,
            favorite: s.favorite,
            width: pixels.width(),
            height: pixels.height(),
            thumbnail,
            pixels: Arc::new(pixels),
        });
    }
    items
}
pub(super) fn save(app: &AppHandle, list: &[Shot]) -> Result<()> {
    let desktop = app.state::<Desktop>();
    let settings = desktop.state.lock().unwrap().settings.capture.clone();
    sync(
        &desktop.data.join("shot-history-v1"),
        list,
        if settings.history_enabled {
            settings.retain_days
        } else {
            0
        },
    )
}
pub fn maintain(app: &AppHandle, startup: bool, force: bool) {
    let state = app.state::<Screenshots>();
    let mut list = state.history.lock().unwrap();
    let desktop = app.state::<Desktop>();
    let settings = desktop.state.lock().unwrap().settings.capture.clone();
    let days = if settings.history_enabled {
        settings.retain_days
    } else {
        0
    };
    let before = list.len();
    let now = crate::vault::now();
    if startup {
        *list = restore(&desktop.data.join("shot-history-v1"), days, now);
    }
    if days > 0 {
        list.retain(|s| keep(s.created, days, now))
    }
    if !settings.history_enabled {
        list.clear()
    }
    if startup || force || before != list.len() {
        state.undo.lock().unwrap().clear();
        if save(app, &list).is_err() {
            let _ = app.emit_to(
                "main",
                "shot-skipped",
                "本机历史同步失败，请检查目录权限和剩余空间。",
            );
        }
        drop(list);
        let _ = app.emit_to("main", "shot-history-changed", ());
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn local_history_respects_expiry_and_clear() {
        let dir = tempfile::tempdir().unwrap();
        let shot = Shot {
            id: uuid::Uuid::new_v4(),
            created: 100,
            width: 3,
            height: 4,
            thumbnail: String::new(),
            favorite: true,
            pixels: Arc::new(RgbaImage::new(3, 4)),
        };
        let path = dir.path();
        sync(path, &[shot], 1).unwrap();
        let rows = restore(path, 1, 101);
        assert_eq!(rows.len(), 1);
        assert!(rows[0].favorite);
        assert_eq!(rows[0].pixels.dimensions(), (3, 4));
        assert!(restore(path, 1, 86500).is_empty());
        sync(path, &rows, 0).unwrap();
        assert_eq!(fs::read_dir(path).unwrap().count(), 0);
    }
}
