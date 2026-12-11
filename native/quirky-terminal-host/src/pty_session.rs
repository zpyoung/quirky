use crate::process_exit_watch::ProcessExitWatch;
use crate::process_inspect;
use crate::process_inspect::ProcessIdentity;
use crate::unix_pty::{
    dup_nonblocking_cloexec, spawn_unix_pty, UnixPtyChild, UnixPtyMaster, UnixPtySpawnConfig,
};
use serde::{Deserialize, Serialize};
use std::collections::VecDeque;
use std::io::{self, Read, Write};
use std::sync::atomic::{AtomicBool, AtomicI32, AtomicU64, Ordering};
use std::sync::{Arc, Condvar, Mutex};
use std::time::{Duration, Instant};

use std::os::unix::io::{AsRawFd, RawFd};

const READ_BUF_SIZE: usize = 64 * 1024;
const MAX_PENDING_WRITE_BYTES: usize = 16 * 1024 * 1024;
const STDIO_WRITE_CHUNK_BYTES: usize = 64 * 1024;
const CONTROL_WRITE_HEADROOM_BYTES: usize = 4 * 1024;
const WRITE_DRAIN_POLL_TIMEOUT_MS: i32 = 100;
const DISPOSE_HANGUP_GRACE: Duration = Duration::from_millis(300);
const POST_EXIT_DRAIN_GRACE: Duration = Duration::from_millis(50);
const POST_EXIT_DRAIN_MAX: Duration = Duration::from_millis(500);

static NEXT_INCARNATION: AtomicU64 = AtomicU64::new(1);

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SpawnRequest {
    pub pty_id: u32,
    pub file: String,
    #[serde(default)]
    pub args: Vec<String>,
    pub cwd: Option<String>,
    pub env: Option<Vec<(String, String)>>,
    #[serde(default)]
    pub name: Option<String>,
    pub cols: u16,
    pub rows: u16,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SpawnResponse {
    pub pty_id: u32,
    pub pid: u32,
    pub pts_name: Option<String>,
    pub pid_start_identity: Option<u64>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InspectResponse {
    pub pty_id: u32,
    pub pid: Option<u32>,
    pub alive: bool,
    pub fg_pgid: Option<i32>,
    pub foreground_process: Option<String>,
    pub has_children: Option<bool>,
    pub tty: Option<String>,
    observation: Option<ForegroundIdentity>,
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ForegroundIdentity {
    incarnation: u64,
    root: ProcessIdentity,
    process: ProcessIdentity,
}

struct ForegroundObservation {
    identity: ForegroundIdentity,
    foreground_process: Option<String>,
    root_has_children: Option<bool>,
}

struct RegisteredForegroundWatch {
    epoch: u64,
    id: u64,
    identity: ForegroundIdentity,
    watch: Arc<ProcessExitWatch>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionSummary {
    pub pty_id: u32,
    pub pid: u32,
    pub pts_name: Option<String>,
    pub cols: u16,
    pub rows: u16,
    pub is_alive: bool,
    pub fg_pgid: i32,
}

#[derive(Debug, Clone, Serialize)]
#[serde(tag = "event", rename_all = "camelCase")]
pub enum HostEvent {
    #[serde(rename_all = "camelCase")]
    Exit {
        pty_id: u32,
        exit_code: u32,
        signal: Option<u32>,
    },
    #[serde(rename_all = "camelCase")]
    InputClosed { pty_id: u32, reason: String },
}

pub type DataCallback = Arc<dyn Fn(u32, i32, &[u8]) + Send + Sync>;
pub type EventCallback = Arc<dyn Fn(HostEvent) + Send + Sync>;

struct WakeupPipe {
    read_fd: RawFd,
    write_fd: RawFd,
}

impl WakeupPipe {
    fn new() -> io::Result<Self> {
        use std::os::fd::IntoRawFd;
        let (read_fd, write_fd) = crate::unix_pty::create_nonblocking_cloexec_pipe()?;
        Ok(Self {
            read_fd: read_fd.into_raw_fd(),
            write_fd: write_fd.into_raw_fd(),
        })
    }

    fn wake(&self) {
        let byte = [1u8; 1];
        // SAFETY: write_fd is a valid non-blocking pipe FD owned by self.
        unsafe {
            let _ = libc::write(self.write_fd, byte.as_ptr().cast::<libc::c_void>(), 1);
        }
    }

    fn drain(&self) {
        let mut buf = [0u8; 64];
        loop {
            // SAFETY: read_fd is a valid non-blocking pipe FD owned by self.
            let n = unsafe {
                libc::read(
                    self.read_fd,
                    buf.as_mut_ptr().cast::<libc::c_void>(),
                    buf.len(),
                )
            };
            if n <= 0 {
                break;
            }
        }
    }
}

impl Drop for WakeupPipe {
    fn drop(&mut self) {
        // SAFETY: both FDs are exclusively owned by this WakeupPipe.
        unsafe {
            let _ = libc::close(self.read_fd);
            let _ = libc::close(self.write_fd);
        }
    }
}

#[derive(Default)]
struct PauseState {
    paused: bool,
    closed: bool,
}

#[derive(Default)]
struct ExitCoordination {
    reader_done: bool,
    child_exit: Option<(u32, Option<u32>)>,
    exit_emitted: bool,
}

struct QueuedWrite {
    bytes: Vec<u8>,
    expected_fg_pgid: Option<i32>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum WriteAdmission {
    Accepted,
    QueueFull,
    Closed,
    Unverifiable,
}

#[derive(Debug)]
enum WriteFailure {
    QueueFull,
    Closed,
    Io(String),
}

impl std::fmt::Display for WriteFailure {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(match self {
            Self::QueueFull => "PTY write buffer full",
            Self::Closed => "PTY input is closed",
            Self::Io(error) => error,
        })
    }
}

#[derive(Default)]
struct WriteQueue {
    chunks: VecDeque<QueuedWrite>,
    queued_bytes: usize,
    draining: bool,
    overflow_warned: bool,
}

impl WriteQueue {
    fn enqueue(
        &mut self,
        pty_id: u32,
        file: &PtyWriter,
        data: &[u8],
        expected_fg_pgid: Option<i32>,
        allow_control_headroom: bool,
        chunk_bytes: usize,
    ) -> Result<Option<PtyWriter>, WriteFailure> {
        let limit = if allow_control_headroom && data.len() <= 4 {
            MAX_PENDING_WRITE_BYTES + CONTROL_WRITE_HEADROOM_BYTES
        } else {
            MAX_PENDING_WRITE_BYTES
        };
        if self.queued_bytes.saturating_add(data.len()) > limit {
            if !self.overflow_warned {
                self.overflow_warned = true;
                eprintln!(
                    "quirky-terminal-host: PTY {pty_id} write queue saturated ({} bytes pending); dropping overflow write without closing input",
                    self.queued_bytes
                );
            }
            return Err(WriteFailure::QueueFull);
        }
        let drain_file = if self.draining {
            None
        } else {
            Some(
                dup_nonblocking_cloexec(file.as_raw_fd())
                    .map_err(|err| WriteFailure::Io(format!("dup PTY drain FD failed: {err}")))?,
            )
        };
        self.queued_bytes += data.len();
        // Admitting a batch must not enlarge the chunk that drains outside the byte count.
        self.chunks
            .extend(data.chunks(chunk_bytes).map(|chunk| QueuedWrite {
                bytes: chunk.to_vec(),
                expected_fg_pgid,
            }));
        self.draining = true;
        Ok(drain_file)
    }

    fn take_next(&mut self) -> Option<QueuedWrite> {
        let chunk = self.chunks.pop_front();
        if let Some(chunk) = &chunk {
            self.queued_bytes = self.queued_bytes.saturating_sub(chunk.bytes.len());
            if self.queued_bytes <= MAX_PENDING_WRITE_BYTES / 2 {
                self.overflow_warned = false;
            }
        } else {
            self.draining = false;
            self.overflow_warned = false;
        }
        chunk
    }
}

type PtyWriter = std::fs::File;

#[derive(Clone, Copy, PartialEq, Eq)]
enum IoStartState {
    NotStarted,
    Starting,
    DisposedBeforeStart,
    DisposedWhileStarting,
    Started,
}

pub struct PendingSessionIo {
    child: UnixPtyChild,
    reader_file: std::fs::File,
    emit_data: DataCallback,
}

pub struct PtySession {
    pub pty_id: u32,
    pub pid: Option<u32>,
    pub pid_start_identity: Option<u64>,
    pub pts_name: Option<String>,
    incarnation: u64,
    foreground_watch: Mutex<Option<RegisteredForegroundWatch>>,
    last_fg_pgid: AtomicI32,
    // Strict lock order: writer -> write_queue -> master -> size
    writer: Mutex<Option<PtyWriter>>,
    write_queue: Mutex<WriteQueue>,
    master: Mutex<Option<UnixPtyMaster>>,
    size: Mutex<(u16, u16)>,
    wakeup: WakeupPipe,
    dispose_fg_snapshot: Mutex<Option<(i32, Option<u64>)>>,
    pause_gate: (Mutex<PauseState>, Condvar),
    exit_coord: Mutex<ExitCoordination>,
    io_start_state: Mutex<IoStartState>,
    is_alive: AtomicBool,
    input_closed: AtomicBool,
    disposed: AtomicBool,
    handles_disposed: AtomicBool,
    emit_event: EventCallback,
    on_exit_cleanup: Arc<dyn Fn(u32, usize) + Send + Sync>,
}

impl PtySession {
    pub fn spawn(
        req: SpawnRequest,
        emit_data: DataCallback,
        emit_event: EventCallback,
        on_exit_cleanup: Arc<dyn Fn(u32, usize) + Send + Sync>,
    ) -> Result<(Arc<Self>, SpawnResponse, PendingSessionIo), String> {
        let cols = req.cols.max(1);
        let rows = req.rows.max(1);

        let (master, pts_name, writer_file, reader_file, wakeup, child) = {
            let wakeup =
                WakeupPipe::new().map_err(|err| format!("create PTY wakeup pipe failed: {err}"))?;
            let spawned = spawn_unix_pty(UnixPtySpawnConfig {
                file: &req.file,
                args: &req.args,
                cwd: req.cwd.as_deref(),
                env: req.env.as_deref(),
                name: req.name.as_deref(),
                cols,
                rows,
            })?;
            (
                spawned.master,
                spawned.pts_name,
                spawned.writer_file,
                spawned.reader_file,
                wakeup,
                spawned.child,
            )
        };

        let pid = child.process_id();
        let pid_start_identity = pid.and_then(process_inspect::process_start_identity);

        let session = Arc::new(Self {
            pty_id: req.pty_id,
            pid,
            pid_start_identity,
            pts_name: pts_name.clone(),
            incarnation: NEXT_INCARNATION.fetch_add(1, Ordering::Relaxed),
            foreground_watch: Mutex::new(None),
            last_fg_pgid: AtomicI32::new(pid.and_then(|p| i32::try_from(p).ok()).unwrap_or(0)),
            writer: Mutex::new(Some(writer_file)),
            write_queue: Mutex::new(WriteQueue::default()),
            master: Mutex::new(Some(master)),
            size: Mutex::new((cols, rows)),
            wakeup,
            dispose_fg_snapshot: Mutex::new(None),
            pause_gate: (Mutex::new(PauseState::default()), Condvar::new()),
            exit_coord: Mutex::new(ExitCoordination::default()),
            io_start_state: Mutex::new(IoStartState::NotStarted),
            is_alive: AtomicBool::new(true),
            input_closed: AtomicBool::new(false),
            disposed: AtomicBool::new(false),
            handles_disposed: AtomicBool::new(false),
            emit_event,
            on_exit_cleanup,
        });

        let pending_io = PendingSessionIo {
            child,
            reader_file,
            emit_data,
        };

        let response = SpawnResponse {
            pty_id: req.pty_id,
            pid: pid.unwrap_or(0),
            pts_name,
            pid_start_identity,
        };
        Ok((session, response, pending_io))
    }

    pub fn is_alive(&self) -> bool {
        self.is_alive.load(Ordering::Acquire)
    }

    pub fn summary(&self) -> SessionSummary {
        let (cols, rows) = *self.size.lock().unwrap_or_else(|e| e.into_inner());
        SessionSummary {
            pty_id: self.pty_id,
            pid: self.pid.unwrap_or(0),
            pts_name: self.pts_name.clone(),
            cols,
            rows,
            is_alive: self.is_alive.load(Ordering::Acquire),
            fg_pgid: self.last_fg_pgid.load(Ordering::Acquire),
        }
    }

    /// Starts the waiter and reader threads after session registration and SpawnResponse delivery.
    pub fn start_io(self: &Arc<Self>, pending: PendingSessionIo) {
        let disposed_before_start = {
            let mut state = self
                .io_start_state
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            match *state {
                IoStartState::DisposedBeforeStart => true,
                IoStartState::NotStarted => {
                    *state = IoStartState::Starting;
                    false
                }
                IoStartState::Starting
                | IoStartState::DisposedWhileStarting
                | IoStartState::Started => return,
            }
        };
        if disposed_before_start {
            self.dispose_cancelled_spawn(pending);
            return;
        }
        let pty_id = self.pty_id;
        let emit_data = pending.emit_data;
        let reader_file = pending.reader_file;
        // Start pty-read BEFORE publishing `Started` and BEFORE spawning pty-wait so a reader is
        // draining (or reader_file is closed on spawn failure) before handle_child_exited or
        // Shutdown/Dispose can run.
        let read_failed = {
            let session_ref = Arc::clone(self);
            let read_res = std::thread::Builder::new()
                .name(format!("pty-read-{pty_id}"))
                .spawn(move || {
                    session_ref.run_unix_reader(reader_file, emit_data);
                });
            read_res.is_err()
        };
        let disposed_while_starting = {
            let mut state = self
                .io_start_state
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            let was_disposed = *state == IoStartState::DisposedWhileStarting;
            *state = IoStartState::Started;
            was_disposed
        };
        if disposed_while_starting {
            // Complete deferred ClosePseudoConsole/master drop now that reader_file is handed off.
            self.dispose();
        }
        if read_failed {
            // Close the PTY and terminate the child so an interactive child cannot block forever.
            self.dispose();
            self.handle_reader_done();
        }
        let child = pending.child;
        {
            let session_ref = Arc::clone(self);
            let wait_res = std::thread::Builder::new()
                .name(format!("pty-wait-{pty_id}"))
                .spawn(move || {
                    let (exit_code, signal) = child.wait();
                    session_ref.handle_child_exited(exit_code, signal);
                });
            if wait_res.is_err() {
                self.kill_tree_for_dispose(Some("SIGKILL"));
                self.reap_verified_unix_child_inline();
                self.handle_child_exited(1, None);
            }
        }
    }

    pub fn write_raw(self: &Arc<Self>, data: &[u8]) -> Result<(), String> {
        self.write_unix_arc(data, data.len())
            .map_err(|err| err.to_string())
    }

    pub(crate) fn write_with_receipt(self: &Arc<Self>, data: &[u8]) -> WriteAdmission {
        match self.write_unix_arc(data, STDIO_WRITE_CHUNK_BYTES) {
            Ok(()) => WriteAdmission::Accepted,
            Err(WriteFailure::QueueFull) => WriteAdmission::QueueFull,
            Err(WriteFailure::Closed) => WriteAdmission::Closed,
            Err(WriteFailure::Io(_)) => WriteAdmission::Unverifiable,
        }
    }

    pub fn fenced_write(
        self: &Arc<Self>,
        expected_fg_pgid: i32,
        data: &[u8],
    ) -> Result<bool, String> {
        if data.is_empty() {
            return Ok(true);
        }
        if self.disposed.load(Ordering::Acquire) || self.input_closed.load(Ordering::Acquire) {
            return Err("PTY input is closed".to_string());
        }
        let mut writer_guard = self.writer.lock().unwrap_or_else(|e| e.into_inner());
        let fence = (expected_fg_pgid > 0).then_some(expected_fg_pgid);
        if let Some(expected) = fence {
            let current_fg = {
                let master_guard = self.master.lock().unwrap_or_else(|e| e.into_inner());
                let master_fd = master_guard.as_ref().map(|m| m.as_raw_fd());
                process_inspect::foreground_pgrp(master_fd)
            };
            if current_fg != Some(expected) {
                return Ok(false);
            }
        }
        let Some(file) = writer_guard.as_mut() else {
            drop(writer_guard);
            self.notify_input_closed("writer_closed");
            return Err("PTY writer closed".to_string());
        };
        let drain_file = self
            .try_write_or_prepare_drain_unix(file, data, fence, data.len())
            .map_err(|err| err.to_string())?;
        drop(writer_guard);
        if let Some(drain_file) = drain_file {
            self.spawn_unix_write_drainer(drain_file);
        }
        Ok(true)
    }

    fn write_unix_arc(
        self: &Arc<Self>,
        data: &[u8],
        chunk_bytes: usize,
    ) -> Result<(), WriteFailure> {
        if data.is_empty() {
            return Ok(());
        }
        if self.disposed.load(Ordering::Acquire) || self.input_closed.load(Ordering::Acquire) {
            return Err(WriteFailure::Closed);
        }
        let mut writer_guard = self.writer.lock().unwrap_or_else(|e| e.into_inner());
        let Some(file) = writer_guard.as_mut() else {
            drop(writer_guard);
            self.notify_input_closed("writer_closed");
            return Err(WriteFailure::Closed);
        };
        let drain_file = self.try_write_or_prepare_drain_unix(file, data, None, chunk_bytes)?;
        drop(writer_guard);
        if drain_file.is_some_and(|file| !self.spawn_unix_write_drainer(file)) {
            return Err(WriteFailure::Io("PTY write drainer did not start".to_string()));
        }
        Ok(())
    }

    fn try_write_or_prepare_drain_unix(
        &self,
        file: &mut std::fs::File,
        data: &[u8],
        expected_fg_pgid: Option<i32>,
        chunk_bytes: usize,
    ) -> Result<Option<PtyWriter>, WriteFailure> {
        {
            let mut queue = self.write_queue.lock().unwrap_or_else(|e| e.into_inner());
            if !queue.chunks.is_empty() || queue.draining {
                return queue.enqueue(self.pty_id, file, data, expected_fg_pgid, true, chunk_bytes);
            }
        }

        let mut offset = 0usize;
        while offset < data.len() {
            if let Some(expected) = expected_fg_pgid {
                let current_fg = {
                    let master_guard = self.master.lock().unwrap_or_else(|e| e.into_inner());
                    let master_fd = master_guard.as_ref().map(|m| m.as_raw_fd());
                    process_inspect::foreground_pgrp(master_fd)
                };
                if current_fg != Some(expected) {
                    return Ok(None);
                }
            }
            let end = data.len().min(offset + chunk_bytes - offset % chunk_bytes);
            match file.write(&data[offset..end]) {
                Ok(0) => {
                    self.notify_input_closed("write_zero");
                    return Err(WriteFailure::Io("PTY writer returned 0 bytes".to_string()));
                }
                Ok(n) => offset += n,
                Err(ref err) if err.kind() == io::ErrorKind::Interrupted => continue,
                Err(ref err) if err.kind() == io::ErrorKind::WouldBlock => {
                    // The writer lock excludes other producers; this was an empty queue.
                    return self
                        .write_queue
                        .lock()
                        .unwrap_or_else(|e| e.into_inner())
                        .enqueue(
                            self.pty_id,
                            file,
                            &data[offset..],
                            expected_fg_pgid,
                            false,
                            chunk_bytes,
                        );
                }
                Err(err) => {
                    self.notify_input_closed(&format!("write_failed: {err}"));
                    return Err(WriteFailure::Io(format!("write failed: {err}")));
                }
            }
        }
        Ok(None)
    }

    fn spawn_unix_write_drainer(self: &Arc<Self>, mut drain_file: std::fs::File) -> bool {
        let session = Arc::clone(self);
        let spawned = std::thread::Builder::new()
            .name(format!("pty-wdrain-{}", self.pty_id))
            .spawn(move || {
                let raw_fd = drain_file.as_raw_fd();
                loop {
                    if session.disposed.load(Ordering::Acquire)
                        || session.input_closed.load(Ordering::Acquire)
                    {
                        session.reset_write_queue();
                        return;
                    }
                    let maybe_chunk = {
                        let mut queue = session
                            .write_queue
                            .lock()
                            .unwrap_or_else(|e| e.into_inner());
                        queue.take_next()
                    };
                    let Some(chunk) = maybe_chunk else {
                        return;
                    };

                    let mut offset = 0usize;
                    while offset < chunk.bytes.len() {
                        if session.disposed.load(Ordering::Acquire)
                            || session.input_closed.load(Ordering::Acquire)
                        {
                            session.reset_write_queue();
                            return;
                        }
                        if let Some(expected) = chunk.expected_fg_pgid {
                            let current_fg = {
                                let master_guard =
                                    session.master.lock().unwrap_or_else(|e| e.into_inner());
                                let master_fd = master_guard.as_ref().map(|m| m.as_raw_fd());
                                process_inspect::foreground_pgrp(master_fd)
                            };
                            if current_fg != Some(expected) {
                                // Foreground group changed before this deferred fenced write completed; drop remaining bytes.
                                break;
                            }
                        }
                        match drain_file.write(&chunk.bytes[offset..]) {
                            Ok(0) => {
                                session.notify_input_closed("write_zero");
                                session.reset_write_queue();
                                return;
                            }
                            Ok(n) => {
                                offset += n;
                            }
                            Err(ref err) if err.kind() == io::ErrorKind::Interrupted => continue,
                            Err(ref err) if err.kind() == io::ErrorKind::WouldBlock => {
                                if !session.is_alive.load(Ordering::Acquire) {
                                    session.reset_write_queue();
                                    return;
                                }
                                // Keep polling indefinitely while alive (matching node-pty EAGAIN retries).
                                let mut pfd = libc::pollfd {
                                    fd: raw_fd,
                                    events: libc::POLLOUT,
                                    revents: 0,
                                };
                                // SAFETY: raw_fd is owned by `drain_file` for this entire thread's lifetime.
                                let _ =
                                    unsafe { libc::poll(&mut pfd, 1, WRITE_DRAIN_POLL_TIMEOUT_MS) };
                                if (pfd.revents & (libc::POLLHUP | libc::POLLERR | libc::POLLNVAL))
                                    != 0
                                {
                                    session.notify_input_closed("write_poll_hup");
                                    session.reset_write_queue();
                                    return;
                                }
                            }
                            Err(err) => {
                                session.notify_input_closed(&format!("write_failed: {err}"));
                                session.reset_write_queue();
                                return;
                            }
                        }
                    }
                }
            });
        if spawned.is_err() {
            self.reset_write_queue();
            self.notify_input_closed("write_drainer_spawn_failed");
        }
        spawned.is_ok()
    }

    fn reset_write_queue(&self) {
        let mut queue = self.write_queue.lock().unwrap_or_else(|e| e.into_inner());
        queue.chunks.clear();
        queue.queued_bytes = 0;
        queue.draining = false;
        queue.overflow_warned = false;
    }

    pub fn resize(&self, cols: u16, rows: u16) -> Result<(), String> {
        let cols = cols.max(1);
        let rows = rows.max(1);
        let guard = self.master.lock().unwrap_or_else(|e| e.into_inner());
        let Some(master) = guard.as_ref() else {
            return Ok(());
        };
        master.resize(cols, rows)?;
        let mut size_guard = self.size.lock().unwrap_or_else(|e| e.into_inner());
        *size_guard = (cols, rows);
        Ok(())
    }

    pub fn set_paused(&self, paused: bool) {
        let (lock, condvar) = &self.pause_gate;
        let mut state = lock.lock().unwrap_or_else(|e| e.into_inner());
        if paused && (state.closed || !self.is_alive.load(Ordering::Acquire)) {
            return;
        }
        state.paused = paused;
        if !paused {
            condvar.notify_all();
        }
    }

    pub fn signal(self: &Arc<Self>, signal_name: &str) -> Result<(), String> {
        if !self.is_alive.load(Ordering::Acquire) {
            return Ok(());
        }
        let sig = parse_unix_signal(signal_name)
            .ok_or_else(|| format!("unsupported signal: {signal_name}"))?;
        let target_pgrp = if matches!(
            sig,
            libc::SIGWINCH | libc::SIGINT | libc::SIGTSTP | libc::SIGQUIT
        ) {
            let master_guard = self.master.lock().unwrap_or_else(|e| e.into_inner());
            let master_fd = master_guard.as_ref().map(|m| m.as_raw_fd());
            process_inspect::foreground_pgrp(master_fd).filter(|&pgid| pgid > 1)
        } else {
            None
        };

        if let Some(pgrp) = target_pgrp {
            // SAFETY: signaling the live foreground process group (>1) of our owned PTY.
            let rc = unsafe { libc::kill(-pgrp, sig) };
            if rc == 0 {
                return Ok(());
            }
        }

        if let Some(pid) = self.pid {
            if self.pid_matches_identity(pid) {
                // SAFETY: signaling our verified child PID directly (matches node-pty semantics).
                let _ = unsafe { libc::kill(pid as libc::pid_t, sig) };
            }
        }
        Ok(())
    }

    pub fn kill(&self, signal_name: Option<&str>) {
        if !self.is_alive.load(Ordering::Acquire) {
            return;
        }
        let sig = signal_name
            .and_then(parse_unix_signal)
            .unwrap_or(libc::SIGHUP);
        if let Some(pid) = self.pid {
            if self.pid_matches_identity(pid) {
                // SAFETY: signaling our verified child PID directly (matching node-pty kill()).
                let _ = unsafe { libc::kill(pid as libc::pid_t, sig) };
            }
        }
    }

    fn kill_tree_for_dispose(&self, signal_name: Option<&str>) {
        if !self.is_alive.load(Ordering::Acquire) {
            return;
        }
        let sig = signal_name
            .and_then(parse_unix_signal)
            .unwrap_or(libc::SIGHUP);
        let fg_pgid = {
            let master_guard = self.master.lock().unwrap_or_else(|e| e.into_inner());
            let master_fd = master_guard.as_ref().map(|m| m.as_raw_fd());
            process_inspect::foreground_pgrp(master_fd).filter(|&pgid| pgid > 1)
        };
        if let Some(pgrp) = fg_pgid {
            if self.pid.map(|p| p as i32) != Some(pgrp) {
                // SAFETY: signaling the live foreground process group (>1) owned by this PTY.
                let _ = unsafe { libc::kill(-pgrp, sig) };
            }
        }
        if let Some(pid) = self.pid {
            if self.pid_matches_identity(pid) {
                // SAFETY: signaling our verified child process group during teardown.
                let rc = unsafe { libc::kill(-(pid as libc::pid_t), sig) };
                if rc != 0 {
                    // SAFETY: fallback to signaling our verified child PID directly.
                    let _ = unsafe { libc::kill(pid as libc::pid_t, sig) };
                }
            }
        }
    }

    pub fn inspect(&self) -> InspectResponse {
        let alive = self.is_alive();
        let observation = self.sample_foreground();
        let (fg_pgid, foreground_process, has_children, identity) = if let Some(sample) = observation {
            (
                Some(sample.identity.process.pid as i32),
                sample.foreground_process,
                sample.root_has_children,
                Some(sample.identity),
            )
        } else if alive {
            let fg_pgid = {
                let guard = self.master.lock().unwrap_or_else(|e| e.into_inner());
                let master_fd = guard.as_ref().map(|m| m.as_raw_fd());
                process_inspect::foreground_pgrp(master_fd)
            };
            let foreground_process =
                process_inspect::foreground_process_name_from_pgid(fg_pgid, self.pid);
            let has_children = self.pid.and_then(|pid| {
                process_inspect::has_child_processes_verified(pid, self.pid_start_identity)
            });
            (fg_pgid, foreground_process, has_children, None)
        } else {
            (None, None, Some(false), None)
        };

        InspectResponse {
            pty_id: self.pty_id,
            pid: self.pid,
            alive,
            fg_pgid,
            foreground_process,
            has_children,
            tty: self.pts_name.clone(),
            observation: identity,
        }
    }

    fn sample_foreground(&self) -> Option<ForegroundObservation> {
        if !self.is_alive() || self.disposed.load(Ordering::Acquire) {
            return None;
        }
        let root = ProcessIdentity {
            pid: self.pid?,
            start_identity: self.pid_start_identity?,
        };
        let master = self.master.lock().unwrap_or_else(|e| e.into_inner());
        let sample = process_inspect::sample_foreground(master.as_ref()?.as_raw_fd(), root)?;
        if !self.is_alive() || self.disposed.load(Ordering::Acquire) {
            return None;
        }
        Some(ForegroundObservation {
            identity: ForegroundIdentity {
                incarnation: self.incarnation,
                root,
                process: sample.process,
            },
            foreground_process: sample.name,
            root_has_children: sample.root_has_children,
        })
    }

    pub(crate) fn watch_foreground_exit(
        self: &Arc<Self>,
        epoch: u64,
        id: u64,
        expected: ForegroundIdentity,
        settled: impl FnOnce(bool) + Send + 'static,
    ) -> bool {
        if expected.process == expected.root || expected.incarnation != self.incarnation {
            return false;
        }
        let mut slot = self
            .foreground_watch
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        if slot
            .as_ref()
            .is_some_and(|current| current.epoch == epoch && current.identity == expected)
        {
            return false;
        }
        let matches = || {
            self.sample_foreground()
                .is_some_and(|sample| sample.identity == expected)
        };
        if !matches() {
            return false;
        }
        let Ok(watch) = ProcessExitWatch::register(expected.process.pid) else {
            return false;
        };
        // Register by PID, then prove the kernel watch did not bind to a recycled PID.
        if !matches() {
            return false;
        }
        let watch = Arc::new(watch);
        let worker_watch = Arc::clone(&watch);
        let session = Arc::clone(self);
        let result = std::thread::Builder::new()
            .name(format!("pty-fg-exit-{}", self.pty_id))
            .spawn(move || {
                let exited = worker_watch.wait();
                let mut slot = session
                    .foreground_watch
                    .lock()
                    .unwrap_or_else(|e| e.into_inner());
                let current = slot
                    .as_ref()
                    .is_some_and(|entry| Arc::ptr_eq(&entry.watch, &worker_watch));
                if current {
                    *slot = None;
                }
                drop(slot);
                settled(
                    exited
                        && current
                        && session.is_alive()
                        && !session.disposed.load(Ordering::Acquire)
                        && expected.root.matches(),
                );
            });
        if result.is_err() {
            return false;
        }
        let previous = slot.replace(RegisteredForegroundWatch {
            epoch,
            id,
            identity: expected,
            watch,
        });
        if let Some(previous) = previous {
            previous.watch.cancel();
        }
        true
    }

    pub(crate) fn cancel_foreground_watch_request(&self, epoch: u64, id: u64) {
        let registered = {
            let mut slot = self
                .foreground_watch
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            match slot.as_ref() {
                Some(watch) if watch.epoch == epoch && watch.id == id => slot.take(),
                _ => None,
            }
        };
        if let Some(registered) = registered {
            registered.watch.cancel();
        }
    }

    fn cancel_foreground_watch(&self) {
        let registered = self
            .foreground_watch
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .take();
        if let Some(registered) = registered {
            registered.watch.cancel();
        }
    }

    pub fn dispose(self: &Arc<Self>) {
        if self.hangup_for_dispose() && self.has_live_dispose_target() {
            schedule_unix_dispose_escalation(self);
        }
    }

    /// Disposes a cancelled spawn before I/O starts and reaps its child without emitting PTY events.
    pub fn dispose_cancelled_spawn(self: &Arc<Self>, pending_io: PendingSessionIo) {
        let PendingSessionIo {
            child,
            reader_file,
            emit_data,
        } = pending_io;
        // Do NOT lock self.writer before self.dispose(): a post-publish write before Shutdown could
        // hold self.writer in pty-wdrain until the master is closed and breaks the input pipe.
        drop(reader_file);
        drop(emit_data);
        {
            let mut state = self
                .io_start_state
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            *state = IoStartState::Started;
        }
        self.dispose();
        let session = Arc::clone(self);
        let spawned = std::thread::Builder::new()
            .name(format!("pty-reap-{}", self.pty_id))
            .spawn(move || {
                let _ = child.wait();
                session.is_alive.store(false, Ordering::Release);
            });
        if spawned.is_err() {
            // Avoid leaking a zombie or cancelling SIGKILL escalation when thread spawn fails.
            self.force_kill_after_dispose();
            self.reap_verified_unix_child_inline();
            self.is_alive.store(false, Ordering::Release);
        }
    }

    fn reap_verified_unix_child_inline(&self) {
        if let Some(pid) = self.pid.filter(|&p| p > 0) {
            if self.pid_matches_identity(pid) {
                let mut status: libc::c_int = 0;
                loop {
                    // SAFETY: pid is our verified child process; waitpid reaps it after SIGKILL.
                    let rc = unsafe { libc::waitpid(pid as libc::pid_t, &mut status, 0) };
                    if rc >= 0 || io::Error::last_os_error().kind() != io::ErrorKind::Interrupted {
                        break;
                    }
                }
            }
        }
    }

    fn snapshot_unix_fg_before_hangup(&self) {
        // Snapshot live foreground PGID + identity BEFORE drop_master() so 300ms SIGKILL
        // escalation can still terminate SIGHUP-ignoring foreground child process groups.
        let fg_pgid = {
            let master_guard = self.master.lock().unwrap_or_else(|e| e.into_inner());
            let master_fd = master_guard.as_ref().map(|m| m.as_raw_fd());
            process_inspect::foreground_pgrp(master_fd)
        };
        if let Some(pgrp) = fg_pgid.filter(|&p| p > 1) {
            if self.pid.map(|p| p as i32) != Some(pgrp) {
                let ident = process_inspect::process_start_identity(pgrp as u32);
                let mut snap = self
                    .dispose_fg_snapshot
                    .lock()
                    .unwrap_or_else(|e| e.into_inner());
                if snap.is_none() {
                    *snap = Some((pgrp, ident));
                }
            }
        }
    }

    /// Closes PTY handles and sends SIGHUP so shells can
    /// run HUP/EXIT traps and hang up background jobs before any SIGKILL survivor escalation.
    pub fn hangup_for_dispose(&self) -> bool {
        let deferred_to_start_io = {
            let mut state = self
                .io_start_state
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            match *state {
                IoStartState::NotStarted => {
                    *state = IoStartState::DisposedBeforeStart;
                    true
                }
                IoStartState::Starting => {
                    *state = IoStartState::DisposedWhileStarting;
                    true
                }
                IoStartState::DisposedBeforeStart | IoStartState::DisposedWhileStarting => {
                    return false
                }
                IoStartState::Started => false,
            }
        };
        if deferred_to_start_io {
            self.disposed.store(true, Ordering::Release);
            self.cancel_foreground_watch();
            {
                let (lock, condvar) = &self.pause_gate;
                let mut state = lock.lock().unwrap_or_else(|e| e.into_inner());
                state.paused = false;
                state.closed = true;
                condvar.notify_all();
            }
            self.wakeup.wake();
            if self.is_alive.load(Ordering::Acquire) {
                self.snapshot_unix_fg_before_hangup();
                self.kill_tree_for_dispose(Some("SIGHUP"));
            }
            // Defer dropping master (ClosePseudoConsole) until start_io() receives PendingSessionIo
            // and closes reader_file first via dispose_cancelled_spawn().
            return false;
        }
        self.disposed.store(true, Ordering::Release);
        self.cancel_foreground_watch();
        if self.handles_disposed.swap(true, Ordering::AcqRel) {
            return false;
        }
        {
            let (lock, condvar) = &self.pause_gate;
            let mut state = lock.lock().unwrap_or_else(|e| e.into_inner());
            state.paused = false;
            state.closed = true;
            condvar.notify_all();
        }
        self.wakeup.wake();

        if self.is_alive.load(Ordering::Acquire) {
            self.snapshot_unix_fg_before_hangup();
            self.kill_tree_for_dispose(Some("SIGHUP"));
        }

        {
            let mut writer = self.writer.lock().unwrap_or_else(|e| e.into_inner());
            *writer = None;
        }
        self.reset_write_queue();
        self.drop_master();
        true
    }

    fn drop_master(&self) {
        let old = self.master.lock().unwrap_or_else(|e| e.into_inner()).take();
        drop(old);
    }

    /// Returns true if either the root child or its snapshotted foreground child group is still live.
    fn has_live_dispose_target(&self) -> bool {
        if self.is_alive() {
            return true;
        }
        let snap = *self
            .dispose_fg_snapshot
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        let Some((pgrp, expected_ident)) = snap else {
            return false;
        };
        // Match force_kill_after_dispose(): once !is_alive, only escalate a foreground PGID whose
        // identity was verified, avoiding a 300ms no-op stall when expected_ident is None.
        let Some(exp) = expected_ident else {
            return false;
        };
        if process_inspect::process_start_identity(pgrp as u32) != Some(exp) {
            return false;
        }
        // SAFETY: signal 0 probes existence of the verified foreground process group without signaling.
        unsafe { libc::kill(-pgrp, 0) == 0 }
    }

    /// Escalates a previously hung-up session (and its snapshotted foreground child group) to SIGKILL.
    pub fn force_kill_after_dispose(&self) {
        let fg_snapshot = self
            .dispose_fg_snapshot
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .take();
        if let Some((pgrp, expected_ident)) = fg_snapshot {
            let safe_to_kill = match expected_ident {
                Some(exp) => process_inspect::process_start_identity(pgrp as u32) == Some(exp),
                None => self.is_alive.load(Ordering::Acquire),
            };
            if safe_to_kill {
                // SAFETY: signaling the verified snapshotted foreground child process group.
                let _ = unsafe { libc::kill(-pgrp, libc::SIGKILL) };
            }
        }
        if self.is_alive.load(Ordering::Acquire) {
            self.kill_tree_for_dispose(Some("SIGKILL"));
        }
    }

    fn pid_matches_identity(&self, pid: u32) -> bool {
        match self.pid_start_identity {
            Some(expected) => match process_inspect::process_start_identity(pid) {
                Some(current) => current == expected,
                // Setuid-root macOS login(1) returns EPERM on PROC_PIDTBSDINFO after execve;
                // while our waitpid thread has not reaped the child (is_alive == true), POSIX
                // guarantees the PID cannot be recycled.
                None => self.is_alive.load(Ordering::Acquire),
            },
            None => self.is_alive.load(Ordering::Acquire),
        }
    }

    fn wait_while_paused(&self) -> bool {
        let (lock, condvar) = &self.pause_gate;
        let mut state = lock.lock().unwrap_or_else(|e| e.into_inner());
        while state.paused && !state.closed {
            state = condvar.wait(state).unwrap_or_else(|e| e.into_inner());
        }
        !state.closed
    }

    fn notify_input_closed(&self, reason: &str) {
        if !self.input_closed.swap(true, Ordering::AcqRel)
            && !self.disposed.load(Ordering::Acquire)
            && self.is_alive.load(Ordering::Acquire)
        {
            (self.emit_event)(HostEvent::InputClosed {
                pty_id: self.pty_id,
                reason: reason.to_string(),
            });
        }
    }

    fn handle_child_exited(&self, exit_code: u32, signal: Option<u32>) {
        self.is_alive.store(false, Ordering::Release);
        self.cancel_foreground_watch();
        {
            // Unpause the reader so exit cannot stall in wait_while_paused()
            // (set_paused already rejects new pauses once !is_alive).
            let (lock, condvar) = &self.pause_gate;
            let mut state = lock.lock().unwrap_or_else(|e| e.into_inner());
            state.paused = false;
            condvar.notify_all();
        }
        self.wakeup.wake();
        let emit_now = {
            let mut coord = self.exit_coord.lock().unwrap_or_else(|e| e.into_inner());
            coord.child_exit = Some((exit_code, signal));
            if coord.reader_done && !coord.exit_emitted {
                coord.exit_emitted = true;
                Some((exit_code, signal))
            } else {
                None
            }
        };
        if let Some((code, sig)) = emit_now {
            self.finish_and_emit_exit(code, sig);
        }
    }

    fn handle_reader_done(&self) {
        if self.is_alive.load(Ordering::Acquire) {
            self.notify_input_closed("master_eof");
        }
        let emit_now = {
            let mut coord = self.exit_coord.lock().unwrap_or_else(|e| e.into_inner());
            coord.reader_done = true;
            if let Some((code, sig)) = coord.child_exit {
                if !coord.exit_emitted {
                    coord.exit_emitted = true;
                    Some((code, sig))
                } else {
                    None
                }
            } else {
                None
            }
        };
        if let Some((code, sig)) = emit_now {
            self.finish_and_emit_exit(code, sig);
        }
    }

    fn finish_and_emit_exit(&self, exit_code: u32, signal: Option<u32>) {
        {
            let mut writer = self.writer.lock().unwrap_or_else(|e| e.into_inner());
            *writer = None;
        }
        self.drop_master();
        (self.on_exit_cleanup)(self.pty_id, self as *const PtySession as usize);
        (self.emit_event)(HostEvent::Exit {
            pty_id: self.pty_id,
            exit_code,
            signal,
        });
        release_allocator_memory();
    }

    fn run_unix_reader(&self, mut reader_file: std::fs::File, emit_data: DataCallback) {
        let read_fd = reader_file.as_raw_fd();
        let wakeup_fd = self.wakeup.read_fd;
        let mut buf = vec![0u8; READ_BUF_SIZE];
        let mut post_exit_deadline: Option<Instant> = None;
        let mut post_exit_hard_deadline: Option<Instant> = None;

        loop {
            if self.disposed.load(Ordering::Acquire) {
                break;
            }
            if !self.wait_while_paused() {
                break;
            }

            let timeout_ms = if !self.is_alive.load(Ordering::Acquire) {
                let now = Instant::now();
                let hard =
                    *post_exit_hard_deadline.get_or_insert_with(|| now + POST_EXIT_DRAIN_MAX);
                let deadline = *post_exit_deadline
                    .get_or_insert_with(|| (now + POST_EXIT_DRAIN_GRACE).min(hard));
                let remaining = deadline.saturating_duration_since(now);
                if remaining.is_zero() {
                    break;
                }
                remaining.as_millis().min(50) as i32
            } else {
                -1
            };

            let mut pfds = [
                libc::pollfd {
                    fd: read_fd,
                    events: libc::POLLIN,
                    revents: 0,
                },
                libc::pollfd {
                    fd: wakeup_fd,
                    events: libc::POLLIN,
                    revents: 0,
                },
            ];
            // SAFETY: both FDs remain owned and open for the duration of this loop.
            let rc = unsafe { libc::poll(pfds.as_mut_ptr(), 2, timeout_ms) };
            if rc < 0 {
                let err = io::Error::last_os_error();
                if err.kind() == io::ErrorKind::Interrupted {
                    continue;
                }
                break;
            }
            if rc == 0 {
                if !self.is_alive.load(Ordering::Acquire) {
                    break;
                }
                continue;
            }
            if (pfds[1].revents & libc::POLLIN) != 0 {
                self.wakeup.drain();
            }
            if (pfds[0].revents & (libc::POLLIN | libc::POLLHUP | libc::POLLERR | libc::POLLNVAL))
                != 0
            {
                let mut eof = false;
                loop {
                    if self.disposed.load(Ordering::Acquire) {
                        eof = true;
                        break;
                    }
                    match reader_file.read(&mut buf) {
                        Ok(0) => {
                            eof = true;
                            break;
                        }
                        Ok(n) => {
                            let fg_pgid =
                                process_inspect::foreground_pgrp(Some(read_fd)).unwrap_or(0);
                            if fg_pgid > 0 {
                                self.last_fg_pgid.store(fg_pgid, Ordering::Release);
                            }
                            emit_data(self.pty_id, fg_pgid, &buf[..n]);
                            if !self.is_alive.load(Ordering::Acquire) {
                                let now = Instant::now();
                                let hard = *post_exit_hard_deadline
                                    .get_or_insert_with(|| now + POST_EXIT_DRAIN_MAX);
                                if now >= hard {
                                    eof = true;
                                    break;
                                }
                                post_exit_deadline = Some((now + POST_EXIT_DRAIN_GRACE).min(hard));
                            }
                            if !self.wait_while_paused() {
                                eof = true;
                                break;
                            }
                        }
                        Err(ref err) if err.kind() == io::ErrorKind::Interrupted => continue,
                        Err(ref err) if err.kind() == io::ErrorKind::WouldBlock => break,
                        Err(_) => {
                            eof = true;
                            break;
                        }
                    }
                }
                if eof {
                    break;
                }
            }
        }

        drop(reader_file);
        self.handle_reader_done();
    }

}

struct UnixDisposeReaperState {
    // Store strong Arcs so dispose_fg_snapshot survives if the shell exits on SIGHUP before 300ms.
    queue: Vec<(Instant, Arc<PtySession>)>,
    in_flight: usize,
    running: bool,
}

fn unix_dispose_reaper() -> &'static (Mutex<UnixDisposeReaperState>, Condvar) {
    use std::sync::OnceLock;
    static REAPER: OnceLock<(Mutex<UnixDisposeReaperState>, Condvar)> = OnceLock::new();
    REAPER.get_or_init(|| {
        (
            Mutex::new(UnixDisposeReaperState {
                queue: Vec::new(),
                in_flight: 0,
                running: false,
            }),
            Condvar::new(),
        )
    })
}

fn schedule_unix_dispose_escalation(session: &Arc<PtySession>) {
    let pair = unix_dispose_reaper();
    let deadline = Instant::now() + DISPOSE_HANGUP_GRACE;
    let fallback_kill = {
        let mut state = pair.0.lock().unwrap_or_else(|e| e.into_inner());
        state.queue.push((deadline, Arc::clone(session)));
        pair.1.notify_all();
        if !state.running {
            state.running = true;
            let spawned = std::thread::Builder::new()
                .name("pty-dispose-reaper".to_string())
                .spawn(move || loop {
                    let expired = {
                        let mut st = pair.0.lock().unwrap_or_else(|e| e.into_inner());
                        let now = Instant::now();
                        let mut expired = Vec::new();
                        let mut earliest: Option<Instant> = None;
                        let mut remaining = Vec::with_capacity(st.queue.len());
                        for (dl, s) in st.queue.drain(..) {
                            if !s.has_live_dispose_target() {
                                continue;
                            }
                            if now >= dl {
                                expired.push(s);
                            } else {
                                earliest = Some(earliest.map_or(dl, |e| e.min(dl)));
                                remaining.push((dl, s));
                            }
                        }
                        st.queue = remaining;
                        if expired.is_empty() {
                            let Some(target) = earliest else {
                                st.running = false;
                                pair.1.notify_all();
                                return;
                            };
                            let wait = target
                                .saturating_duration_since(now)
                                .min(Duration::from_millis(25));
                            let (next_st, _) = pair
                                .1
                                .wait_timeout(st, wait)
                                .unwrap_or_else(|e| e.into_inner());
                            drop(next_st);
                            continue;
                        }
                        st.in_flight += 1;
                        expired
                    };
                    for s in expired {
                        s.force_kill_after_dispose();
                    }
                    let mut st = pair.0.lock().unwrap_or_else(|e| e.into_inner());
                    st.in_flight = st.in_flight.saturating_sub(1);
                    pair.1.notify_all();
                });
            if spawned.is_err() {
                state.running = false;
                state.queue.pop().map(|(_, s)| s)
            } else {
                None
            }
        } else {
            None
        }
    };
    if let Some(s) = fallback_kill {
        s.force_kill_after_dispose();
    }
}

/// Drains all pending Unix dispose escalations plus `extra` sessions before bridge shutdown exits.
pub fn drain_pending_dispose_escalations(extra: &[Arc<PtySession>]) {
    let pair = unix_dispose_reaper();
    let extra_deadline = Instant::now() + DISPOSE_HANGUP_GRACE;
    let mut pending: Vec<(Instant, Arc<PtySession>)> = extra
        .iter()
        .map(|session| (extra_deadline, Arc::clone(session)))
        .collect();
    loop {
        {
            let mut st = pair.0.lock().unwrap_or_else(|e| e.into_inner());
            if !st.queue.is_empty() {
                pair.1.notify_all();
                pending.extend(std::mem::take(&mut st.queue));
            } else if pending.is_empty() {
                while st.in_flight > 0 && st.queue.is_empty() {
                    st = pair.1.wait(st).unwrap_or_else(|e| e.into_inner());
                }
                if st.queue.is_empty() {
                    break;
                }
                pending.extend(std::mem::take(&mut st.queue));
            }
        }
        let now = Instant::now();
        let mut next_wait: Option<Instant> = None;
        let mut still_waiting = Vec::with_capacity(pending.len());
        for (dl, s) in pending {
            if !s.has_live_dispose_target() {
                continue;
            }
            if now >= dl {
                s.force_kill_after_dispose();
            } else {
                next_wait = Some(next_wait.map_or(dl, |e| e.min(dl)));
                still_waiting.push((dl, s));
            }
        }
        pending = still_waiting;
        if let Some(target) = next_wait {
            let sleep_dur = target
                .saturating_duration_since(Instant::now())
                .min(Duration::from_millis(10));
            if !sleep_dur.is_zero() {
                std::thread::sleep(sleep_dur);
            }
        }
    }
}

fn parse_unix_signal(name: &str) -> Option<libc::c_int> {
    let trimmed = name.trim();
    if let Ok(num) = trimmed.parse::<libc::c_int>() {
        return (num > 0 && num < 64).then_some(num);
    }
    let normalized = trimmed.to_ascii_uppercase();
    let short = normalized.strip_prefix("SIG").unwrap_or(&normalized);
    match short {
        "HUP" => Some(libc::SIGHUP),
        "INT" => Some(libc::SIGINT),
        "QUIT" => Some(libc::SIGQUIT),
        "ABRT" => Some(libc::SIGABRT),
        "KILL" => Some(libc::SIGKILL),
        "USR1" => Some(libc::SIGUSR1),
        "USR2" => Some(libc::SIGUSR2),
        "PIPE" => Some(libc::SIGPIPE),
        "ALRM" => Some(libc::SIGALRM),
        "TERM" => Some(libc::SIGTERM),
        "CONT" => Some(libc::SIGCONT),
        "STOP" => Some(libc::SIGSTOP),
        "TSTP" => Some(libc::SIGTSTP),
        "WINCH" => Some(libc::SIGWINCH),
        _ => None,
    }
}

fn release_allocator_memory() {
    extern "C" {
        fn malloc_zone_pressure_relief(zone: *mut libc::c_void, goal: usize) -> usize;
    }
    // SAFETY: passing null zone asks macOS libmalloc to purge free pages across all zones.
    unsafe {
        let _ = malloc_zone_pressure_relief(std::ptr::null_mut(), 0);
    }
}

#[cfg(test)]
pub(crate) mod stalled_write_fixture {
    use super::*;

    pub(crate) fn session(pty_id: u32) -> Arc<PtySession> {
        Arc::new(PtySession {
            pty_id,
            pid: None,
            pid_start_identity: None,
            pts_name: None,
            incarnation: 1,
            foreground_watch: Mutex::new(None),
            last_fg_pgid: AtomicI32::new(0),
            writer: Mutex::new(Some(PtyWriter::open("/dev/null").unwrap())),
            write_queue: Mutex::new(WriteQueue {
                draining: true,
                ..WriteQueue::default()
            }),
            master: Mutex::new(None),
            size: Mutex::new((80, 24)),
            wakeup: WakeupPipe::new().unwrap(),
            dispose_fg_snapshot: Mutex::new(None),
            pause_gate: (Mutex::new(PauseState::default()), Condvar::new()),
            exit_coord: Mutex::new(ExitCoordination::default()),
            io_start_state: Mutex::new(IoStartState::NotStarted),
            is_alive: AtomicBool::new(true),
            input_closed: AtomicBool::new(false),
            disposed: AtomicBool::new(false),
            handles_disposed: AtomicBool::new(false),
            emit_event: Arc::new(|event| panic!("unexpected write event: {event:?}")),
            on_exit_cleanup: Arc::new(|_, _| {}),
        })
    }

    pub(crate) fn take(session: &PtySession) -> Option<Vec<u8>> {
        session.write_queue.lock().unwrap().take_next().map(|chunk| chunk.bytes)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::AtomicUsize;

    #[test]
    fn stalled_write_queue_rejects_whole_input_and_drains_in_order() {
        let file = PtyWriter::open("/dev/null").unwrap();
        let mut queue = WriteQueue {
            draining: true,
            ..WriteQueue::default()
        };
        let first = vec![b'A'; MAX_PENDING_WRITE_BYTES / 2];
        let boundary = vec![b'B'; MAX_PENDING_WRITE_BYTES - first.len()];
        let overflow = vec![b'X'; boundary.len() + 1];
        let next: &[u8] = b"next input";

        queue.enqueue(1, &file, &first, None, true, first.len()).unwrap();
        assert!(matches!(
            queue.enqueue(1, &file, &overflow, None, true, overflow.len()),
            Err(WriteFailure::QueueFull)
        ));
        queue.enqueue(1, &file, &boundary, None, true, boundary.len()).unwrap();
        assert_eq!(queue.queued_bytes, MAX_PENDING_WRITE_BYTES);
        assert!(matches!(
            queue.enqueue(1, &file, next, None, true, next.len()),
            Err(WriteFailure::QueueFull)
        ));

        assert!(queue.take_next().unwrap().bytes == first, "first chunk changed");
        queue.enqueue(1, &file, next, None, true, next.len()).unwrap();
        assert!(queue.take_next().unwrap().bytes == boundary, "boundary chunk changed");
        assert_eq!(queue.take_next().unwrap().bytes.as_slice(), next);
        assert!(queue.take_next().is_none());
        assert_eq!(queue.queued_bytes, 0);
    }

    #[test]
    fn write_queue_overflow_does_not_latch_input_closed_and_recovers_after_drain() {
        let input_closed_events = Arc::new(AtomicUsize::new(0));
        let input_closed_ref = Arc::clone(&input_closed_events);
        let output = Arc::new(Mutex::new(Vec::<u8>::new()));
        let output_ref = Arc::clone(&output);

        let req = SpawnRequest {
            pty_id: 9001,
            file: "/bin/sh".to_string(),
            args: vec![
                "-c".to_string(),
                // Pause reading so master writes saturate the kernel + 16 MiB userspace queue,
                // then drain all input quickly via grep until the post-recovery marker arrives.
                "stty raw -echo; echo READY; sleep 0.4; grep -m1 -q RECOVERED_OK && echo GOT:RECOVERED_OK".to_string(),
            ],
            cwd: None,
            env: None,
            name: Some("xterm-256color".to_string()),
            cols: 80,
            rows: 24,
        };

        let emit_data: DataCallback = Arc::new(move |_pty_id, _fg, bytes| {
            output_ref.lock().unwrap().extend_from_slice(bytes);
        });
        let emit_event: EventCallback = Arc::new(move |ev| {
            if let HostEvent::InputClosed { reason, .. } = ev {
                if reason == "write_queue_overflow" {
                    input_closed_ref.fetch_add(1, Ordering::SeqCst);
                }
            }
        });
        let on_cleanup: Arc<dyn Fn(u32, usize) + Send + Sync> = Arc::new(|_, _| {});

        let (session, _resp, pending) =
            PtySession::spawn(req, emit_data, emit_event, on_cleanup).expect("spawn failed");
        session.start_io(pending);

        // Wait for shell to set raw mode and print READY before flooding.
        let ready_deadline = Instant::now() + Duration::from_secs(5);
        while Instant::now() < ready_deadline {
            let text = String::from_utf8_lossy(&output.lock().unwrap()).into_owned();
            if text.contains("READY") {
                break;
            }
            std::thread::sleep(Duration::from_millis(10));
        }

        // Flood >18 MiB in 1 MiB newline-terminated chunks while the child is still sleeping.
        let mut chunk = vec![b'A'; 1024 * 1024];
        for i in (1023..chunk.len()).step_by(1024) {
            chunk[i] = b'\n';
        }
        let mut saw_overflow = false;
        for _ in 0..22 {
            if let Err(err) = session.write_raw(&chunk) {
                assert!(err.contains("write buffer full"), "unexpected error: {err}");
                saw_overflow = true;
                break;
            }
        }
        assert!(saw_overflow, "expected write queue to hit 16 MiB cap");
        assert!(
            !session.input_closed.load(Ordering::Acquire),
            "transient write_queue_overflow must NOT latch input_closed"
        );
        assert_eq!(
            input_closed_events.load(Ordering::SeqCst),
            0,
            "transient write_queue_overflow must NOT emit InputClosed event"
        );

        // Wait for the child to drain the queued bytes and recover below the 16 MiB cap.
        let drain_deadline = Instant::now() + Duration::from_secs(10);
        let mut recovered = false;
        while Instant::now() < drain_deadline {
            if session.write_raw(b"\nRECOVERED_OK\n").is_ok() {
                recovered = true;
                break;
            }
            std::thread::sleep(Duration::from_millis(25));
        }
        assert!(recovered, "write_raw should succeed again once drainer empties queue");

        let echo_deadline = Instant::now() + Duration::from_secs(10);
        let mut saw_marker = false;
        while Instant::now() < echo_deadline {
            let text = String::from_utf8_lossy(&output.lock().unwrap()).into_owned();
            if text.contains("GOT:RECOVERED_OK") {
                saw_marker = true;
                break;
            }
            std::thread::sleep(Duration::from_millis(25));
        }
        session.dispose();
        assert!(saw_marker, "PTY input must remain usable after write queue overflow");
        assert_eq!(input_closed_events.load(Ordering::SeqCst), 0);
    }
}
