use crate::pty_session::{HostEvent, SessionSummary};
use crate::wire;
use serde::Serialize;
use std::collections::{HashMap, VecDeque};
use std::io::{self, BufWriter, Read, Stdout, Write};
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Condvar, Mutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

const MAX_RECONNECT_BUFFER_BYTES: usize = 4 * 1024 * 1024;
const UNACKED_EXIT_ORPHAN_TTL: Duration = Duration::from_secs(300);

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExitedSessionSummary {
    pub pty_id: u32,
    pub exit_code: u32,
    pub signal: Option<u32>,
}

enum BufferedFrame {
    Data { fg_pgid: i32, bytes: Vec<u8> },
    Event(HostEvent),
}

#[derive(Default)]
struct SessionReconnectBuffer {
    frames: VecDeque<BufferedFrame>,
    data_bytes: usize,
    dropped_bytes: u64,
}

impl SessionReconnectBuffer {
    fn push_data(&mut self, fg_pgid: i32, bytes: &[u8]) {
        if bytes.is_empty() {
            return;
        }
        // Keep the newest bytes within the per-PTY cap without ever dropping Event frames.
        if bytes.len() >= MAX_RECONNECT_BUFFER_BYTES {
            let keep_from = bytes.len() - MAX_RECONNECT_BUFFER_BYTES;
            self.dropped_bytes = self
                .dropped_bytes
                .saturating_add(self.data_bytes as u64)
                .saturating_add(keep_from as u64);
            self.frames
                .retain(|f| matches!(f, BufferedFrame::Event(_)));
            self.data_bytes = bytes.len() - keep_from;
            self.frames.push_back(BufferedFrame::Data {
                fg_pgid,
                bytes: bytes[keep_from..].to_vec(),
            });
            return;
        }
        while self.data_bytes + bytes.len() > MAX_RECONNECT_BUFFER_BYTES {
            let Some(pos) = self
                .frames
                .iter()
                .position(|f| matches!(f, BufferedFrame::Data { .. }))
            else {
                break;
            };
            if let Some(BufferedFrame::Data { bytes: old, .. }) = self.frames.remove(pos) {
                self.data_bytes = self.data_bytes.saturating_sub(old.len());
                self.dropped_bytes = self.dropped_bytes.saturating_add(old.len() as u64);
            }
        }
        self.data_bytes += bytes.len();
        self.frames.push_back(BufferedFrame::Data {
            fg_pgid,
            bytes: bytes.to_vec(),
        });
    }

    fn push_event(&mut self, event: HostEvent) {
        self.frames.push_back(BufferedFrame::Event(event));
    }
}

struct ExitedUnackedEntry {
    summary: ExitedSessionSummary,
    exited_at: Instant,
}

struct ActiveController {
    epoch: u64,
    writer: BufWriter<Box<dyn Write + Send>>,
    cancel: Arc<dyn Fn() + Send + Sync>,
    buffering: bool,
}

struct ServerHubState {
    controller_epoch: u64,
    active: Option<ActiveController>,
    pending: HashMap<u32, SessionReconnectBuffer>,
    exited_unacked: HashMap<u32, ExitedUnackedEntry>,
    last_idle_since: Option<Instant>,
    shutting_down: bool,
}

pub struct OutboundHub(HubInner);

enum HubInner {
    Stdio(Mutex<BufWriter<Stdout>>),
    Server {
        state: Mutex<ServerHubState>,
        shutdown_flag: Arc<AtomicBool>,
        shutdown_cvar: Arc<(Mutex<bool>, Condvar)>,
    },
}

pub struct ControllerRegistration<'a> {
    pub claim_controller: bool,
    pub start_buffered: bool,
    pub writer: Box<dyn Write + Send>,
    pub cancel: Arc<dyn Fn() + Send + Sync>,
    pub sessions_snapshot: &'a [SessionSummary],
    pub next_pty_id: u32,
    pub hello_id: Option<u64>,
}

#[derive(Serialize)]
struct CommandReply {
    id: u64,
    ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    payload: Option<serde_json::Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    error: Option<String>,
}

fn write_reply_to<W: Write>(
    writer: &mut W,
    id: Option<u64>,
    result: Result<serde_json::Value, String>,
) -> io::Result<()> {
    let Some(id) = id else {
        return Ok(());
    };
    let reply = match result {
        Ok(payload) => CommandReply {
            id,
            ok: true,
            payload: Some(payload),
            error: None,
        },
        Err(error) => CommandReply {
            id,
            ok: false,
            payload: None,
            error: Some(error),
        },
    };
    wire::write_json_frame(writer, &reply)
}

impl OutboundHub {
    pub fn new_stdio() -> Arc<Self> {
        Arc::new(Self(HubInner::Stdio(Mutex::new(BufWriter::new(
            io::stdout(),
        )))))
    }

    pub fn new_server(
        shutdown_flag: Arc<AtomicBool>,
        shutdown_cvar: Arc<(Mutex<bool>, Condvar)>,
    ) -> Arc<Self> {
        Arc::new(Self(HubInner::Server {
            state: Mutex::new(ServerHubState {
                controller_epoch: 0,
                active: None,
                pending: HashMap::new(),
                exited_unacked: HashMap::new(),
                last_idle_since: None,
                shutting_down: false,
            }),
            shutdown_flag,
            shutdown_cvar,
        }))
    }

    pub fn is_server(&self) -> bool {
        matches!(self.0, HubInner::Server { .. })
    }

    pub fn is_active_epoch(&self, epoch: u64) -> bool {
        match &self.0 {
            HubInner::Stdio(_) => true,
            HubInner::Server { state, .. } => {
                let guard = state.lock().unwrap_or_else(|e| e.into_inner());
                guard.active.as_ref().is_some_and(|c| c.epoch == epoch)
            }
        }
    }

    pub fn emit_data(&self, pty_id: u32, fg_pgid: i32, bytes: &[u8]) {
        match &self.0 {
            HubInner::Stdio(out) => {
                let mut guard = out.lock().unwrap_or_else(|e| e.into_inner());
                let _ = wire::write_data_frame(&mut *guard, pty_id, fg_pgid, bytes);
            }
            HubInner::Server { state, .. } => {
                let mut guard = state.lock().unwrap_or_else(|e| e.into_inner());
                if let Some(ctrl) = guard.active.as_mut() {
                    if !ctrl.buffering {
                        if wire::write_data_frame(&mut ctrl.writer, pty_id, fg_pgid, bytes).is_ok()
                        {
                            return;
                        }
                        // Broken controller stream: preserve live PTYs and capture this chunk.
                        let old = guard.active.take();
                        if let Some(old_ctrl) = old {
                            (old_ctrl.cancel)();
                        }
                    }
                }
                guard
                    .pending
                    .entry(pty_id)
                    .or_default()
                    .push_data(fg_pgid, bytes);
            }
        }
    }

    pub fn emit_event(&self, event: HostEvent) {
        match &self.0 {
            HubInner::Stdio(out) => {
                let mut guard = out.lock().unwrap_or_else(|e| e.into_inner());
                let _ = wire::write_json_frame(&mut *guard, &event);
            }
            HubInner::Server { state, .. } => {
                let mut guard = state.lock().unwrap_or_else(|e| e.into_inner());
                if let Some(ctrl) = guard.active.as_mut() {
                    if !ctrl.buffering {
                        if wire::write_json_frame(&mut ctrl.writer, &event).is_ok() {
                            return;
                        }
                        let old = guard.active.take();
                        if let Some(old_ctrl) = old {
                            (old_ctrl.cancel)();
                        }
                    }
                }
                let pty_id = match &event {
                    HostEvent::Exit {
                        pty_id,
                        exit_code,
                        signal,
                    } => {
                        guard.exited_unacked.insert(
                            *pty_id,
                            ExitedUnackedEntry {
                                summary: ExitedSessionSummary {
                                    pty_id: *pty_id,
                                    exit_code: *exit_code,
                                    signal: *signal,
                                },
                                exited_at: Instant::now(),
                            },
                        );
                        *pty_id
                    }
                    HostEvent::InputClosed { pty_id, .. } => *pty_id,
                };
                guard.pending.entry(pty_id).or_default().push_event(event);
            }
        }
    }

    pub fn send_reply(
        &self,
        target_epoch: u64,
        id: Option<u64>,
        result: Result<serde_json::Value, String>,
    ) {
        match &self.0 {
            HubInner::Stdio(out) => {
                let mut guard = out.lock().unwrap_or_else(|e| e.into_inner());
                let _ = write_reply_to(&mut *guard, id, result);
            }
            HubInner::Server { state, .. } => {
                let mut guard = state.lock().unwrap_or_else(|e| e.into_inner());
                if let Some(ctrl) = guard.active.as_mut() {
                    if ctrl.epoch == target_epoch
                        && write_reply_to(&mut ctrl.writer, id, result).is_err()
                    {
                        if let Some(old_ctrl) = guard.active.take() {
                            (old_ctrl.cancel)();
                        }
                    }
                }
            }
        }
    }

    pub fn prepare_handover(&self, target_epoch: u64, id: Option<u64>) {
        if let HubInner::Server { state, .. } = &self.0 {
            let mut guard = state.lock().unwrap_or_else(|e| e.into_inner());
            if let Some(ctrl) = guard.active.as_mut() {
                if ctrl.epoch == target_epoch {
                    ctrl.buffering = true;
                    let res = Ok(serde_json::json!({
                        "controllerEpoch": target_epoch,
                        "buffering": true,
                    }));
                    if write_reply_to(&mut ctrl.writer, id, res).is_err() {
                        if let Some(old_ctrl) = guard.active.take() {
                            (old_ctrl.cancel)();
                        }
                    }
                }
            }
        } else {
            self.send_reply(
                target_epoch,
                id,
                Err("prepareHandover requires detached server mode".to_string()),
            );
        }
    }

    pub fn flush_and_resume(&self, target_epoch: u64, id: Option<u64>) {
        if let HubInner::Server { state, .. } = &self.0 {
            let mut guard = state.lock().unwrap_or_else(|e| e.into_inner());
            if !guard
                .active
                .as_ref()
                .is_some_and(|c| c.epoch == target_epoch)
            {
                return;
            }
            let pending = std::mem::take(&mut guard.pending);
            let mut dropped_by_pty = serde_json::Map::new();
            for (pty_id, buf) in &pending {
                if buf.dropped_bytes > 0 {
                    dropped_by_pty.insert(
                        pty_id.to_string(),
                        serde_json::Value::from(buf.dropped_bytes),
                    );
                }
            }
            let reply_payload = serde_json::json!({
                "controllerEpoch": target_epoch,
                "resumed": true,
                "droppedBytesByPty": dropped_by_pty,
            });
            let Some(ctrl) = guard.active.as_mut() else {
                return;
            };
            let mut write_failed = write_reply_to(&mut ctrl.writer, id, Ok(reply_payload)).is_err();
            let mut remaining = HashMap::new();
            let mut delivered_exits = Vec::new();
            for (pty_id, mut buf) in pending {
                if write_failed {
                    remaining.insert(pty_id, buf);
                    continue;
                }
                while let Some(frame) = buf.frames.pop_front() {
                    let res = match &frame {
                        BufferedFrame::Data { fg_pgid, bytes } => {
                            wire::write_data_frame(&mut ctrl.writer, pty_id, *fg_pgid, bytes)
                        }
                        BufferedFrame::Event(event) => {
                            wire::write_json_frame(&mut ctrl.writer, event)
                        }
                    };
                    if res.is_err() {
                        write_failed = true;
                        buf.frames.push_front(frame);
                        remaining.insert(pty_id, buf);
                        break;
                    }
                    if let BufferedFrame::Event(HostEvent::Exit { pty_id, .. }) = frame {
                        delivered_exits.push(pty_id);
                    }
                }
            }
            if write_failed {
                for (pty_id, buf) in remaining {
                    guard.pending.insert(pty_id, buf);
                }
                for pty_id in delivered_exits {
                    guard.exited_unacked.remove(&pty_id);
                }
                let old = guard.active.take();
                if let Some(old_ctrl) = old {
                    (old_ctrl.cancel)();
                }
            } else {
                ctrl.buffering = false;
                for pty_id in delivered_exits {
                    guard.exited_unacked.remove(&pty_id);
                }
            }
        } else {
            self.send_reply(target_epoch, id, Ok(serde_json::json!({ "resumed": true })));
        }
    }

    pub fn detach_controller(&self, target_epoch: u64, id: Option<u64>) {
        if let HubInner::Server { state, .. } = &self.0 {
            let mut guard = state.lock().unwrap_or_else(|e| e.into_inner());
            if let Some(ctrl) = guard.active.as_mut() {
                if ctrl.epoch == target_epoch {
                    let _ = write_reply_to(
                        &mut ctrl.writer,
                        id,
                        Ok(serde_json::json!({ "detached": true })),
                    );
                    let _ = ctrl.writer.flush();
                    guard.active = None;
                }
            }
        }
    }

    pub fn disconnect_epoch(&self, epoch: u64) {
        if let HubInner::Server { state, .. } = &self.0 {
            let mut guard = state.lock().unwrap_or_else(|e| e.into_inner());
            if guard.active.as_ref().is_some_and(|c| c.epoch == epoch) {
                guard.active = None;
            }
        }
    }

    pub fn clear_pending_for_pty(&self, pty_id: u32) {
        if let HubInner::Server { state, .. } = &self.0 {
            let mut guard = state.lock().unwrap_or_else(|e| e.into_inner());
            guard.pending.remove(&pty_id);
            guard.exited_unacked.remove(&pty_id);
        }
    }

    pub fn register_controller(&self, mut reg: ControllerRegistration<'_>) -> Result<u64, String> {
        let HubInner::Server { state, .. } = &self.0 else {
            return Err("not in server mode".to_string());
        };
        let mut evicted_cancel: Option<Arc<dyn Fn() + Send + Sync>> = None;
        let epoch = {
            let mut guard = state.lock().unwrap_or_else(|e| e.into_inner());
            if guard.shutting_down {
                let _ = write_reply_to(
                    &mut reg.writer,
                    reg.hello_id,
                    Err("host_shutting_down".to_string()),
                );
                return Err("host_shutting_down".to_string());
            }
            if guard.active.is_some() && !reg.claim_controller {
                let _ = write_reply_to(
                    &mut reg.writer,
                    reg.hello_id,
                    Err("controller_already_connected".to_string()),
                );
                return Err("controller_already_connected".to_string());
            }
            if let Some(old) = guard.active.take() {
                evicted_cancel = Some(old.cancel);
            }
            guard.controller_epoch += 1;
            let epoch = guard.controller_epoch;
            guard.last_idle_since = None;
            let mut buf_writer = BufWriter::new(reg.writer);
            let exited: Vec<ExitedSessionSummary> = guard
                .exited_unacked
                .values()
                .map(|e| e.summary.clone())
                .collect();
            let payload = serde_json::json!({
                "protocol": crate::PROTOCOL_VERSION,
                "version": env!("CARGO_PKG_VERSION"),
                "pid": std::process::id(),
                "controllerEpoch": epoch,
                "nextPtyId": reg.next_pty_id,
                "sessions": reg.sessions_snapshot,
                "exitedSessions": exited,
            });
            if let Err(err) = write_reply_to(&mut buf_writer, reg.hello_id, Ok(payload)) {
                return Err(format!("write hello reply failed: {err}"));
            }
            guard.active = Some(ActiveController {
                epoch,
                writer: buf_writer,
                cancel: reg.cancel,
                buffering: reg.start_buffered || reg.claim_controller,
            });
            epoch
        };
        if let Some(cancel_old) = evicted_cancel {
            cancel_old();
        }
        Ok(epoch)
    }

    pub fn try_begin_idle_shutdown(
        &self,
        sessions_empty: bool,
        in_flight_empty: bool,
        target_epoch: Option<u64>,
        reply_id: Option<u64>,
    ) -> bool {
        let HubInner::Server {
            state,
            shutdown_flag,
            shutdown_cvar,
        } = &self.0
        else {
            return false;
        };
        let should_stop = {
            let mut guard = state.lock().unwrap_or_else(|e| e.into_inner());
            let is_idle = sessions_empty && in_flight_empty && guard.exited_unacked.is_empty();
            if is_idle && target_epoch.is_some() {
                guard.shutting_down = true;
                if let (Some(epoch), Some(ctrl)) = (target_epoch, guard.active.as_mut()) {
                    if ctrl.epoch == epoch {
                        let _ = write_reply_to(
                            &mut ctrl.writer,
                            reply_id,
                            Ok(serde_json::json!({ "retiring": true })),
                        );
                        let _ = ctrl.writer.flush();
                    }
                }
                true
            } else if target_epoch.is_some() {
                if let (Some(epoch), Some(ctrl)) = (target_epoch, guard.active.as_mut()) {
                    if ctrl.epoch == epoch {
                        let _ = write_reply_to(
                            &mut ctrl.writer,
                            reply_id,
                            Ok(serde_json::json!({ "retiring": false })),
                        );
                    }
                }
                false
            } else {
                false
            }
        };
        if should_stop {
            shutdown_flag.store(true, Ordering::Release);
            let (lock, cvar) = &**shutdown_cvar;
            let mut flag = lock.lock().unwrap_or_else(|e| e.into_inner());
            *flag = true;
            cvar.notify_all();
        }
        should_stop
    }

    pub fn tick_idle_reaper(
        &self,
        sessions_empty: bool,
        in_flight_empty: bool,
        idle_timeout: Duration,
    ) -> bool {
        let HubInner::Server {
            state,
            shutdown_flag,
            shutdown_cvar,
        } = &self.0
        else {
            return false;
        };
        let should_stop = {
            let mut guard = state.lock().unwrap_or_else(|e| e.into_inner());
            if guard.shutting_down {
                return true;
            }
            if guard.active.is_some() || !sessions_empty || !in_flight_empty {
                guard.last_idle_since = None;
                return false;
            }
            // Expire orphaned exited-session records after TTL when no controller is attached.
            let now = Instant::now();
            guard
                .exited_unacked
                .retain(|_, entry| now.duration_since(entry.exited_at) < UNACKED_EXIT_ORPHAN_TTL);
            if !guard.exited_unacked.is_empty() {
                guard.last_idle_since = None;
                return false;
            }
            guard.pending.clear();
            let since = *guard.last_idle_since.get_or_insert(now);
            if now.duration_since(since) >= idle_timeout {
                guard.shutting_down = true;
                true
            } else {
                false
            }
        };
        if should_stop {
            shutdown_flag.store(true, Ordering::Release);
            let (lock, cvar) = &**shutdown_cvar;
            let mut flag = lock.lock().unwrap_or_else(|e| e.into_inner());
            *flag = true;
            cvar.notify_all();
        }
        should_stop
    }

    pub fn trigger_shutdown(&self) {
        if let HubInner::Server {
            state,
            shutdown_flag,
            shutdown_cvar,
        } = &self.0
        {
            let evicted = {
                let mut guard = state.lock().unwrap_or_else(|e| e.into_inner());
                guard.shutting_down = true;
                guard.active.take().map(|c| c.cancel)
            };
            if let Some(cancel) = evicted {
                cancel();
            }
            shutdown_flag.store(true, Ordering::Release);
            let (lock, cvar) = &**shutdown_cvar;
            let mut flag = lock.lock().unwrap_or_else(|e| e.into_inner());
            *flag = true;
            cvar.notify_all();
        }
    }
}

pub fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    let mut diff = 0u8;
    for (x, y) in a.iter().zip(b.iter()) {
        diff |= x ^ y;
    }
    diff == 0
}

pub fn read_token_file(path: &Path) -> Result<String, String> {
    let raw = std::fs::read_to_string(path)
        .map_err(|err| format!("read token file {}: {err}", path.display()))?;
    let token = raw.trim().to_string();
    if token.len() < 16 {
        return Err(format!(
            "token file {} must contain at least 16 bytes",
            path.display()
        ));
    }
    Ok(token)
}

pub fn write_pid_record(pid_file: &Path, endpoint: &str) -> Result<(), String> {
    let started_at_ms = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0);
    let binary_path = std::env::current_exe()
        .ok()
        .and_then(|p| p.to_str().map(ToOwned::to_owned));
    let record = serde_json::json!({
        "pid": std::process::id(),
        "protocol": crate::PROTOCOL_VERSION,
        "version": env!("CARGO_PKG_VERSION"),
        "endpoint": endpoint,
        "binaryPath": binary_path,
        "startedAtMs": started_at_ms,
    });
    let payload = serde_json::to_string(&record).map_err(|err| format!("serialize pid: {err}"))?;
    let tmp_name = format!(
        "{}.tmp.{}",
        pid_file
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("pty-host.pid"),
        std::process::id()
    );
    let tmp_path = pid_file.with_file_name(tmp_name);
    std::fs::write(&tmp_path, payload.as_bytes())
        .map_err(|err| format!("write temp pid file {}: {err}", tmp_path.display()))?;
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(&tmp_path, std::fs::Permissions::from_mode(0o600));
    }
    std::fs::rename(&tmp_path, pid_file)
        .map_err(|err| format!("rename pid file {}: {err}", pid_file.display()))
}

pub struct AcceptedConnection {
    pub reader: Box<dyn Read + Send>,
    pub writer: Box<dyn Write + Send>,
    pub cancel: Arc<dyn Fn() + Send + Sync>,
    pub set_read_timeout: Box<dyn Fn(Option<Duration>) + Send>,
}

pub struct PlatformListener {
    listener: std::os::unix::net::UnixListener,
    socket_path: std::path::PathBuf,
}

impl PlatformListener {
    pub fn bind(endpoint: &str) -> Result<Self, (i32, String)> {
        use std::ffi::CString;
        use std::os::unix::net::{UnixListener, UnixStream};

        let socket_path = std::path::PathBuf::from(endpoint);
        if socket_path.exists() {
            // Never clobber an already-running detached PTY host.
            if UnixStream::connect(&socket_path).is_ok() {
                return Err((2, format!("endpoint {endpoint} is already occupied")));
            }
            let _ = std::fs::remove_file(&socket_path);
        }
        let listener = UnixListener::bind(&socket_path)
            .map_err(|err| (1, format!("bind unix socket {endpoint}: {err}")))?;
        if let Ok(c_path) = CString::new(endpoint) {
            // SAFETY: c_path is a NUL-terminated path string; chmod restricts socket to owner only.
            unsafe {
                libc::chmod(c_path.as_ptr(), 0o600);
            }
        }
        listener
            .set_nonblocking(true)
            .map_err(|err| (1, format!("set_nonblocking on {endpoint}: {err}")))?;
        Ok(Self {
            listener,
            socket_path,
        })
    }

    pub fn accept_poll(
        &self,
        shutdown_flag: &AtomicBool,
    ) -> Result<Option<AcceptedConnection>, io::Error> {
        use std::net::Shutdown;
        use std::os::unix::io::AsRawFd;

        loop {
            if shutdown_flag.load(Ordering::Acquire) {
                return Ok(None);
            }
            match self.listener.accept() {
                Ok((stream, _)) => {
                    let _ = stream.set_nonblocking(false);
                    if !verify_unix_peer_uid(stream.as_raw_fd()) {
                        let _ = stream.shutdown(Shutdown::Both);
                        continue;
                    }
                    let writer_stream = stream.try_clone()?;
                    let cancel_stream = stream.try_clone()?;
                    let timeout_stream = stream.try_clone()?;
                    return Ok(Some(AcceptedConnection {
                        reader: Box::new(stream),
                        writer: Box::new(writer_stream),
                        cancel: Arc::new(move || {
                            let _ = cancel_stream.shutdown(Shutdown::Both);
                        }),
                        set_read_timeout: Box::new(move |dur| {
                            let _ = timeout_stream.set_read_timeout(dur);
                        }),
                    }));
                }
                Err(ref err) if err.kind() == io::ErrorKind::WouldBlock => {
                    std::thread::sleep(Duration::from_millis(25));
                }
                Err(ref err) if err.kind() == io::ErrorKind::Interrupted => continue,
                Err(err) => return Err(err),
            }
        }
    }

    pub fn cleanup(&self) {
        let _ = std::fs::remove_file(&self.socket_path);
    }
}

fn verify_unix_peer_uid(fd: std::os::unix::io::RawFd) -> bool {
    // SAFETY: geteuid() is always safe to call.
    let expected_uid = unsafe { libc::geteuid() };
    let mut euid: libc::uid_t = 0;
    let mut egid: libc::gid_t = 0;
    // SAFETY: getpeereid writes peer credentials for a valid connected Unix domain socket fd.
    let rc = unsafe { libc::getpeereid(fd, &mut euid, &mut egid) };
    rc == 0 && euid == expected_uid
}
