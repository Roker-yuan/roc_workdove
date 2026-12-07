# ROC Dove

ROC Dove 原名 WorkDove，升级后继续使用既有的本机数据和更新源。

ROC Dove 是桌面置顶便笺和本地账号保险库。桌面端使用 Tauri 2、Rust、React、TypeScript 与 Vite，浏览器通信助手使用 Go。技术选型与界面方向参考 [Cockpit Tools](https://github.com/max180123/cockpit-tools/tree/main)，界面与实现由 ROC Dove 独立编写。

## 安装与使用

- **macOS**：Apple 芯片使用 ARM64 DMG，Intel 芯片使用 x64 DMG。打开磁盘映像，把 ROC Dove 拖到「应用程序」。
- **Windows**：按处理器架构选择 x64 或 ARM64 安装器。若系统尚未安装 WebView2，安装过程会获取它。
- **置顶文本**：复制内容，按 `Alt + Shift + V`（Mac 上是 `Option + Shift + V`），也可从主窗口或系统托盘置顶。拖动便笺标题栏可移动位置。点击某一项即可复制该项，也可以复制原文。点击便笺时，当前应用继续保有焦点。自动置顶默认关闭，退出应用后便笺清除。
- **账号保险库**：首次使用时创建主密码。可按空间保存、搜索、筛选和移动账号。受保护空间需再次验证主密码，并从 Chrome 候选中排除。账号支持完整登录网址、备注、强密码生成和最近 10 条历史密码。删除的记录可在 30 天内从回收站恢复。复制登录信息后，ROC Dove 会在 默认 30 秒后清除自己写入的剪贴板内容。关闭主窗口或 10 分钟未使用保险库时会锁定。请妥善保管主密码，忘记后无法恢复保险库。
- **Chrome 填充**：在客户端「设置 → 浏览器连接」里启用 Chrome 连接。打开 `chrome://extensions`，开启「开发者模式」，点击「加载已解压的扩展程序」，选择客户端「打开扩展文件夹」所显示的目录。解锁后访问已保存的 HTTPS 登录页，聚焦用户名或密码框，再点选账号。首次安装扩展后刷新已打开的页面。

扩展按协议、域名和端口匹配，子域名可分别保存。当前覆盖普通顶层 HTTPS 登录表单，登录由用户提交。账号数据使用 scrypt 派生密钥，再用 AES-256-GCM 加密。Chrome Native Messaging 通过经过双向认证的本机回环连接访问已解锁的账号。两个平台的保险库各自保存在本机。

置顶便笺页可查看本次运行中最近 30 条置顶内容，支持再次置顶和复制原文或单个字段。便笺收藏需填写标题，加密保存于账号保险库。浮窗的「收藏」页只显示标题，并可复制对应原文。

用全局快捷键或 ROC Dove 菜单栏／托盘的「桌面截图」打开覆盖层。默认快捷键在 macOS 为 `Option + Shift + S`，在 Windows 为 `Alt + Shift + S`。拖动框选区域，在选区旁标注、复制、保存或贴图。也可选择一个或多个窗口，或读取剪贴板图片。Mac 首次截取桌面时需允许 ROC Dove 的屏幕录制权限。

框选滚动内容并点击「滚动截图」后，覆盖层会隐藏，让原应用接收滚动操作。向下缓慢滚动，再按截图快捷键或在托盘中选择「结束滚动截图」，即可回到覆盖层编辑长图。

左侧「截图」是偏好设置，可修改快捷键、文件名前缀、保存目录、PNG／JPG 格式及完成反馈。文字识别在本机执行，Windows 使用系统已安装的 OCR 语言。

在保险库空间栏底部打开「导入导出」，可按记录导出 ROC Dove JSON 文件。加密导出生成单独的密钥，下次导入时需要输入。明文文件可直接读取密码和历史密码。导入可追加到现有空间或创建新空间。

从原 WorkDove 0.1.x 升级时，现有账号会出现在「公共」空间。新版首次保存记录或空间时会更新保险库格式。

## 设置

左侧底部的「设置」提供工作区背景、自动锁定时间、登录信息剪贴板清理、Chrome 本机连接和版本信息。数据管理可更换备份目录并手动保存加密保险库。尚未创建保险库的设备可用备份的主密码恢复。

## 构建

需要 Node.js 22.12+（建议 24）、近期稳定版 Rust 和 Go。macOS 需要 Xcode Command Line Tools，Windows 需要 MSVC C++ 构建工具与 WebView2。

```sh
npm ci
npm test
npm start
```

在 macOS 上运行 `npm run dist:mac` 生成 DMG，在 Windows 上运行 `npm run dist:win` 生成 NSIS 安装器。可以传入 `-- --target <Rust target>` 构建另一架构。产物位于 `src-tauri/target/` 下对应的 `release/bundle/`。GitHub Actions 的「Build desktop installers」支持手动构建普通安装包，可从运行记录的 Artifacts 下载。

### 软件更新

ROC Dove 启动时会在后台检查更新。发现新版本后会显示版本说明，可选择立即更新、取消或跳过此版本。跳过的版本仍可通过「设置 → 关于」手动检查和安装。客户端会按操作系统与架构选择安装包，校验签名及其绑定的版本后再安装。

应用配置已包含 ROC Dove 的更新公钥。启用自动签名发布时，将仓库变量 `WORKDOVE_CI_RELEASE` 设为 `true`，并在 GitHub 仓库 Secrets 中配置对应的 `TAURI_SIGNING_PRIVATE_KEY` 和 `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`。私钥及密码须单独备份，已安装客户端后续依靠同一公钥验证更新。需要为单独分发渠道使用不同密钥时，可在该渠道的首次打包前通过仓库变量 `WORKDOVE_UPDATE_PUBKEY` 指定其公钥。

启用后，推送与应用版本一致的稳定标签（例如 `v0.2.8`），工作流先生成四个平台安装包及签名，再统一发布 GitHub Release 和 `latest.json`。默认发布源为该仓库的公开 Release。若通过独立 HTTPS 服务分发，使用仓库变量 `WORKDOVE_UPDATE_URL` 指定清单地址，并将发布产物同步到该服务。手动本地构建可以用同名环境变量和 `WORKDOVE_UPDATE_PUBKEY` 运行 `node Scripts/updater-release.cjs config src-tauri/updater.release.json`，再向 Tauri 构建传入 `--config src-tauri/updater.release.json` 和签名环境变量。

打标签前，在 `release-notes/` 创建与标签同名的 Markdown 文件，例如 `release-notes/v0.3.2.md`。逐条写清用户会看到的新增功能、行为变化和修复，涉及特定平台或升级后需要操作时请注明。应用内更新弹窗和 GitHub Release 使用同一份说明。缺少有效说明时，发布流程会停止。

采用本机签名发布时，可用 `stage <Rust target> <产物目录>` 和 `collect <所有平台产物的父目录> <发布目录>` 归集安装包、签名和清单，再作为同一个 GitHub Release 发布。

旧版本需先用新版安装包升级一次，才能使用应用内更新。首个 GitHub Release 发布前，手动检查会提示发布源尚无可用版本。Tauri 更新签名与 macOS 公证和 Windows 代码签名是独立的发布配置。

本地文件是试用构建。公开分发前需配置 Apple Developer ID 签名及公证、Windows Authenticode 签名，以及 Chrome 扩展的发布渠道。
