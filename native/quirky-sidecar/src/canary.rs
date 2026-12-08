use crate::protocol::{DeliveryHealthState, NdjsonEmitter};
use notify::{Config, Event, RecommendedWatcher, RecursiveMode, Watcher};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Condvar, Mutex};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};

const PROBE_INTERVAL: Duration = Duration::from_secs(15);
const PROBE_TIMEOUT: Duration = Duration::from_secs(5);
const RECENT_DELIVERY_SKIP: Duration = Duration::from_secs(10);
const MAX_CONSECUTIVE_MISSES: u32 = 2;
// Match the Node watcher canary: bound persistent stalls with a crash-fuse-limited restart.
const STALL_RESTART_AFTER: Duration = Duration::from_secs(15 * 60);
// Shared with parcel-watcher-child-launch.ts so planned stall restarts do not latch Node fallback.
const CANARY_STALL_RESTART_EXIT_CODE: i32 = 2;

#[derive(Debug, PartialEq, Eq)]
enum CanaryMissAction {
    Continue,
    EmitStalled,
    Restart(Duration),
}

struct CanaryProbeState {
    misses: u32,
    health: Option<DeliveryHealthState>,
    stall_started_at: Option<Instant>,
}

impl CanaryProbeState {
    fn new() -> Self {
        Self {
            misses: 0,
            health: None,
            stall_started_at: None,
        }
    }

    fn health(&self) -> Option<DeliveryHealthState> {
        self.health
    }

    fn on_disarmed(&mut self) -> Option<DeliveryHealthState> {
        self.misses = 0;
        self.stall_started_at = None;
        if self.health == Some(DeliveryHealthState::Stalled) {
            self.health = Some(DeliveryHealthState::Unknown);
            return Some(DeliveryHealthState::Unknown);
        }
        None
    }

    fn on_delivered(&mut self) -> Option<DeliveryHealthState> {
        self.misses = 0;
        self.stall_started_at = None;
        if self.health != Some(DeliveryHealthState::Healthy) {
            self.health = Some(DeliveryHealthState::Healthy);
            return Some(DeliveryHealthState::Healthy);
        }
        None
    }

    fn on_probe_error(&mut self) -> Option<DeliveryHealthState> {
        self.misses = 0;
        self.stall_started_at = None;
        if self.health != Some(DeliveryHealthState::Unknown) {
            self.health = Some(DeliveryHealthState::Unknown);
            return Some(DeliveryHealthState::Unknown);
        }
        None
    }

    fn on_missed(&mut self, now: Instant, restart_after: Duration) -> CanaryMissAction {
        self.misses = self.misses.saturating_add(1);
        if self.misses < MAX_CONSECUTIVE_MISSES {
            return CanaryMissAction::Continue;
        }
        let started = *self.stall_started_at.get_or_insert(now);
        let stalled_for = now.saturating_duration_since(started);
        if stalled_for >= restart_after {
            return CanaryMissAction::Restart(stalled_for);
        }
        if self.health != Some(DeliveryHealthState::Stalled) {
            self.health = Some(DeliveryHealthState::Stalled);
            return CanaryMissAction::EmitStalled;
        }
        CanaryMissAction::Continue
    }
}

struct CanaryHandles {
    probe_handle: Option<JoinHandle<()>>,
    watcher: Option<RecommendedWatcher>,
}

struct CanaryShared {
    live_subscriptions: usize,
    generation: u64,
    last_observed_gen: u64,
    probe_state: CanaryProbeState,
}

pub struct DeliveryCanary {
    shared: Arc<(Mutex<CanaryShared>, Condvar)>,
    last_delivery_ms: Arc<AtomicU64>,
    epoch: Instant,
    stop: Arc<AtomicBool>,
    emitter: NdjsonEmitter,
    handles: Mutex<CanaryHandles>,
}

pub enum CanaryStart {
    Disabled,
    Failed,
    Started(Arc<DeliveryCanary>),
}

impl DeliveryCanary {
    /// Starts the OS delivery canary if `QUIRKY_WATCHER_CANARY_DIR` is set and watchable.
    /// Distinguishes unconfigured (`Disabled`) from host-failed/broken (`Failed`).
    pub fn start(emitter: NdjsonEmitter) -> CanaryStart {
        if std::env::var("QUIRKY_WATCHER_CANARY_STATUS")
            .ok()
            .as_deref()
            == Some("failed")
        {
            return CanaryStart::Failed;
        }
        let Ok(dir_str) = std::env::var("QUIRKY_WATCHER_CANARY_DIR") else {
            return CanaryStart::Disabled;
        };
        if dir_str.trim().is_empty() {
            return CanaryStart::Disabled;
        }
        match Self::start_in_dir(PathBuf::from(dir_str), emitter) {
            Some(canary) => CanaryStart::Started(Arc::new(canary)),
            None => CanaryStart::Failed,
        }
    }

    fn start_in_dir(canary_dir: PathBuf, emitter: NdjsonEmitter) -> Option<Self> {
        if !canary_dir.is_dir() {
            return None;
        }
        let epoch = Instant::now();
        let shared = Arc::new((
            Mutex::new(CanaryShared {
                live_subscriptions: 0,
                generation: 0,
                last_observed_gen: 0,
                probe_state: CanaryProbeState::new(),
            }),
            Condvar::new(),
        ));
        let last_delivery_ms = Arc::new(AtomicU64::new(0));
        let canary_delivery_seq = Arc::new(AtomicU64::new(0));
        let stop = Arc::new(AtomicBool::new(false));

        let watcher = {
            let cb_delivery = last_delivery_ms.clone();
            let cb_seq = canary_delivery_seq.clone();
            let cb_shared = shared.clone();
            let cb_stop = stop.clone();
            let mut raw = RecommendedWatcher::new(
                move |res: notify::Result<Event>| {
                    if cb_stop.load(Ordering::Acquire) || res.is_err() {
                        return;
                    }
                    cb_delivery.store(elapsed_ms(epoch), Ordering::Release);
                    cb_seq.fetch_add(1, Ordering::AcqRel);
                    let (lock, cv) = &*cb_shared;
                    if let Ok(_g) = lock.lock() {
                        cv.notify_all();
                    }
                },
                Config::default(),
            )
            .ok()?;
            if raw.watch(&canary_dir, RecursiveMode::NonRecursive).is_err() {
                return None;
            }
            Some(raw)
        };

        let p_shared = shared.clone();
        let p_delivery = last_delivery_ms.clone();
        let p_seq = canary_delivery_seq.clone();
        let p_stop = stop.clone();
        let p_emitter = emitter.clone();
        let probe_handle =
            match thread::Builder::new()
                .name("quirky-canary".into())
                .spawn(move || {
                    run_canary_loop(
                        canary_dir, epoch, p_shared, p_delivery, p_seq, p_stop, p_emitter,
                    );
                }) {
                Ok(h) => Some(h),
                Err(_) => {
                    stop.store(true, Ordering::Release);
                    return None;
                }
            };

        Some(Self {
            shared,
            last_delivery_ms,
            epoch,
            stop,
            emitter,
            handles: Mutex::new(CanaryHandles {
                probe_handle,
                watcher,
            }),
        })
    }

    pub fn note_subscription_added(&self) {
        let (lock, cv) = &*self.shared;
        if let Ok(mut guard) = lock.lock() {
            let prev = guard.live_subscriptions;
            guard.live_subscriptions = prev.saturating_add(1);
            if prev == 0 {
                cv.notify_all();
            }
        }
    }

    pub fn note_subscription_removed(&self) {
        let (lock, cv) = &*self.shared;
        if let Ok(mut guard) = lock.lock() {
            if guard.live_subscriptions == 0 {
                return;
            }
            guard.live_subscriptions -= 1;
            if guard.live_subscriptions == 0 {
                // Atomically bump generation and reset miss/stall state so an immediate rearm
                // between probes never inherits stale misses from the disarmed generation.
                guard.generation = guard.generation.wrapping_add(1);
                if let Some(next) = guard.probe_state.on_disarmed() {
                    self.emitter.set_canary_health(next);
                }
                cv.notify_all();
            }
        }
    }

    pub fn note_native_delivery(&self) {
        self.last_delivery_ms
            .store(elapsed_ms(self.epoch), Ordering::Release);
    }

    pub fn shutdown(&self) {
        self.stop.store(true, Ordering::Release);
        {
            let (lock, cv) = &*self.shared;
            if let Ok(_g) = lock.lock() {
                cv.notify_all();
            }
        }
        let Ok(mut handles) = self.handles.lock() else {
            return;
        };
        handles.watcher = None;
        if let Some(handle) = handles.probe_handle.take() {
            let _ = handle.join();
        }
    }
}

fn elapsed_ms(epoch: Instant) -> u64 {
    (epoch.elapsed().as_millis().min(u64::MAX as u128) as u64).max(1)
}

fn run_canary_loop(
    canary_dir: PathBuf,
    epoch: Instant,
    shared: Arc<(Mutex<CanaryShared>, Condvar)>,
    last_delivery_ms: Arc<AtomicU64>,
    canary_delivery_seq: Arc<AtomicU64>,
    stop: Arc<AtomicBool>,
    emitter: NdjsonEmitter,
) {
    let probe_path = canary_dir.join("quirky-sidecar-canary.probe");
    let mut seq: u64 = 0;
    let (lock, cv) = &*shared;

    while !stop.load(Ordering::Acquire) {
        let (gen_before, is_healthy) = {
            let Ok(mut guard) = lock.lock() else {
                return;
            };
            if guard.live_subscriptions == 0 {
                if let Some(next) = guard.probe_state.on_disarmed() {
                    emitter.set_canary_health(next);
                }
                if !stop.load(Ordering::Acquire) && guard.live_subscriptions == 0 {
                    let _ = cv.wait_timeout(guard, PROBE_INTERVAL);
                }
                continue;
            }
            if guard.generation != guard.last_observed_gen {
                guard.last_observed_gen = guard.generation;
                if let Some(next) = guard.probe_state.on_disarmed() {
                    emitter.set_canary_health(next);
                }
            }
            (
                guard.generation,
                guard.probe_state.health() == Some(DeliveryHealthState::Healthy),
            )
        };

        let now_ms = elapsed_ms(epoch);
        let last_ms = last_delivery_ms.load(Ordering::Acquire);
        // If real native events recently proved delivery and we are already healthy, skip disk write.
        if is_healthy
            && last_ms > 0
            && now_ms.saturating_sub(last_ms) < RECENT_DELIVERY_SKIP.as_millis() as u64
        {
            if let Ok(guard) = lock.lock() {
                if !stop.load(Ordering::Acquire) {
                    let _ = cv.wait_timeout(guard, PROBE_INTERVAL);
                }
            }
            continue;
        }

        seq = seq.wrapping_add(1);
        let before_seq = canary_delivery_seq.load(Ordering::Acquire);
        let before_ms = last_delivery_ms.load(Ordering::Acquire);
        if std::fs::write(&probe_path, seq.to_string()).is_err() {
            // Do not keep advertising obsolete `healthy` when the canary probe cannot write.
            if let Ok(mut guard) = lock.lock() {
                if guard.live_subscriptions > 0 && guard.generation == gen_before {
                    if let Some(next) = guard.probe_state.on_probe_error() {
                        emitter.set_canary_health(next);
                    }
                }
                if !stop.load(Ordering::Acquire) {
                    let _ = cv.wait_timeout(guard, PROBE_INTERVAL);
                }
            }
            continue;
        }

        let deadline = Instant::now() + PROBE_TIMEOUT;
        let mut delivered = false;
        while !stop.load(Ordering::Acquire) {
            let Ok(guard) = lock.lock() else {
                return;
            };
            if canary_delivery_seq.load(Ordering::Acquire) > before_seq
                || last_delivery_ms.load(Ordering::Acquire) > before_ms
            {
                delivered = true;
                break;
            }
            if stop.load(Ordering::Acquire)
                || guard.live_subscriptions == 0
                || guard.generation != gen_before
            {
                break;
            }
            let remaining = deadline.saturating_duration_since(Instant::now());
            if remaining.is_zero() {
                break;
            }
            let _ = cv.wait_timeout(guard, remaining);
        }

        if stop.load(Ordering::Acquire) {
            break;
        }
        // Check generation AND publish health atomically under the shared lock so disarm/rearm
        // races can never publish a stale generation's result or leak misses across generations.
        let restart_after_secs: Option<u64> = {
            let Ok(mut guard) = lock.lock() else {
                return;
            };
            if guard.live_subscriptions == 0 || guard.generation != gen_before {
                continue;
            }
            if delivered {
                if let Some(next) = guard.probe_state.on_delivered() {
                    emitter.set_canary_health(next);
                }
                None
            } else {
                match guard
                    .probe_state
                    .on_missed(Instant::now(), STALL_RESTART_AFTER)
                {
                    CanaryMissAction::Continue => None,
                    CanaryMissAction::EmitStalled => {
                        emitter.set_canary_health(DeliveryHealthState::Stalled);
                        None
                    }
                    CanaryMissAction::Restart(stalled_for) => Some(stalled_for.as_secs()),
                }
            }
        };
        if let Some(secs) = restart_after_secs {
            let _ = std::fs::remove_file(&probe_path);
            let Ok(guard) = lock.lock() else {
                return;
            };
            if !stop.load(Ordering::Acquire)
                && guard.live_subscriptions > 0
                && guard.generation == gen_before
            {
                eprintln!(
                    "[quirky-sidecar] event delivery wedged (stalled for {secs}s); restarting watcher process"
                );
                std::process::exit(CANARY_STALL_RESTART_EXIT_CODE);
            }
            continue;
        }

        if let Ok(guard) = lock.lock() {
            if !stop.load(Ordering::Acquire) {
                let _ = cv.wait_timeout(guard, PROBE_INTERVAL);
            }
        }
    }
    let _ = std::fs::remove_file(&probe_path);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn persistent_stall_emits_stalled_then_triggers_restart() {
        let mut state = CanaryProbeState::new();
        let t0 = Instant::now();

        assert_eq!(
            state.on_missed(t0, STALL_RESTART_AFTER),
            CanaryMissAction::Continue
        );
        assert_eq!(
            state.on_missed(t0 + Duration::from_secs(20), STALL_RESTART_AFTER),
            CanaryMissAction::EmitStalled
        );
        assert_eq!(state.health(), Some(DeliveryHealthState::Stalled));

        // Still below restart threshold: stay stalled without duplicate emissions.
        assert_eq!(
            state.on_missed(
                t0 + Duration::from_secs(20) + Duration::from_secs(600),
                STALL_RESTART_AFTER
            ),
            CanaryMissAction::Continue
        );

        // Once STALL_RESTART_AFTER elapses since stall start, trigger restart.
        let restart_at = t0 + Duration::from_secs(20) + STALL_RESTART_AFTER;
        assert_eq!(
            state.on_missed(restart_at, STALL_RESTART_AFTER),
            CanaryMissAction::Restart(STALL_RESTART_AFTER)
        );
    }

    #[test]
    fn recovery_and_disarm_reset_stall_timer() {
        let mut state = CanaryProbeState::new();
        let t0 = Instant::now();

        assert_eq!(
            state.on_missed(t0, STALL_RESTART_AFTER),
            CanaryMissAction::Continue
        );
        assert_eq!(
            state.on_missed(t0 + Duration::from_secs(20), STALL_RESTART_AFTER),
            CanaryMissAction::EmitStalled
        );
        assert_eq!(state.on_delivered(), Some(DeliveryHealthState::Healthy));
        assert_eq!(state.on_delivered(), None);

        // A later stall gets a fresh restart window.
        let t1 = t0 + STALL_RESTART_AFTER + Duration::from_secs(60);
        assert_eq!(
            state.on_missed(t1, STALL_RESTART_AFTER),
            CanaryMissAction::Continue
        );
        assert_eq!(
            state.on_missed(t1 + Duration::from_secs(20), STALL_RESTART_AFTER),
            CanaryMissAction::EmitStalled
        );

        // Disarming while stalled clears stall state to unknown and resets the timer.
        assert_eq!(state.on_disarmed(), Some(DeliveryHealthState::Unknown));
        assert_eq!(state.on_disarmed(), None);
        assert_eq!(state.health(), Some(DeliveryHealthState::Unknown));
    }
}
