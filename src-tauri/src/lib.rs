use std::net::{SocketAddr, TcpStream};
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::sync::Mutex;
use std::thread;
use std::time::{Duration, Instant};
use tauri::{Manager, RunEvent};

const SERVER_HOST: &str = "127.0.0.1";
const SERVER_PORT: u16 = 4173;

struct ServerProcess(Mutex<Option<Child>>);

fn server_is_up(addr: SocketAddr) -> bool {
    TcpStream::connect_timeout(&addr, Duration::from_millis(120)).is_ok()
}

fn find_server_paths(app: &tauri::AppHandle) -> Option<(PathBuf, PathBuf, PathBuf)> {
    // 1. Packaged app resources (production build)
    if let Ok(res_dir) = app.path().resource_dir() {
        let srv = res_dir.join("server").join("index.js");
        let dist = res_dir.join("dist");
        if srv.exists() {
            let data = app
                .path()
                .app_local_data_dir()
                .unwrap_or_else(|_| res_dir.clone())
                .join("data");
            return Some((srv, dist, data));
        }
    }

    // 2. Repo dev layout (npm run tauri:dev)
    let repo_root = PathBuf::from(env!("CARGO_MANIFEST_DIR")).parent()?.to_path_buf();
    let srv = repo_root.join("server").join("index.js");
    if srv.exists() {
        return Some((srv, repo_root.join("dist"), repo_root.join("data")));
    }

    None
}

fn spawn_local_server(app: &tauri::AppHandle) -> Option<Child> {
    let addr: SocketAddr = format!("{SERVER_HOST}:{SERVER_PORT}").parse().ok()?;
    if server_is_up(addr) {
        return None; // Reuse already-running local server
    }

    let (server_js, dist_dir, data_dir) = find_server_paths(app)?;
    let _ = std::fs::create_dir_all(&data_dir);

    let child = Command::new("node")
        .arg(&server_js)
        .env("HOST", SERVER_HOST)
        .env("PORT", SERVER_PORT.to_string())
        .env("DIST_DIR", &dist_dir)
        .env("DATA_DIR", &data_dir)
        .stdout(Stdio::inherit())
        .stderr(Stdio::inherit())
        .spawn()
        .ok()?;

    // Poll briefly until Node API begins accepting connections
    let start = Instant::now();
    while start.elapsed() < Duration::from_secs(6) {
        if server_is_up(addr) {
            break;
        }
        thread::sleep(Duration::from_millis(80));
    }

    Some(child)
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let app = tauri::Builder::default()
        .manage(ServerProcess(Mutex::new(None)))
        .setup(|app| {
            let child = spawn_local_server(app.handle());
            if let Some(state) = app.try_state::<ServerProcess>() {
                *state.0.lock().unwrap() = child;
            }
            if let Some(win) = app.get_webview_window("main") {
                let url = format!("http://{SERVER_HOST}:{SERVER_PORT}").parse().unwrap();
                let _ = win.navigate(url);
            }
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while building SplatShelf desktop app");

    app.run(|app_handle, event| {
        if matches!(event, RunEvent::Exit | RunEvent::ExitRequested { .. }) {
            if let Some(state) = app_handle.try_state::<ServerProcess>() {
                if let Some(mut child) = state.0.lock().unwrap().take() {
                    let _ = child.kill();
                    let _ = child.wait();
                }
            }
        }
    });
}
