use std::io;
use std::os::fd::{AsRawFd, FromRawFd, OwnedFd};
use std::ptr;

pub(crate) struct ProcessExitWatch {
    queue: OwnedFd,
    pid: u32,
}

impl ProcessExitWatch {
    pub(crate) fn register(pid: u32) -> io::Result<Self> {
        // SAFETY: kqueue returns a new descriptor, or -1 on failure.
        let fd = unsafe { libc::kqueue() };
        if fd < 0 {
            return Err(io::Error::last_os_error());
        }
        // SAFETY: fd is newly owned and still open.
        let queue = unsafe { OwnedFd::from_raw_fd(fd) };
        // SAFETY: F_SETFD sets flags on the descriptor owned by queue.
        if unsafe { libc::fcntl(fd, libc::F_SETFD, libc::FD_CLOEXEC) } < 0 {
            return Err(io::Error::last_os_error());
        }
        let watch = Self { queue, pid };
        watch.change(0, libc::EVFILT_USER, libc::EV_ADD, 0)?;
        watch.change(
            pid as usize,
            libc::EVFILT_PROC,
            libc::EV_ADD | libc::EV_ONESHOT,
            libc::NOTE_EXIT,
        )?;
        Ok(watch)
    }

    pub(crate) fn cancel(&self) {
        let _ = self.change(0, libc::EVFILT_USER, 0, libc::NOTE_TRIGGER);
    }

    pub(crate) fn wait(&self) -> bool {
        loop {
            // SAFETY: kevent is a plain C struct; it is read only after a successful wait.
            let mut event: libc::kevent = unsafe { std::mem::zeroed() };
            // SAFETY: queue is open and event is writable for one event.
            let count = unsafe {
                libc::kevent(
                    self.queue.as_raw_fd(),
                    ptr::null(),
                    0,
                    &mut event,
                    1,
                    ptr::null(),
                )
            };
            if count == 1 {
                return event.filter == libc::EVFILT_PROC
                    && event.ident == self.pid as usize
                    && event.flags & libc::EV_ERROR == 0
                    && event.fflags & libc::NOTE_EXIT != 0;
            }
            if io::Error::last_os_error().kind() != io::ErrorKind::Interrupted {
                return false;
            }
        }
    }

    fn change(&self, ident: usize, filter: i16, flags: u16, fflags: u32) -> io::Result<()> {
        let event = libc::kevent {
            ident,
            filter,
            flags,
            fflags,
            data: 0,
            udata: ptr::null_mut(),
        };
        loop {
            // SAFETY: queue is open and event is readable for one change.
            if unsafe {
                libc::kevent(
                    self.queue.as_raw_fd(),
                    &event,
                    1,
                    ptr::null_mut(),
                    0,
                    ptr::null(),
                )
            } == 0
            {
                return Ok(());
            }
            let error = io::Error::last_os_error();
            if error.kind() != io::ErrorKind::Interrupted {
                return Err(error);
            }
        }
    }
}
