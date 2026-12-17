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

/// Every `.json` file in the `themes` folder next to the config file, as
/// (name, contents). The name is the file name without `.json`.
#[tauri::command]
fn themes_read() -> Result<Vec<(String, String)>, String> {
    let Ok(entries) = fs::read_dir(config_file()?.with_file_name("themes")) else {
        return Ok(Vec::new());
    };
    let mut themes: Vec<(String, String)> = entries
        .flatten()
        .map(|entry| entry.path())
        .filter(|path| path.extension().is_some_and(|ext| ext.eq_ignore_ascii_case("json")))
        .filter_map(|path| {
            let name = path.file_stem()?.to_string_lossy().into_owned();
            Some((name, fs::read_to_string(&path).ok()?))
        })
        .collect();
    themes.sort();
    Ok(themes)
}

/// Lets the user pick a theme `.json` file and copies it into the themes folder.
/// The file is chosen in a native dialog here, so the page cannot name a path.
/// Returns the theme's name, or None when the dialog was cancelled.
#[tauri::command]
async fn theme_import(app: tauri::AppHandle) -> Result<Option<String>, String> {
    use tauri_plugin_dialog::DialogExt;
    let Some(picked) = app
        .dialog()
        .file()
        .set_title("Import theme")
        .add_filter("Theme", &["json"])
        .blocking_pick_file()
    else {
        return Ok(None);
    };
    let path = picked.into_path().map_err(|e| e.to_string())?;
    if fs::metadata(&path).map_err(|e| e.to_string())?.len() > 1024 * 1024 {
        return Err("That file is too large to be a theme.".into());
    }
    let text = fs::read_to_string(&path).map_err(|_| "That file is not a text file.".to_string())?;
    if !serde_json::from_str::<serde_json::Value>(&text).is_ok_and(|v| v.is_object()) {
        return Err("That file is not a theme: it is not a JSON object.".into());
    }
    let name = path
        .file_stem()
        .map(|s| s.to_string_lossy().trim().to_string())
        .filter(|s| !s.is_empty())
        .ok_or("The file has no name.")?;
    let dir = config_file()?.with_file_name("themes");
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    // Same name replaces the earlier copy, so re-importing updates a theme.
    fs::write(dir.join(format!("{name}.json")), text).map_err(|e| e.to_string())?;
    Ok(Some(name))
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

/// A transparent window loses macOS's rounded-corner clip, so its see-through
/// background fills the square frame. Clip the content to the window's corners.
#[cfg(target_os = "macos")]
fn round_window_corners(app: &tauri::App) {
    use objc2::{msg_send, runtime::AnyObject};
    use objc2_app_kit::NSWindow;
    use tauri::Manager;
    let Some(window) = app.get_webview_window("main") else {
        return;
    };
    let Ok(ns) = window.ns_window() else {
        return;
    };
    unsafe {
        let ns: &NSWindow = &*(ns as *const NSWindow);
        let Some(view) = ns.contentView() else {
            return;
        };
        view.setWantsLayer(true);
        let layer: *mut AnyObject = msg_send![&*view, layer];
        if layer.is_null() {
            return;
        }
        // Classic (pre-Liquid Glass) window corner radius; see Info.plist.
        let _: () = msg_send![layer, setCornerRadius: 10.0f64];
        let _: () = msg_send![layer, setMasksToBounds: true];
    }
}

/// True when this run only exists to produce a window snapshot.
#[tauri::command]
fn snapshot_mode() -> bool {
    std::env::var_os("PANE_SNAPSHOT").is_some()
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .on_menu_event(|app, event| {
            use tauri::Manager;
            if event.id() == "quit" {
                if let Some(window) = app.get_webview_window("main") {
                    let _ = window.close();
                }
            }
        })
        .manage(pty::PtyState::default())
        .setup(|app| {
            // A minimal menu: the default one binds Cmd+W to "close window",
            // which the app needs for "close pane".
            #[cfg(target_os = "macos")]
            {
                use tauri::menu::{MenuBuilder, MenuItemBuilder, SubmenuBuilder};
                // Quit closes the window instead of exiting outright, so the page
                // can ask first when a program is still running.
                let quit = MenuItemBuilder::with_id("quit", "Quit Pane in the OS")
                    .accelerator("CmdOrCtrl+Q")
                    .build(app)?;
                let app_menu = SubmenuBuilder::new(app, "Pane in the OS")
                    .about(None)
                    .separator()
                    .hide()
                    .hide_others()
                    .show_all()
                    .separator()
                    .item(&quit)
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
                round_window_corners(app);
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
            pty::pty_busy,
            config_path,
            config_read,
            config_write,
            config_open,
            themes_read,
            theme_import,
            open_url,
            snapshot_mode,
        ])
        .run(tauri::generate_context!())
        .expect("error while running the app");
}
