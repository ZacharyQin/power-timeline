use crate::util::{Error, Result, error};
use std::{
    io::Read,
    os::{fd::AsRawFd, unix::process::CommandExt},
    process::{Command, Stdio},
    time::{Duration, Instant},
};

fn nonblocking(fd: std::os::fd::RawFd) -> Result<()> {
    // SAFETY: fd is a live owned pipe descriptor; these calls only change its flags.
    let flags = unsafe { libc::fcntl(fd, libc::F_GETFL) };
    if flags < 0 || unsafe { libc::fcntl(fd, libc::F_SETFL, flags | libc::O_NONBLOCK) } < 0 {
        return Err(std::io::Error::last_os_error().into());
    }
    Ok(())
}
pub fn command(
    arguments: &[String],
    timeout: Duration,
    check: bool,
    limit: usize,
) -> Result<String> {
    if arguments.is_empty() {
        return error("missing command");
    }
    let output = command_bytes(arguments, timeout, check, limit)?;
    String::from_utf8(output).map_err(|e| Error(e.to_string()))
}
pub fn command_bytes(
    arguments: &[String],
    timeout: Duration,
    check: bool,
    limit: usize,
) -> Result<Vec<u8>> {
    if arguments.is_empty() {
        return error("missing command");
    }
    let mut builder = Command::new(&arguments[0]);
    builder
        .args(&arguments[1..])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .process_group(0);
    builder
        .env_remove("PYTHONHOME")
        .env_remove("PYTHONPATH")
        .env_remove("LD_LIBRARY_PATH_ORIG");
    if let Some(original) = std::env::var_os("LD_LIBRARY_PATH_ORIG") {
        builder.env("LD_LIBRARY_PATH", original);
    } else {
        builder.env_remove("LD_LIBRARY_PATH");
    }
    let mut child = builder.spawn()?;
    let result = (|| {
        let mut stdout = child
            .stdout
            .take()
            .ok_or_else(|| Error("missing child stdout".into()))?;
        let mut stderr = child
            .stderr
            .take()
            .ok_or_else(|| Error("missing child stderr".into()))?;
        nonblocking(stdout.as_raw_fd())?;
        nonblocking(stderr.as_raw_fd())?;
        let mut out = Vec::new();
        let mut err = Vec::new();
        let mut closed = [false, false];
        let deadline = Instant::now() + timeout;
        let mut status = None;
        loop {
            for (index, stream, bytes, max) in [
                (0, &mut stdout as &mut dyn Read, &mut out, limit),
                (1, &mut stderr as &mut dyn Read, &mut err, 65536),
            ] {
                if closed[index] {
                    continue;
                }
                let mut buffer = [0; 8192];
                loop {
                    match stream.read(&mut buffer) {
                        Ok(0) => {
                            closed[index] = true;
                            break;
                        }
                        Ok(n) => {
                            if bytes.len() + n > max {
                                return error("System command output exceeds its limit");
                            }
                            bytes.extend_from_slice(&buffer[..n]);
                        }
                        Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => break,
                        Err(e) if e.kind() == std::io::ErrorKind::Interrupted => continue,
                        Err(e) => return Err(e.into()),
                    }
                }
            }
            if status.is_none() {
                status = child.try_wait()?;
            }
            if let Some(status) = status {
                if closed.iter().all(|v| *v) {
                    if check && !status.success() {
                        let message = String::from_utf8_lossy(&err)
                            .trim()
                            .chars()
                            .take(512)
                            .collect::<String>();
                        return error(if message.is_empty() {
                            format!("{} failed ({status})", arguments[0])
                        } else {
                            message
                        });
                    }
                    return Ok(out);
                }
            }
            if Instant::now() >= deadline {
                return error("System command timed out");
            }
            let mut fds = [
                libc::pollfd {
                    fd: stdout.as_raw_fd(),
                    events: libc::POLLIN,
                    revents: 0,
                },
                libc::pollfd {
                    fd: stderr.as_raw_fd(),
                    events: libc::POLLIN,
                    revents: 0,
                },
            ];
            if closed[0] {
                fds[0].fd = -1;
            }
            if closed[1] {
                fds[1].fd = -1;
            }
            // SAFETY: fds contains valid pipe descriptors or poll's disabled -1 values.
            let polled = unsafe { libc::poll(fds.as_mut_ptr(), 2, 20) };
            if polled < 0
                && std::io::Error::last_os_error().kind() != std::io::ErrorKind::Interrupted
            {
                return Err(std::io::Error::last_os_error().into());
            }
        }
    })();
    if result.is_err() {
        // The private process group is owned by this invocation, never an inherited host group.
        unsafe {
            libc::kill(-(child.id() as i32), libc::SIGKILL);
        }
        if matches!(child.try_wait(), Ok(None)) {
            let _ = child.kill();
        }
        let _ = child.wait();
    }
    result
}
pub fn words(value: &str) -> Result<Vec<String>> {
    let mut result = Vec::new();
    let mut current = String::new();
    let mut quote = None;
    let mut active = false;
    let mut chars = value.chars();
    while let Some(c) = chars.next() {
        if let Some(q) = quote {
            if c == q {
                quote = None;
            } else if c == '\\' && q == '"' {
                current.push(
                    chars
                        .next()
                        .ok_or_else(|| Error("incomplete quoted response".into()))?,
                );
            } else {
                current.push(c);
            }
        } else if c == '\'' || c == '"' {
            quote = Some(c);
            active = true;
        } else if c == '\\' {
            current.push(
                chars
                    .next()
                    .ok_or_else(|| Error("incomplete response escape".into()))?,
            );
            active = true;
        } else if c.is_whitespace() {
            if active {
                result.push(std::mem::take(&mut current));
                active = false;
            }
        } else {
            current.push(c);
            active = true;
        }
    }
    if quote.is_some() {
        return error("incomplete quoted response");
    }
    if active {
        result.push(current);
    }
    Ok(result)
}
