fn main() {
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("macos") {
        println!("cargo:rerun-if-changed=permissions.m");
        println!("cargo:rerun-if-changed=capture_hud.m");
        cc::Build::new()
            .file("permissions.m")
            .file("capture_hud.m")
            .flag("-fobjc-arc")
            .flag("-fblocks")
            .compile("roc_permissions");
        for framework in [
            "AppKit",
            "ApplicationServices",
            "UserNotifications",
            "QuartzCore",
        ] {
            println!("cargo:rustc-link-lib=framework={framework}");
        }
    }
    tauri_build::build()
}
