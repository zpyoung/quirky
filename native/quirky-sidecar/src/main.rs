mod canary;
mod filter;
mod macos_path_cache;
mod macos_shallow_kqueue;
mod protocol;
mod watcher;

use std::env;
use std::process::ExitCode;

fn main() -> ExitCode {
    let subcommand = env::args().nth(1);
    match subcommand.as_deref() {
        None | Some("watch") => match watcher::run_watch_loop() {
            Ok(()) => ExitCode::SUCCESS,
            Err(err) => {
                eprintln!("[quirky-sidecar] fatal: {err}");
                ExitCode::FAILURE
            }
        },
        Some("--version") | Some("-V") => {
            println!("quirky-sidecar {}", env!("CARGO_PKG_VERSION"));
            ExitCode::SUCCESS
        }
        Some(other) => {
            eprintln!("[quirky-sidecar] unknown subcommand: {other}");
            ExitCode::FAILURE
        }
    }
}
