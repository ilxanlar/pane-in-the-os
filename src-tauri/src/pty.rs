use std::{
    collections::HashMap,
    io::{Read, Write},
    sync::{
        atomic::{AtomicU32, Ordering},
        Mutex,
    },
    thread,
};

use portable_pty::{native_pty_system, ChildKiller, CommandBuilder, MasterPty, PtySize};
use tauri::{
    ipc::{Channel, InvokeResponseBody},
    AppHandle, Emitter, Manager, State,
};

struct Session {
    master: Box<dyn MasterPty + Send>,
    writer: Box<dyn Write + Send>,
    killer: Box<dyn ChildKiller + Send + Sync>,
    pid: Option<u32>,
}

#[derive(Default)]
pub struct PtyState {
    sessions: Mutex<HashMap<u32, Session>>,
    next_id: AtomicU32,
}

/// Expands a leading `~` to the home directory.
fn expand_home(path: &str) -> std::path::PathBuf {
    match (path.strip_prefix('~'), dirs::home_dir()) {
        (Some(rest), Some(home)) if rest.is_empty() || rest.starts_with('/') => {
            home.join(rest.trim_start_matches('/'))
        }
        _ => std::path::PathBuf::from(path),
    }
}

fn default_shell() -> String {
    #[cfg(windows)]
    {
        "powershell.exe".into()
    }
    #[cfg(not(windows))]
    {
        std::env::var("SHELL").unwrap_or_else(|_| "/bin/zsh".into())
    }
}

/// Startup files that zsh reads in place of the user's: each one runs the
/// user's own file first, and .zshrc then colours the stock macOS prompt with
/// ANSI colours (so the theme decides them). A prompt the user set is left as is.
const ZSH_FILES: [(&str, &str); 4] = [
    (".zshenv", r#"ZDOTDIR=$PANE_USER_ZDOTDIR
[[ -f "$ZDOTDIR/.zshenv" ]] && . "$ZDOTDIR/.zshenv"
PANE_USER_ZDOTDIR=$ZDOTDIR
ZDOTDIR=$PANE_ZDOTDIR
"#),
    (".zprofile", r#"ZDOTDIR=$PANE_USER_ZDOTDIR
[[ -f "$ZDOTDIR/.zprofile" ]] && . "$ZDOTDIR/.zprofile"
ZDOTDIR=$PANE_ZDOTDIR
"#),
    (".zshrc", r#"ZDOTDIR=$PANE_USER_ZDOTDIR
[[ $HISTFILE == "$PANE_ZDOTDIR/.zsh_history" ]] && HISTFILE="$ZDOTDIR/.zsh_history"
[[ -f "$ZDOTDIR/.zshrc" ]] && . "$ZDOTDIR/.zshrc"
[[ $PROMPT == '%n@%m %1~ %# ' ]] && PROMPT='%F{8}%n@%m%f %F{2}%1~%f %# '
ZDOTDIR=$PANE_ZDOTDIR
"#),
    (".zlogin", r#"ZDOTDIR=$PANE_USER_ZDOTDIR
unset PANE_USER_ZDOTDIR PANE_ZDOTDIR
[[ -f "$ZDOTDIR/.zlogin" ]] && . "$ZDOTDIR/.zlogin"
"#),
];

/// Writes the zsh startup files into the user's own cache folder (not a shared
/// temp folder, where another account could plant files).
fn zsh_wrapper() -> Option<std::path::PathBuf> {
    let dir = dirs::cache_dir()?.join("pane-in-the-os").join("zsh");
    std::fs::create_dir_all(&dir).ok()?;
    for (name, body) in ZSH_FILES {
        std::fs::write(dir.join(name), body).ok()?;
    }
    Some(dir)
}

#[tauri::command]
pub fn pty_spawn(
    app: AppHandle,
    state: State<'_, PtyState>,
    cols: u16,
    rows: u16,
    cwd: Option<String>,
    shell: Option<String>,
    on_data: Channel<InvokeResponseBody>,
) -> Result<u32, String> {
    let pair = native_pty_system()
        .openpty(PtySize {
            rows: rows.max(1),
            cols: cols.max(1),
            pixel_width: 0,
            pixel_height: 0,
        })
        .map_err(|e| e.to_string())?;

    let program = shell.filter(|s| !s.trim().is_empty()).unwrap_or_else(default_shell);
    let mut cmd = CommandBuilder::new(&program);
    #[cfg(not(windows))]
    cmd.arg("-l");
    cmd.env("TERM", "xterm-256color");
    cmd.env("COLORTERM", "truecolor");
    cmd.env("TERM_PROGRAM", "pane-in-the-os");
    cmd.env("TERM_PROGRAM_VERSION", env!("CARGO_PKG_VERSION"));
    // BSD tools on macOS (ls and friends) only print colour when asked; their
    // colours are ANSI ones, so they follow the theme.
    cmd.env("CLICOLOR", "1");
    if std::path::Path::new(&program).file_name().is_some_and(|n| n == "zsh") {
        if let Some(dir) = zsh_wrapper() {
            let home = dirs::home_dir().unwrap_or_default();
            let user = std::env::var_os("ZDOTDIR").unwrap_or_else(|| home.into_os_string());
            cmd.env("PANE_USER_ZDOTDIR", user);
            cmd.env("PANE_ZDOTDIR", &dir);
            cmd.env("ZDOTDIR", &dir);
        }
    }
    let dir = cwd
        .map(|p| expand_home(p.trim()))
        .filter(|p| p.is_dir())
        .or_else(dirs::home_dir);
    if let Some(dir) = dir {
        cmd.cwd(dir);
    }

    let mut child = pair.slave.spawn_command(cmd).map_err(|e| e.to_string())?;
    drop(pair.slave);

    let pid = child.process_id();
    let killer = child.clone_killer();
    let mut reader = pair.master.try_clone_reader().map_err(|e| e.to_string())?;
    let writer = pair.master.take_writer().map_err(|e| e.to_string())?;

    let id = state.next_id.fetch_add(1, Ordering::Relaxed) + 1;
    state.sessions.lock().unwrap().insert(
        id,
        Session {
            master: pair.master,
            writer,
            killer,
            pid,
        },
    );

    // Reap the child so it never lingers as a zombie.
    thread::spawn(move || {
        let _ = child.wait();
    });

    thread::spawn(move || {
        let mut buf = vec![0u8; 64 * 1024];
        loop {
            match reader.read(&mut buf) {
                Ok(0) | Err(_) => break,
                Ok(n) => {
                    if on_data
                        .send(InvokeResponseBody::Raw(buf[..n].to_vec()))
                        .is_err()
                    {
                        break;
                    }
                }
            }
        }
        if let Some(mut s) = app.state::<PtyState>().sessions.lock().unwrap().remove(&id) {
            let _ = s.killer.kill();
        }
        let _ = app.emit("pty-exit", id);
    });

    Ok(id)
}

#[tauri::command]
pub fn pty_write(state: State<'_, PtyState>, id: u32, data: String) -> Result<(), String> {
    if let Some(s) = state.sessions.lock().unwrap().get_mut(&id) {
        s.writer.write_all(data.as_bytes()).map_err(|e| e.to_string())?;
        s.writer.flush().map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[tauri::command]
pub fn pty_resize(state: State<'_, PtyState>, id: u32, cols: u16, rows: u16) -> Result<(), String> {
    if let Some(s) = state.sessions.lock().unwrap().get(&id) {
        s.master
            .resize(PtySize {
                rows: rows.max(1),
                cols: cols.max(1),
                pixel_width: 0,
                pixel_height: 0,
            })
            .map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[tauri::command]
pub fn pty_kill(state: State<'_, PtyState>, id: u32) {
    // Dropping the session closes the master, which ends the reader thread.
    if let Some(mut s) = state.sessions.lock().unwrap().remove(&id) {
        let _ = s.killer.kill();
    }
}

/// Names of the programs running in the foreground of these sessions, other
/// than the shell itself: what closing them would kill. Unix only; Windows
/// reports nothing (shortcut: no foreground-process API there, add one if asked).
#[tauri::command]
pub fn pty_busy(state: State<'_, PtyState>, ids: Vec<u32>) -> Vec<String> {
    let sessions = state.sessions.lock().unwrap();
    let mut names = Vec::new();
    for id in ids {
        let Some(s) = sessions.get(&id) else { continue };
        #[cfg(unix)]
        if let (Some(fg), Some(shell)) = (s.master.process_group_leader(), s.pid) {
            if fg > 0 && fg as u32 != shell {
                names.push(name_of(fg as u32).unwrap_or_else(|| "a process".into()));
            }
        }
        #[cfg(not(unix))]
        let _ = s;
    }
    names
}

#[cfg(target_os = "macos")]
fn name_of(pid: u32) -> Option<String> {
    let mut buf = [0u8; 256];
    let n = unsafe { libc::proc_name(pid as libc::c_int, buf.as_mut_ptr() as *mut libc::c_void, buf.len() as u32) };
    (n > 0).then(|| String::from_utf8_lossy(&buf[..n as usize]).into_owned())
}

#[cfg(target_os = "linux")]
fn name_of(pid: u32) -> Option<String> {
    std::fs::read_to_string(format!("/proc/{pid}/comm")).ok().map(|s| s.trim().to_string())
}

#[cfg(all(unix, not(any(target_os = "macos", target_os = "linux"))))]
fn name_of(_pid: u32) -> Option<String> {
    None
}

/// Working directory of the shell behind a pane, so splits open where you are.
#[tauri::command]
pub fn pty_cwd(state: State<'_, PtyState>, id: u32) -> Option<String> {
    let pid = state.sessions.lock().unwrap().get(&id)?.pid?;
    cwd_of(pid)
}

#[cfg(target_os = "macos")]
fn cwd_of(pid: u32) -> Option<String> {
    unsafe {
        let mut info: libc::proc_vnodepathinfo = std::mem::zeroed();
        let size = std::mem::size_of::<libc::proc_vnodepathinfo>() as libc::c_int;
        let got = libc::proc_pidinfo(
            pid as libc::c_int,
            libc::PROC_PIDVNODEPATHINFO,
            0,
            &mut info as *mut _ as *mut libc::c_void,
            size,
        );
        if got != size {
            return None;
        }
        let path = std::ffi::CStr::from_ptr(info.pvi_cdir.vip_path.as_ptr() as *const libc::c_char);
        Some(path.to_string_lossy().into_owned())
    }
}

#[cfg(target_os = "linux")]
fn cwd_of(pid: u32) -> Option<String> {
    std::fs::read_link(format!("/proc/{pid}/cwd"))
        .ok()
        .map(|p| p.to_string_lossy().into_owned())
}

#[cfg(not(any(target_os = "macos", target_os = "linux")))]
fn cwd_of(_pid: u32) -> Option<String> {
    None
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;

    /// An idle shell owns its terminal; a running command takes it over.
    #[test]
    fn foreground_process_is_detected() {
        let pair = native_pty_system().openpty(PtySize::default()).unwrap();
        let mut cmd = CommandBuilder::new("/bin/sh");
        cmd.arg("-i");
        let child = pair.slave.spawn_command(cmd).unwrap();
        let shell = child.process_id().unwrap();
        let mut writer = pair.master.take_writer().unwrap();
        let mut reader = pair.master.try_clone_reader().unwrap();
        thread::spawn(move || {
            let mut buf = [0u8; 1024];
            while reader.read(&mut buf).map_or(false, |n| n > 0) {}
        });
        let wait = || thread::sleep(std::time::Duration::from_millis(500));
        wait();
        assert_eq!(pair.master.process_group_leader(), Some(shell as i32), "idle shell");
        writer.write_all(b"sleep 5\n").unwrap();
        wait();
        let fg = pair.master.process_group_leader().unwrap();
        assert_ne!(fg as u32, shell, "a command is running");
        #[cfg(any(target_os = "macos", target_os = "linux"))]
        assert_eq!(name_of(fg as u32).as_deref(), Some("sleep"));
    }
}
