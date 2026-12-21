use super::*;
use std::time::{Duration, Instant};
use uuid::Uuid;

pub(super) struct Deletion {
    token: Uuid,
    until: Instant,
    removed: Vec<(usize, Shot)>,
}

const UNDO_TTL: Duration = Duration::from_secs(8);

fn remember(stack: &mut Vec<Deletion>, removed: Vec<(usize, Shot)>) -> Uuid {
    let token = Uuid::new_v4();
    stack.push(Deletion {
        token,
        until: Instant::now() + UNDO_TTL,
        removed,
    });
    while stack.len() > 5
        || stack
            .iter()
            .flat_map(|item| &item.removed)
            .map(|(_, s)| s.pixels.len())
            .sum::<usize>()
            > 64 * 1024 * 1024
    {
        stack.remove(0);
    }
    token
}

fn pending(stack: &[Deletion]) -> Option<(Uuid, usize, u64)> {
    let last = stack.last()?;
    Some((
        last.token,
        stack.len(),
        last.until
            .saturating_duration_since(Instant::now())
            .as_millis() as u64,
    ))
}

fn restore(list: &mut Vec<Shot>, removed: &[(usize, Shot)]) -> Result<()> {
    let bytes = list
        .iter()
        .chain(removed.iter().map(|(_, s)| s))
        .map(|s| s.pixels.len())
        .sum::<usize>();
    if list.len() + removed.len() > 12 || bytes > 64 * 1024 * 1024 {
        return Err("新截图占用了历史空间，无法恢复。".into());
    }
    for (index, shot) in removed {
        list.insert((*index).min(list.len()), shot.clone());
    }
    list.sort_by_key(|s| (!s.favorite, std::cmp::Reverse(s.created)));
    Ok(())
}

#[tauri::command]
pub async fn edit_history(
    window: WebviewWindow,
    app: AppHandle,
    action: String,
    ids: Vec<Uuid>,
) -> Result<Option<(Uuid, usize, u64)>> {
    from(&window, "main")?;
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<Screenshots>();
        let mut list = state.history.lock().unwrap();
        let mut proposed = list.clone();
        let mut undo = state.undo.lock().unwrap();
        undo.retain(|item| item.until > Instant::now());
        if action == "undo" {
            let item = undo
                .last()
                .filter(|u| u.until > Instant::now() && ids.as_slice() == [u.token])
                .ok_or("撤销时间已过。")?;
            restore(&mut proposed, &item.removed)?;
            store::save(&app, &proposed)?;
            *list = proposed;
            undo.pop();
            return Ok(pending(&undo));
        }
        let removed: Vec<_> = list
            .iter()
            .enumerate()
            .filter(|(_, s)| ids.contains(&s.id))
            .map(|(i, s)| (i, s.clone()))
            .collect();
        if removed.is_empty() || removed.len() != ids.len() {
            return Err("截图记录有变化，请重新选择。".into());
        }
        match action.as_str() {
            "delete" => proposed.retain(|s| !ids.contains(&s.id)),
            "favorite" | "unfavorite" => {
                for s in &mut proposed {
                    if ids.contains(&s.id) {
                        s.favorite = action == "favorite";
                    }
                }
                proposed.sort_by_key(|s| (!s.favorite, std::cmp::Reverse(s.created)));
            }
            _ => return Err("未知操作".into()),
        }
        store::save(&app, &proposed)?;
        *list = proposed;
        if action != "delete" {
            return Ok(None);
        }
        remember(&mut undo, removed);
        let handle = app.clone();
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(UNDO_TTL).await;
            handle
                .state::<Screenshots>()
                .undo
                .lock()
                .unwrap()
                .retain(|u| u.until > Instant::now());
        });
        Ok(pending(&undo))
    })
    .await
    .map_err(|_| "无法更新截图历史。".to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    fn shot() -> Shot {
        Shot {
            id: Uuid::new_v4(),
            created: 1,
            width: 1,
            height: 1,
            favorite: false,
            thumbnail: String::new(),
            pixels: Arc::new(RgbaImage::new(1, 1)),
        }
    }
    #[test]
    fn undo_is_bounded_and_returns_previous_token_after_pop() {
        let mut stack = vec![];
        let tokens: Vec<_> = (0..7)
            .map(|_| remember(&mut stack, vec![(0, shot())]))
            .collect();
        assert_eq!(stack.len(), 5);
        assert_eq!(stack[0].token, tokens[2]);
        for i in (2..7).rev() {
            let (token, count, ttl) = pending(&stack).unwrap();
            assert_eq!(token, tokens[i]);
            assert_eq!(count, i - 1);
            assert!(ttl <= 8000);
            stack.pop();
        }
        assert!(pending(&stack).is_none());
    }

    #[test]
    fn restores_multiple_positions_without_evicting_new_shots() {
        let removed = vec![(0, shot()), (2, shot())];
        let mut list = vec![shot()];
        restore(&mut list, &removed).unwrap();
        assert_eq!(list[0].id, removed[0].1.id);
        assert_eq!(list[2].id, removed[1].1.id);
        let mut full: Vec<_> = (0..12).map(|_| shot()).collect();
        assert!(restore(&mut full, &removed).is_err());
        assert_eq!(full.len(), 12);
    }
}

fn transformed(image: &RgbaImage, turns: u8, percent: u32) -> Result<RgbaImage> {
    if turns > 3 || !(10..=200).contains(&percent) {
        return Err("无效的旋转角度或缩放比例。".into());
    }
    let scaled = |n: u32| ((n * percent + 50) / 100).max(1);
    let (w, h) = (scaled(image.width()), scaled(image.height()));
    if u64::from(w) * u64::from(h) > MAX_PIXELS {
        return Err("图片过大，请降低缩放比例。".into());
    }
    let resized;
    let source = if percent == 100 {
        image
    } else {
        resized = imageops::resize(image, w, h, imageops::FilterType::Lanczos3);
        &resized
    };
    Ok(match turns {
        1 => imageops::rotate90(source),
        2 => imageops::rotate180(source),
        3 => imageops::rotate270(source),
        _ => source.clone(),
    })
}

#[tauri::command]
pub async fn transform_shot(
    window: WebviewWindow,
    app: AppHandle,
    id: Uuid,
    turns: u8,
    percent: u32,
    pin: bool,
) -> Result<()> {
    from(&window, "main")?;
    let image = app
        .state::<Screenshots>()
        .history
        .lock()
        .unwrap()
        .iter()
        .find(|s| s.id == id)
        .ok_or("截图已移除。")?
        .pixels
        .clone();
    let picture = tauri::async_runtime::spawn_blocking(move || transformed(&image, turns, percent))
        .await
        .map_err(|_| "无法处理图片")??;
    if pin {
        pin_image(app, Arc::new(picture), false)
    } else {
        copy_image(DynamicImage::ImageRgba8(picture))
    }
}

#[test]
fn rotated_output_keeps_original_dimensions() {
    let image = RgbaImage::new(100, 40);
    assert_eq!(transformed(&image, 1, 50).unwrap().dimensions(), (20, 50));
    assert_eq!(image.dimensions(), (100, 40));
    assert!(transformed(&image, 0, 0).is_err());
}

#[tauri::command]
pub async fn output_composition(
    window: WebviewWindow,
    app: AppHandle,
    request: Request<'_>,
) -> Result<bool> {
    from(&window, "main")?;
    let action = request
        .headers()
        .get("x-output")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .to_owned();
    let InvokeBody::Raw(data) = request.body() else {
        return Err("未收到 PNG 图片。".into());
    };
    if data.len() > 70_000_000 {
        return Err("图片过大，请降低输出比例。".into());
    }
    let png = data.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let picture = decode_edited_png(&png)?;
        match action.as_str() {
            "copy" => copy_image(picture)?,
            "pin" => pin_image(app, Arc::new(picture.into_rgba8()), false)?,
            "save" => {
                let Some(file) = app
                    .dialog()
                    .file()
                    .set_parent(&window)
                    .add_filter("PNG", &["png"])
                    .set_file_name(format!("ROC-Dove-{}.png", crate::vault::now()))
                    .blocking_save_file()
                else {
                    return Ok(false);
                };
                let path = file.into_path().map_err(|_| "无法访问保存位置。")?;
                crate::vault::write_atomic(&path, &png, false)?;
            }
            _ => return Err("不支持的输出方式。".into()),
        }
        Ok(true)
    })
    .await
    .map_err(|_| "图片处理失败。".to_string())?
}
