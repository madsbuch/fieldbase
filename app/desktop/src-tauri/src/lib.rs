// Fieldbase desktop. We spawn the Bun-compiled backend sidecar pointing at a
// config file inside the OS-appropriate app-data directory. The sidecar reads
// the file at startup to learn the database dialect + connection string.
//
// On first launch the file doesn't exist yet — the sidecar boots in
// "unconfigured" mode and the frontend shows the setup wizard. When the user
// finishes the wizard, the sidecar writes the file and exits cleanly; we
// detect that and respawn so the new config takes effect.
//
// Process lifecycle (why this matters):
//   - We park each spawned `CommandChild` in a shared Mutex. Future respawns
//     `kill()` the previous child before binding the port again.
//   - The default `tauri-plugin-shell` flow drops the child handle eagerly. In
//     dev mode, when the file watcher rebuilds the Rust binary, the new run
//     spawns a new sidecar but the old one (no longer reachable via any
//     handle) survives bound to the listen port → EADDRINUSE.
//   - We also kill the child on app `Exit` / `ExitRequested` so a clean
//     window-close tears the sidecar down too.
//
// Migrations are never run automatically; the frontend has a dedicated page
// hitting POST /api/migrations/run.

use include_dir::{include_dir, Dir};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use tauri::async_runtime;
use tauri::{AppHandle, Manager, RunEvent};
use tauri_plugin_shell::{
    process::{CommandChild, CommandEvent},
    ShellExt,
};

const MAX_RESPAWN_ATTEMPTS: u32 = 5;
const SIDECAR_PORT: u16 = 33125;

// Embed the Drizzle migration files at Rust compile time. `bun build --compile`
// doesn't ship loose assets, so without this the sidecar wouldn't find any
// migrations after we drop it next to the user's data dir.
static DRIZZLE_MIGRATIONS: Dir<'_> =
    include_dir!("$CARGO_MANIFEST_DIR/../../backend/drizzle");

type ChildSlot = Arc<Mutex<Option<CommandChild>>>;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let child_slot: ChildSlot = Arc::new(Mutex::new(None));
    let child_slot_for_setup = Arc::clone(&child_slot);
    let child_slot_for_event = Arc::clone(&child_slot);

    tauri::Builder::default()
        .plugin(tauri_plugin_shell::init())
        .plugin(tauri_plugin_dialog::init())
        .setup(move |app| {
            let handle = app.handle().clone();
            spawn_sidecar(handle, 0, Arc::clone(&child_slot_for_setup));
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while building fieldbase desktop")
        .run(move |_app, event| match event {
            RunEvent::ExitRequested { .. } | RunEvent::Exit => {
                kill_child(&child_slot_for_event);
            }
            _ => {}
        });
}

// Extract the embedded Drizzle migration files into the app data dir. Called
// before every sidecar spawn so an app upgrade that adds a new migration file
// gets it on disk without the user having to nuke their data dir. We blow
// away the target dir first so removed-in-source files don't linger.
fn sync_embedded_migrations(target: &Path) {
    if target.exists() {
        if let Err(err) = std::fs::remove_dir_all(target) {
            eprintln!(
                "[migrations] could not clean {}: {err}",
                target.display()
            );
        }
    }
    if let Err(err) = std::fs::create_dir_all(target) {
        eprintln!(
            "[migrations] could not create {}: {err}",
            target.display()
        );
        return;
    }
    if let Err(err) = DRIZZLE_MIGRATIONS.extract(target) {
        eprintln!(
            "[migrations] failed to extract embedded migrations into {}: {err}",
            target.display()
        );
    }
}

fn kill_child(slot: &ChildSlot) {
    if let Ok(mut guard) = slot.lock() {
        if let Some(child) = guard.take() {
            if let Err(err) = child.kill() {
                eprintln!("[backend] failed to kill previous child: {err}");
            } else {
                eprintln!("[backend] previous sidecar killed");
            }
        }
    }
}

fn spawn_sidecar(app: AppHandle, attempt: u32, slot: ChildSlot) {
    if attempt >= MAX_RESPAWN_ATTEMPTS {
        eprintln!(
            "[backend] respawn budget exhausted after {} attempts; giving up",
            MAX_RESPAWN_ATTEMPTS
        );
        return;
    }

    // Reap any stale child before binding the port again — this is what makes
    // the dev-mode file-watcher rebuild path reliable.
    kill_child(&slot);

    let data_dir = app
        .path()
        .app_local_data_dir()
        .expect("Could not resolve app data dir");
    std::fs::create_dir_all(&data_dir).ok();

    let config_path: PathBuf = data_dir.join("config.json");
    let storage_path: PathBuf = data_dir.join("storage");
    let migrations_root: PathBuf = data_dir.join("drizzle");
    sync_embedded_migrations(&migrations_root);

    let sidecar = match app.shell().sidecar("fieldbase-backend") {
        Ok(s) => s,
        Err(err) => {
            eprintln!("[backend] missing sidecar binary 'fieldbase-backend': {err}");
            return;
        }
    };

    let spawn = sidecar
        .env("FIELDBASE_DEPLOYMENT", "desktop")
        .env("FIELDBASE_AUTH_MODE", "single")
        .env("FIELDBASE_STORAGE", "local")
        .env(
            "FIELDBASE_STORAGE_LOCAL_PATH",
            storage_path.to_string_lossy().to_string(),
        )
        .env(
            "FIELDBASE_CONFIG_PATH",
            config_path.to_string_lossy().to_string(),
        )
        .env(
            "FIELDBASE_MIGRATIONS_DIR_SQLITE",
            migrations_root.join("sqlite").to_string_lossy().to_string(),
        )
        .env(
            "FIELDBASE_MIGRATIONS_DIR_PG",
            migrations_root.join("pg").to_string_lossy().to_string(),
        )
        // sqlite-vec ships a native binding (`.node` file) that `bun build
        // --compile` doesn't reliably embed. Skip it on desktop and rely on
        // the JS-cosine fallback for vector search. Users on Postgres get
        // pgvector for free either way.
        .env("FIELDBASE_DISABLE_SQLITE_VEC", "1")
        .env("PORT", SIDECAR_PORT.to_string())
        .spawn();

    let (mut rx, child) = match spawn {
        Ok(pair) => pair,
        Err(err) => {
            eprintln!("[backend] failed to spawn sidecar: {err}");
            return;
        }
    };

    // Park the new child so future respawns can kill it explicitly.
    if let Ok(mut guard) = slot.lock() {
        *guard = Some(child);
    }

    let app_for_respawn = app.clone();
    let slot_for_respawn = Arc::clone(&slot);
    async_runtime::spawn(async move {
        while let Some(event) = rx.recv().await {
            match event {
                CommandEvent::Stdout(line) => {
                    println!("[backend] {}", String::from_utf8_lossy(&line));
                }
                CommandEvent::Stderr(line) => {
                    eprintln!("[backend] {}", String::from_utf8_lossy(&line));
                }
                CommandEvent::Terminated(payload) => {
                    let exit_code = payload.code.unwrap_or(-1);
                    eprintln!("[backend] exited with code {exit_code}");
                    // Clear the slot now that the child is dead so the next
                    // spawn doesn't try to kill an already-reaped handle.
                    if let Ok(mut guard) = slot_for_respawn.lock() {
                        *guard = None;
                    }
                    let next_attempt = if exit_code == 0 { 0 } else { attempt + 1 };
                    spawn_sidecar(
                        app_for_respawn.clone(),
                        next_attempt,
                        Arc::clone(&slot_for_respawn),
                    );
                    break;
                }
                _ => {}
            }
        }
    });
}
