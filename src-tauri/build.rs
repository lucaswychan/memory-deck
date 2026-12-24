use std::fs;
use std::path::Path;

fn main() {
    println!("cargo:rerun-if-changed=assets/mobile.html");
    let mobile_html = Path::new("assets/mobile.html");
    if !mobile_html.is_file() {
        if let Some(parent) = mobile_html.parent() {
            let _ = fs::create_dir_all(parent);
        }
        let _ = fs::write(
            mobile_html,
            "<!doctype html><html><body><p>Run <code>npm run build:mobile</code> to build the MemoryDeck Mobile PWA bundle.</p></body></html>",
        );
    }

    #[cfg(feature = "tauri-app")]
    tauri_build::build();
}
