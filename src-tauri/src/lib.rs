mod pty;

use std::{fs, path::PathBuf, process::Command};

fn config_file() -> Result<PathBuf, String> {
    // Lets a second instance (or a test run) use its own settings.
    if let Some(path) = std::env::var_os("PANE_CONFIG") {
        return Ok(PathBuf::from(path));
    }
    let home = dirs::home_dir().ok_or("no home directory")?;
    Ok(home.join(".config").join("pane-in-the-os").join("config.json"))
}

#[tauri::command]
fn config_path() -> Result<String, String> {
    Ok(config_file()?.to_string_lossy().into_owned())
}

#[tauri::command]
fn config_read() -> Result<Option<String>, String> {
    match fs::read_to_string(config_file()?) {
        Ok(s) => Ok(Some(s)),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e.to_string()),
    }
}

#[tauri::command]
fn config_write(contents: String) -> Result<(), String> {
    let path = config_file()?;
    if let Some(dir) = path.parent() {
        fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }
    // Write to a sibling file first so a crash never leaves a half-written config.
    let tmp = path.with_extension("json.tmp");
    fs::write(&tmp, contents).map_err(|e| e.to_string())?;
    fs::rename(&tmp, &path).map_err(|e| e.to_string())
}

fn open_with_system(target: &str) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    let mut cmd = Command::new("open");
    #[cfg(target_os = "linux")]
    let mut cmd = Command::new("xdg-open");
    #[cfg(windows)]
    let mut cmd = {
        let mut c = Command::new("cmd");
        c.args(["/C", "start", ""]);
        c
    };
    cmd.arg(target).spawn().map(|_| ()).map_err(|e| e.to_string())
}

#[tauri::command]
fn config_open() -> Result<(), String> {
    open_with_system(&config_file()?.to_string_lossy())
}

/// The user's home folder, so the UI can show paths under it as `~`.
#[tauri::command]
fn home_dir() -> Option<String> {
    dirs::home_dir().map(|p| p.to_string_lossy().into_owned())
}

/// Opens a link clicked in the terminal. Web and mail links go to their
/// default app. File links are only revealed in the file manager, never run,
/// since terminal output can come from anywhere.
#[tauri::command]
fn open_url(url: String) -> Result<(), String> {
    let lower = url.to_ascii_lowercase();
    if lower.starts_with("https://") || lower.starts_with("http://") || lower.starts_with("mailto:") {
        return open_with_system(&url);
    }
    if lower.starts_with("file://") {
        // file://host/path: drop the scheme and the (usually empty) host.
        let rest = &url[7..];
        let path = percent_decode(&rest[rest.find('/').unwrap_or(rest.len())..]);
        let path = std::path::Path::new(&path);
        if !path.exists() {
            return Err("file not found".into());
        }
        #[cfg(target_os = "macos")]
        return Command::new("open")
            .arg("-R")
            .arg(path)
            .spawn()
            .map(|_| ())
            .map_err(|e| e.to_string());
        #[cfg(not(target_os = "macos"))]
        return open_with_system(&path.parent().unwrap_or(path).to_string_lossy());
    }
    Err("unsupported link type".into())
}

fn percent_decode(s: &str) -> String {
    let bytes = s.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        let hex = (bytes[i] == b'%' && i + 2 < bytes.len())
            .then(|| s.get(i + 1..i + 3).and_then(|h| u8::from_str_radix(h, 16).ok()))
            .flatten();
        match hex {
            Some(b) => {
                out.push(b);
                i += 3;
            }
            None => {
                out.push(bytes[i]);
                i += 1;
            }
        }
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// Development aid: with `PANE_SNAPSHOT=/path/out.tiff` set, the app saves an
/// image of its window after `PANE_SNAPSHOT_DELAY` seconds (default 3) and quits.
/// This is the only way to see exactly what the webview rasterized.
#[cfg(target_os = "macos")]
fn snapshot_on_request(app: &tauri::App) {
    use tauri::Manager;
    let Some(path) = std::env::var_os("PANE_SNAPSHOT") else {
        return;
    };
    let delay = std::env::var("PANE_SNAPSHOT_DELAY")
        .ok()
        .and_then(|s| s.parse::<f64>().ok())
        .unwrap_or(3.0);
    let handle = app.handle().clone();
    std::thread::spawn(move || {
        std::thread::sleep(std::time::Duration::from_secs_f64(delay));
        let Some(window) = handle.get_webview_window("main") else {
            return;
        };
        let _ = window.with_webview(move |webview| unsafe {
            use objc2_app_kit::NSImage;
            use objc2_foundation::NSError;
            use objc2_web_kit::WKWebView;
            let view: &WKWebView = &*(webview.inner() as *const WKWebView);
            let done = block2::RcBlock::new(move |image: *mut NSImage, _err: *mut NSError| {
                if let Some(data) = image.as_ref().and_then(|i| i.TIFFRepresentation()) {
                    let _ = fs::write(&path, data.to_vec());
                }
                std::process::exit(0);
            });
            view.takeSnapshotWithConfiguration_completionHandler(None, &done);
        });
    });
}

/// True when this run only exists to produce a window snapshot.
#[tauri::command]
fn snapshot_mode() -> bool {
    std::env::var_os("PANE_SNAPSHOT").is_some()
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .manage(pty::PtyState::default())
        .setup(|app| {
            // A minimal menu: the default one binds Cmd+W to "close window",
            // which the app needs for "close pane".
            #[cfg(target_os = "macos")]
            {
                use tauri::menu::{MenuBuilder, SubmenuBuilder};
                let app_menu = SubmenuBuilder::new(app, "Pane in the OS")
                    .about(None)
                    .separator()
                    .hide()
                    .hide_others()
                    .show_all()
                    .separator()
                    .quit()
                    .build()?;
                let edit = SubmenuBuilder::new(app, "Edit").copy().paste().build()?;
                let window = SubmenuBuilder::new(app, "Window")
                    .minimize()
                    .fullscreen()
                    .build()?;
                let menu = MenuBuilder::new(app)
                    .items(&[&app_menu, &edit, &window])
                    .build()?;
                app.set_menu(menu)?;
                snapshot_on_request(app);
            }
            #[cfg(not(target_os = "macos"))]
            let _ = app;
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            pty::pty_spawn,
            pty::pty_write,
            pty::pty_resize,
            pty::pty_kill,
            pty::pty_cwd,
            config_path,
            config_read,
            config_write,
            config_open,
            open_url,
            home_dir,
            snapshot_mode,
        ])
        .run(tauri::generate_context!())
        .expect("error while running the app");
}
