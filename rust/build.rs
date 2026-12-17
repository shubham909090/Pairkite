fn main() {
    if std::env::var("CARGO_CFG_TARGET_OS").unwrap() == "macos" {
        println!("cargo:rerun-if-changed=session.m");
        cc::Build::new()
            .file("session.m")
            .flag("-fobjc-arc")
            .compile("session");
    }
    tauri_build::build()
}
