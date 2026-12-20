use crate::{from, lock, vault::Result};
use serde::Serialize;
use std::future::{poll_fn, Future};
use std::task::Poll;
use std::{
    sync::{
        atomic::{AtomicBool, Ordering},
        Mutex,
    },
    time::Duration,
};
use tauri::{ipc::Channel, AppHandle, State, WebviewWindow};
use tauri_plugin_updater::{Error, Update, UpdaterExt};
use tokio::sync::oneshot;

#[derive(Default)]
pub struct Updates {
    running: AtomicBool,
    candidate: Mutex<Option<Update>>,
    cancel: Mutex<Option<(String, oneshot::Sender<()>)>>,
}

struct Operation<'a>(&'a AtomicBool);

impl Drop for Operation<'_> {
    fn drop(&mut self) {
        self.0.store(false, Ordering::Release);
    }
}

impl Updates {
    fn begin(&self) -> Result<Operation<'_>> {
        self.running
            .compare_exchange(false, true, Ordering::Acquire, Ordering::Relaxed)
            .map_err(|_| "更新正在进行，请稍候。".to_owned())?;
        Ok(Operation(&self.running))
    }
}

#[derive(Serialize)]
#[serde(tag = "state", rename_all = "snake_case")]
pub enum Check {
    Unconfigured,
    Current,
    Available {
        version: String,
        notes: Option<String>,
    },
}

#[derive(Serialize)]
#[serde(tag = "phase", rename_all = "snake_case")]
pub enum Progress {
    Downloading { received: u64, total: Option<u64> },
    Verifying,
    Installing,
}

fn error_message(error: Error, fallback: &str) -> String {
    match error {
        Error::Minisign(_)
        | Error::Base64(_)
        | Error::SignatureUtf8(_)
        | Error::MissingSignedVersion
        | Error::SignedVersionMismatch { .. } => "更新包未通过签名验证。请重新检查更新。".into(),
        Error::TargetNotFound(_) | Error::TargetsNotFound(_) => {
            "服务器暂未发布适用于此设备的更新包。".into()
        }
        Error::ReleaseNotFound => "发布源尚无可用版本，或暂时无法访问。".into(),
        Error::InsecureTransportProtocol => "更新源或下载地址必须使用 HTTPS。".into(),
        Error::PreviousAppNotRestored(path) => {
            format!("安装失败，旧版应用已保存在 {}。", path.display())
        }
        _ => fallback.into(),
    }
}

#[tauri::command]
pub async fn check_app_update(
    window: WebviewWindow,
    app: AppHandle,
    updates: State<'_, Updates>,
) -> Result<Check> {
    from(&window, "main")?;
    let _operation = updates.begin()?;
    *updates.candidate.lock().unwrap() = None;

    let Some(config) = app.config().plugins.0.get("updater") else {
        return Ok(Check::Unconfigured);
    };
    if !config["endpoints"]
        .as_array()
        .is_some_and(|urls| !urls.is_empty())
        || !config["pubkey"]
            .as_str()
            .is_some_and(|key| !key.trim().is_empty())
    {
        return Ok(Check::Unconfigured);
    }
    // Never accept a package whose signed version is missing or differs from the feed.
    if config["requireSignedVersion"] != true {
        return Err("更新签名配置不完整。".into());
    }
    let update = app
        .updater_builder()
        .timeout(Duration::from_secs(20))
        .build()
        .map_err(|error| error_message(error, "无法读取更新配置。"))?
        .check()
        .await
        .map_err(|error| error_message(error, "无法检查更新。请检查网络后重试。"))?;
    let Some(mut update) = update else {
        return Ok(Check::Current);
    };
    if update.download_url.scheme() != "https" {
        return Err("更新下载地址必须使用 HTTPS。".into());
    }
    update.timeout = Some(Duration::from_secs(900));
    let check = Check::Available {
        version: update.version.clone(),
        notes: update
            .body
            .as_ref()
            .map(|notes| notes.chars().take(8_000).collect()),
    };
    *updates.candidate.lock().unwrap() = Some(update);
    Ok(check)
}

const CANCELLED: &str = "下载已取消";

impl Updates {
    fn cancel_download(&self, request: &str) {
        let mut active = self.cancel.lock().unwrap();
        if active.as_ref().is_some_and(|(id, _)| id == request) {
            if let Some((_, signal)) = active.take() {
                let _ = signal.send(());
            }
        }
    }

    async fn download<T>(
        &self,
        request: String,
        job: impl Future<Output = T>,
        limit: Duration,
    ) -> Result<T> {
        let (tx, mut rx) = oneshot::channel();
        *self.cancel.lock().unwrap() = Some((request, tx));
        let mut job = std::pin::pin!(job);
        // Dropping the pending HTTP future also stops a connection waiting for its first byte.
        let result = tokio::time::timeout(
            limit,
            poll_fn(|cx| {
                if std::pin::Pin::new(&mut rx).poll(cx).is_ready() {
                    return Poll::Ready(None);
                }
                job.as_mut().poll(cx).map(Some)
            }),
        )
        .await;
        if self.cancel.lock().unwrap().take().is_none() {
            return Err(CANCELLED.into());
        }
        result
            .map_err(|_| "下载超过 3 分钟，请检查连接后重试。".to_string())?
            .ok_or_else(|| CANCELLED.into())
    }
}

#[tauri::command]
pub fn cancel_app_update(
    window: WebviewWindow,
    updates: State<'_, Updates>,
    request: String,
) -> Result<()> {
    from(&window, "main")?;
    updates.cancel_download(&request);
    Ok(())
}

#[tauri::command]
pub async fn install_app_update(
    window: WebviewWindow,
    app: AppHandle,
    updates: State<'_, Updates>,
    version: String,
    request: String,
    progress: Channel<Progress>,
) -> Result<()> {
    from(&window, "main")?;
    let _operation = updates.begin()?;
    let candidate = updates
        .candidate
        .lock()
        .unwrap()
        .clone()
        .filter(|update| update.version == version)
        .ok_or("更新信息已失效，请重新检查。")?;

    let mut received = 0u64;
    let bytes = updates
        .download(
            request,
            async {
                let _ = progress.send(Progress::Downloading {
                    received,
                    total: None,
                });
                candidate
                    .download(
                        |chunk, total| {
                            received = received.saturating_add(chunk as u64);
                            let _ = progress.send(Progress::Downloading { received, total });
                        },
                        || {
                            let _ = progress.send(Progress::Verifying);
                        },
                    )
                    .await
            },
            Duration::from_secs(180),
        )
        .await?
        .map_err(|error| error_message(error, "下载更新失败，请重试。"))?;

    let _ = progress.send(Progress::Installing);
    lock(&app)?;
    tauri::async_runtime::spawn_blocking(move || candidate.install(bytes))
        .await
        .map_err(|_| "安装更新失败，请重试。".to_owned())?
        .map_err(|error| error_message(error, "无法安装更新。请检查应用目录权限后重试。"))?;
    app.restart()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cancellation_and_timeout_do_not_install_or_poison_retries() {
        tauri::async_runtime::block_on(async {
            let state = Updates::default();
            let job = async {
                state.cancel_download("stale");
                assert!(state.cancel.lock().unwrap().is_some());
                state.cancel_download("active");
                std::future::pending::<()>().await
            };
            assert_eq!(
                state
                    .download("active".into(), job, Duration::from_secs(1))
                    .await
                    .unwrap_err(),
                CANCELLED
            );
            assert!(state
                .download(
                    "timeout".into(),
                    std::future::pending::<()>(),
                    Duration::from_millis(1)
                )
                .await
                .unwrap_err()
                .contains("超过"));
            assert_eq!(
                state
                    .download("retry".into(), async { 42 }, Duration::from_secs(1))
                    .await
                    .unwrap(),
                42
            );
        });
    }

    #[test]
    fn rejects_concurrent_operations_and_releases_the_slot_on_drop() {
        let updates = Updates::default();
        let operation = updates.begin().unwrap();
        assert!(updates.begin().is_err());
        drop(operation);
        assert!(updates.begin().is_ok());
    }

    #[test]
    fn distinguishes_signed_version_failures_from_network_errors() {
        assert!(error_message(Error::MissingSignedVersion, "").contains("签名"));
        assert!(error_message(Error::Network("test".into()), "网络失败").contains("网络"));
        assert!(error_message(Error::ReleaseNotFound, "").contains("尚无可用版本"));
    }
}
