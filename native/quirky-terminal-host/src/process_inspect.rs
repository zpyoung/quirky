use std::os::unix::io::RawFd;

extern "C" {
    fn proc_name(pid: libc::c_int, buffer: *mut libc::c_void, buffersize: u32) -> libc::c_int;
    fn proc_listchildpids(
        ppid: libc::c_int,
        buffer: *mut libc::c_void,
        buffersize: libc::c_int,
    ) -> libc::c_int;
}

pub fn process_name_for_pid(pid: u32) -> Option<String> {
    if pid == 0 || pid > i32::MAX as u32 {
        return None;
    }
    let mut buf = [0u8; 256];
    // SAFETY: proc_name writes a NUL-terminated process name into buf up to buffersize bytes.
    let len = unsafe {
        proc_name(
            pid as libc::c_int,
            buf.as_mut_ptr().cast::<libc::c_void>(),
            buf.len() as u32,
        )
    };
    if len <= 0 {
        return None;
    }
    let slice = &buf[..(len as usize).min(buf.len())];
    let nul = slice.iter().position(|&b| b == 0).unwrap_or(slice.len());
    let name = String::from_utf8_lossy(&slice[..nul]).trim().to_string();
    (!name.is_empty()).then_some(name)
}

pub fn has_child_processes_verified(pid: u32, expected_identity: Option<u64>) -> Option<bool> {
    if pid == 0 || pid > i32::MAX as u32 {
        return None;
    }
    let before = process_start_identity(pid)?;
    if expected_identity.is_some_and(|exp| before != exp) {
        return None;
    }
    let mut child_pids = [0i32; 4];
    // SAFETY: proc_listchildpids writes up to buffersize bytes of pid_t entries and returns count or -1.
    let count = unsafe {
        proc_listchildpids(
            pid as libc::c_int,
            child_pids.as_mut_ptr().cast::<libc::c_void>(),
            std::mem::size_of_val(&child_pids) as libc::c_int,
        )
    };
    if count < 0 {
        return None;
    }
    let after = process_start_identity(pid)?;
    (before == after).then_some(count > 0)
}

pub fn process_start_identity(pid: u32) -> Option<u64> {
    if pid == 0 || pid > i32::MAX as u32 {
        return None;
    }
    // SAFETY: proc_bsdinfo is a plain C struct valid when zero-initialized.
    let mut info: libc::proc_bsdinfo = unsafe { std::mem::zeroed() };
    let size = std::mem::size_of::<libc::proc_bsdinfo>() as libc::c_int;
    // SAFETY: proc_pidinfo writes at most `size` bytes into `info` for PROC_PIDTBSDINFO.
    let rc = unsafe {
        libc::proc_pidinfo(
            pid as libc::c_int,
            libc::PROC_PIDTBSDINFO,
            0,
            (&mut info as *mut libc::proc_bsdinfo).cast::<libc::c_void>(),
            size,
        )
    };
    if rc < size {
        return None;
    }
    Some(
        info.pbi_start_tvsec
            .wrapping_mul(1_000_000)
            .wrapping_add(info.pbi_start_tvusec),
    )
}

pub fn foreground_pgrp(master_fd: Option<RawFd>) -> Option<i32> {
    let fd = master_fd?;
    // SAFETY: fd is a live PTY master descriptor held under the session's master mutex.
    let pgrp = unsafe { libc::tcgetpgrp(fd) };
    (pgrp > 0).then_some(pgrp)
}

pub fn foreground_process_name_from_pgid(
    fg_pgid: Option<i32>,
    shell_pid: Option<u32>,
) -> Option<String> {
    if let Some(pgrp) = fg_pgid {
        if let Some(name) = process_name_for_pid(pgrp as u32) {
            return Some(name);
        }
        if shell_pid.is_some_and(|sp| sp as i32 != pgrp) {
            return None;
        }
    }
    shell_pid.and_then(process_name_for_pid)
}

pub fn pty_slave_path(master_fd: RawFd) -> Option<String> {
    let mut buf = [0u8; 128];
    // SAFETY: TIOCPTYGNAME writes a NUL-terminated slave device path (<= 128 bytes) into `buf`.
    let rc = unsafe { libc::ioctl(master_fd, libc::TIOCPTYGNAME as libc::c_ulong, buf.as_mut_ptr()) };
    if rc < 0 {
        return None;
    }
    let nul = buf.iter().position(|&b| b == 0).unwrap_or(buf.len());
    let name = std::str::from_utf8(&buf[..nul]).ok()?.trim();
    (!name.is_empty()).then(|| name.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn inspects_current_process() {
        let pid = std::process::id();
        assert!(process_name_for_pid(pid).is_some());
        let start = process_start_identity(pid);
        assert!(start.is_some());
        assert_eq!(start, process_start_identity(pid));
    }
}
