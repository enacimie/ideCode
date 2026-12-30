use std::io::{BufRead, BufReader, Read};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{self, RecvTimeoutError};
use std::thread;
use std::time::{Duration, Instant};

use serde::Serialize;

use crate::core::adapter::{AdapterError, RunSpec};

#[cfg(unix)]
use std::os::unix::process::CommandExt;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Stream {
    Stdout,
    Stderr,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct RunOutcome {
    pub exit_code: Option<i32>,
    pub timed_out: bool,
    pub cancelled: bool,
}

enum Message {
    Line(Stream, String),
    Done,
}

pub const APPIMAGE_ENV_POLLUTION: &[&str] = &["PYTHONHOME", "PYTHONPATH", "LD_LIBRARY_PATH"];

/// Líneas en vuelo antes de aplicar contrapresión a la salida del proceso.
/// Si se supera, los hilos de lectura se bloquean y dejan de consumir el pipe.
const RUN_OUTPUT_BUFFER: usize = 1024;

/// Margen para drenar la salida tras matar el proceso.
const KILL_GRACE: Duration = Duration::from_secs(5);

/// Sondeo del bucle cuando hay cancelación: un programa silencioso debe
/// poder detenerse sin esperar a que produzca una línea o venza el timeout.
const CANCEL_POLL: Duration = Duration::from_millis(100);

pub fn sanitize_child_env(command: &mut Command) {
    if std::env::var_os("APPDIR").is_some() {
        strip_appimage_env(command);
    }
}

fn strip_appimage_env(command: &mut Command) {
    for key in APPIMAGE_ENV_POLLUTION {
        command.env_remove(key);
    }
}

pub fn run_streaming<F>(
    spec: &RunSpec,
    timeout: Option<Duration>,
    on_line: F,
) -> Result<RunOutcome, AdapterError>
where
    F: FnMut(Stream, String),
{
    run_streaming_inner(spec, timeout, None, on_line)
}

/// Como `run_streaming`, pero el proceso puede detenerse desde otro hilo
/// marcando `cancel`: el bucle lo comprueba al menos cada 100 ms.
pub fn run_streaming_cancellable<F>(
    spec: &RunSpec,
    timeout: Option<Duration>,
    cancel: &AtomicBool,
    on_line: F,
) -> Result<RunOutcome, AdapterError>
where
    F: FnMut(Stream, String),
{
    run_streaming_inner(spec, timeout, Some(cancel), on_line)
}

fn run_streaming_inner<F>(
    spec: &RunSpec,
    timeout: Option<Duration>,
    cancel: Option<&AtomicBool>,
    mut on_line: F,
) -> Result<RunOutcome, AdapterError>
where
    F: FnMut(Stream, String),
{
    let mut command = Command::new(&spec.program);
    command
        .args(&spec.args)
        .current_dir(&spec.cwd)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    sanitize_child_env(&mut command);
    for (key, value) in &spec.env {
        command.env(key, value);
    }
    #[cfg(unix)]
    command.process_group(0);

    let mut child = command.spawn().map_err(|error| {
        if error.kind() == std::io::ErrorKind::NotFound {
            AdapterError::ToolMissing {
                tool: spec.program.to_string_lossy().into_owned(),
                adapter: "el ejecutor".into(),
                hint: "Instala el intérprete o compilador del lenguaje del proyecto y asegúrate de que esté en el PATH.".into(),
            }
        } else {
            AdapterError::Io(error.to_string())
        }
    })?;

    let stdout = child.stdout.take().ok_or_else(|| {
        AdapterError::Io("No se pudo capturar la salida estándar del proceso hijo.".into())
    })?;
    let stderr = child.stderr.take().ok_or_else(|| {
        AdapterError::Io("No se pudo capturar la salida de error del proceso hijo.".into())
    })?;
    let (sender, receiver) = mpsc::sync_channel::<Message>(RUN_OUTPUT_BUFFER);
    let stderr_sender = sender.clone();
    let stdout_reader =
        thread::spawn(move || read_lines(BufReader::new(stdout), Stream::Stdout, sender));
    let stderr_reader =
        thread::spawn(move || read_lines(BufReader::new(stderr), Stream::Stderr, stderr_sender));

    let mut timed_out = false;
    let mut cancelled = false;
    let deadline = timeout.map(|duration| Instant::now() + duration);
    let mut finished = 0usize;
    let mut kill_grace: Option<Instant> = None;

    while finished < 2 {
        if timed_out || cancelled {
            // Tras matar el proceso, espera como máximo 5 s a que los
            // hilos de lectura terminen; después sale aunque se atasquen.
            let grace = kill_grace
                .map(|end| end.saturating_duration_since(Instant::now()))
                .unwrap_or(Duration::from_millis(100));
            if grace.is_zero() {
                break;
            }
            match receiver.recv_timeout(grace) {
                Ok(Message::Line(stream, line)) => on_line(stream, line),
                Ok(Message::Done) => finished += 1,
                Err(_) => break,
            }
            continue;
        }

        let remaining = deadline.map(|limit| limit.saturating_duration_since(Instant::now()));
        if remaining.is_some_and(|value| value.is_zero()) {
            timed_out = true;
            kill_tree(&mut child);
            kill_grace = Some(Instant::now() + KILL_GRACE);
            continue;
        }

        let wait = match (remaining, cancel) {
            (None, None) => {
                // Sin timeout ni cancelación: espera bloqueante real.
                match receiver.recv() {
                    Ok(Message::Line(stream, line)) => on_line(stream, line),
                    Ok(Message::Done) => finished += 1,
                    Err(_) => break,
                }
                continue;
            }
            (Some(value), None) => value,
            (value, Some(_)) => value.unwrap_or(CANCEL_POLL).min(CANCEL_POLL),
        };

        match receiver.recv_timeout(wait) {
            Ok(Message::Line(stream, line)) => on_line(stream, line),
            Ok(Message::Done) => finished += 1,
            Err(RecvTimeoutError::Timeout) => {
                if cancel.is_some_and(|flag| flag.load(Ordering::Relaxed)) {
                    cancelled = true;
                    kill_tree(&mut child);
                    kill_grace = Some(Instant::now() + KILL_GRACE);
                } else if deadline.is_some_and(|limit| Instant::now() >= limit) {
                    timed_out = true;
                    kill_tree(&mut child);
                    kill_grace = Some(Instant::now() + KILL_GRACE);
                }
            }
            Err(RecvTimeoutError::Disconnected) => break,
        }
    }

    // Si algún hilo de lectura sigue bloqueado esperando EOF (por ejemplo un
    // nieto que escapó del kill), no lo esperamos: desligarlo evita que el
    // comando se cuelgue indefinidamente. Solo unimos cuando ambos terminaron.
    if finished >= 2 {
        let _ = stdout_reader.join();
        let _ = stderr_reader.join();
    }

    // El hijo puede cerrar stdout/stderr y seguir vivo (p. ej. al daemonizarse):
    // los lectores terminarían pronto y un wait() bloqueante ignoraría el
    // timeout y la cancelación. Con deadline o cancel se sondea try_wait.
    let status = if deadline.is_none() && cancel.is_none() {
        child
            .wait()
            .map_err(|error| AdapterError::Io(error.to_string()))?
    } else {
        loop {
            match child.try_wait() {
                Ok(Some(status)) => break status,
                Ok(None) => {
                    if cancel.is_some_and(|flag| flag.load(Ordering::Relaxed)) {
                        cancelled = true;
                        kill_tree(&mut child);
                        break child
                            .wait()
                            .map_err(|error| AdapterError::Io(error.to_string()))?;
                    }
                    if deadline.is_some_and(|limit| Instant::now() >= limit) {
                        timed_out = true;
                        kill_tree(&mut child);
                        break child
                            .wait()
                            .map_err(|error| AdapterError::Io(error.to_string()))?;
                    }
                    thread::sleep(Duration::from_millis(20));
                }
                Err(error) => return Err(AdapterError::Io(error.to_string())),
            }
        }
    };

    Ok(RunOutcome {
        exit_code: status.code(),
        timed_out,
        cancelled,
    })
}

/// Timeout para compiladores: kotlinc en frío puede tardar mucho más que una
/// ejecución, pero nunca debe colgar el comando sin retorno.
pub const COMPILE_TIMEOUT: Duration = Duration::from_secs(120);

/// Ejecuta un proceso con timeout y recoge su salida completa por stream.
/// Pensado para compiladores, cuyos diagnósticos se parsean del texto.
pub fn run_collecting(
    spec: &RunSpec,
    timeout: Option<Duration>,
) -> Result<(String, String, RunOutcome), AdapterError> {
    let mut stdout = String::new();
    let mut stderr = String::new();
    let outcome = run_streaming(spec, timeout, |stream, line| {
        let target = match stream {
            Stream::Stdout => &mut stdout,
            Stream::Stderr => &mut stderr,
        };
        target.push_str(&line);
        target.push('\n');
    })?;
    Ok((stdout, stderr, outcome))
}

fn kill_tree(child: &mut Child) {
    #[cfg(unix)]
    {
        let pid = child.id() as i32;
        if pid > 0 {
            unsafe {
                libc::kill(-pid, libc::SIGKILL);
            }
        }
    }
    #[cfg(windows)]
    {
        // En Windows no existe el grupo de procesos de Unix y `Child::kill`
        // solo mata al proceso directo: los nietos heredarían los pipes y
        // bloquearían a los hilos de lectura. `taskkill /T` mata el árbol.
        let pid = child.id();
        if pid > 0 {
            let _ = Command::new("taskkill")
                .args(["/PID", &pid.to_string(), "/T", "/F"])
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .status();
        }
    }
    let _ = child.kill();
}

/// Una línea sin salto de más de 1 MiB se trocea: un programa que imprime
/// gigabytes de un tirón no debe agotar la memoria del IDE.
const MAX_LINE_BYTES: usize = 1 << 20;

fn read_lines<R: Read>(
    mut reader: BufReader<R>,
    stream: Stream,
    sender: mpsc::SyncSender<Message>,
) {
    let mut buffer: Vec<u8> = Vec::new();
    loop {
        let mut newline = false;
        let mut eof = false;
        while buffer.len() < MAX_LINE_BYTES {
            let available = match reader.fill_buf() {
                Ok(bytes) => bytes,
                Err(_) => {
                    eof = true;
                    break;
                }
            };
            if available.is_empty() {
                eof = true;
                break;
            }
            let window = &available[..available.len().min(MAX_LINE_BYTES - buffer.len())];
            match window.iter().position(|&byte| byte == b'\n') {
                Some(position) => {
                    buffer.extend_from_slice(&window[..position]);
                    reader.consume(position + 1);
                    newline = true;
                    break;
                }
                None => {
                    buffer.extend_from_slice(window);
                    let consumed = window.len();
                    reader.consume(consumed);
                }
            }
        }
        if newline && buffer.last() == Some(&b'\r') {
            buffer.pop();
        }
        if !buffer.is_empty() || newline {
            let line = String::from_utf8_lossy(&buffer).into_owned();
            if sender.send(Message::Line(stream, line)).is_err() {
                return;
            }
        }
        buffer.clear();
        if eof {
            break;
        }
    }
    let _ = sender.send(Message::Done);
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use std::path::PathBuf;

    #[test]
    fn strips_appimage_environment_for_children() {
        let mut command = Command::new("python3");
        command.env("PYTHONHOME", "/tmp/.mount_ide/usr/");
        command.env("PYTHONPATH", "/tmp/.mount_ide/usr/share/pyshared/");
        strip_appimage_env(&mut command);
        let removed: Vec<String> = command
            .get_envs()
            .filter(|(_, value)| value.is_none())
            .filter_map(|(key, _)| key.to_str().map(str::to_string))
            .collect();
        assert!(removed.contains(&"PYTHONHOME".to_string()));
        assert!(removed.contains(&"PYTHONPATH".to_string()));
        assert!(removed.contains(&"LD_LIBRARY_PATH".to_string()));
    }

    #[test]
    fn adapter_env_wins_over_the_sanitization() {
        let mut command = Command::new("python3");
        strip_appimage_env(&mut command);
        command.env("PYTHONPATH", "/aula/proyecto");
        let value = command
            .get_envs()
            .find(|(key, _)| key.to_str() == Some("PYTHONPATH"))
            .and_then(|(_, value)| value)
            .expect("PYTHONPATH del adaptador");
        assert_eq!(value, "/aula/proyecto");
    }

    fn shell(script: &str) -> RunSpec {
        RunSpec {
            program: PathBuf::from("sh"),
            args: vec!["-c".into(), script.into()],
            cwd: std::env::temp_dir(),
            env: Vec::new(),
        }
    }

    #[test]
    fn streams_standard_output_and_error() {
        let mut lines = Vec::new();
        let outcome = run_streaming(
            &shell("printf 'uno\\ndos\\n'; printf 'fallo\\n' 1>&2"),
            Some(Duration::from_secs(5)),
            |stream, line| lines.push((stream, line)),
        )
        .unwrap();

        assert_eq!(outcome.exit_code, Some(0));
        assert!(!outcome.timed_out);
        assert!(lines.contains(&(Stream::Stdout, "uno".to_string())));
        assert!(lines.contains(&(Stream::Stdout, "dos".to_string())));
        assert!(lines.contains(&(Stream::Stderr, "fallo".to_string())));
    }

    #[test]
    fn keeps_reading_after_invalid_utf8() {
        let mut lines = Vec::new();
        run_streaming(
            &shell("printf '\\377\\376\\n'; printf 'despues\\n'"),
            Some(Duration::from_secs(5)),
            |_, line| lines.push(line),
        )
        .unwrap();

        assert!(
            lines.iter().any(|line| line == "despues"),
            "la salida se cortó tras bytes no UTF-8: {lines:?}"
        );
    }

    #[test]
    fn reports_the_exit_code() {
        let outcome =
            run_streaming(&shell("exit 3"), Some(Duration::from_secs(5)), |_, _| {}).unwrap();
        assert_eq!(outcome.exit_code, Some(3));
        assert!(!outcome.timed_out);
    }

    #[test]
    fn splits_giant_lines_without_newlines() {
        let mut lines = Vec::new();
        let outcome = run_streaming(
            &shell("head -c 2097152 /dev/zero | tr '\\0' 'a'"),
            Some(Duration::from_secs(10)),
            |_, line| lines.push(line),
        )
        .unwrap();
        assert_eq!(outcome.exit_code, Some(0));
        assert!(lines.len() >= 2, "la línea gigante no se troceó");
        assert!(lines.iter().all(|line| line.len() <= MAX_LINE_BYTES));
        assert_eq!(lines.iter().map(|line| line.len()).sum::<usize>(), 2097152);
    }

    #[test]
    fn keeps_empty_lines_and_crlf_endings() {
        let mut lines = Vec::new();
        run_streaming(
            &shell("printf 'uno\\r\\n\\r\\ndos\\n'"),
            Some(Duration::from_secs(5)),
            |_, line| lines.push(line),
        )
        .unwrap();
        assert_eq!(lines, ["uno", "", "dos"]);
    }

    #[test]
    fn cancellation_stops_a_silent_process_quickly() {
        let flag = std::sync::Arc::new(AtomicBool::new(false));
        let trigger = flag.clone();
        thread::spawn(move || {
            thread::sleep(Duration::from_millis(300));
            trigger.store(true, Ordering::Relaxed);
        });
        let started = Instant::now();
        let outcome = run_streaming_cancellable(
            &shell("sleep 30"),
            Some(Duration::from_secs(30)),
            &flag,
            |_, _| {},
        )
        .unwrap();
        assert!(outcome.cancelled);
        assert!(!outcome.timed_out);
        assert!(
            started.elapsed() < Duration::from_secs(5),
            "la cancelación tardó {:?}",
            started.elapsed()
        );
    }

    #[test]
    fn cancellation_works_after_the_child_closes_its_pipes() {
        let flag = std::sync::Arc::new(AtomicBool::new(false));
        let trigger = flag.clone();
        thread::spawn(move || {
            thread::sleep(Duration::from_millis(300));
            trigger.store(true, Ordering::Relaxed);
        });
        let started = Instant::now();
        let outcome = run_streaming_cancellable(
            &shell("exec 1>&- 2>&-; sleep 30"),
            Some(Duration::from_secs(30)),
            &flag,
            |_, _| {},
        )
        .unwrap();
        assert!(outcome.cancelled);
        assert!(started.elapsed() < Duration::from_secs(5));
    }

    #[test]
    fn cancellation_works_without_a_timeout() {
        let flag = std::sync::Arc::new(AtomicBool::new(false));
        let trigger = flag.clone();
        thread::spawn(move || {
            thread::sleep(Duration::from_millis(300));
            trigger.store(true, Ordering::Relaxed);
        });
        let started = Instant::now();
        let outcome =
            run_streaming_cancellable(&shell("sleep 30"), None, &flag, |_, _| {}).unwrap();
        assert!(outcome.cancelled);
        assert!(started.elapsed() < Duration::from_secs(5));
    }

    #[test]
    fn timeout_still_applies_when_the_child_closes_its_pipes() {
        let started = Instant::now();
        let outcome = run_streaming(
            &shell("exec 1>&- 2>&-; sleep 30"),
            Some(Duration::from_millis(300)),
            |_, _| {},
        )
        .unwrap();
        assert!(outcome.timed_out);
        assert!(
            started.elapsed() < Duration::from_secs(5),
            "el timeout no se aplicó tras cerrarse los pipes: {:?}",
            started.elapsed()
        );
    }

    #[test]
    fn collecting_gathers_both_streams_and_the_exit_code() {
        let (stdout, stderr, outcome) = run_collecting(
            &shell("printf 'uno\\ndos\\n'; printf 'fallo\\n' 1>&2; exit 3"),
            Some(Duration::from_secs(5)),
        )
        .unwrap();
        assert_eq!(stdout, "uno\ndos\n");
        assert_eq!(stderr, "fallo\n");
        assert_eq!(outcome.exit_code, Some(3));
        assert!(!outcome.timed_out);
    }

    #[test]
    fn collecting_reports_timeouts() {
        let (_, _, outcome) =
            run_collecting(&shell("sleep 30"), Some(Duration::from_millis(200))).unwrap();
        assert!(outcome.timed_out);
    }

    #[test]
    fn kills_a_process_that_overruns_the_timeout() {
        let outcome = run_streaming(
            &shell("sleep 5"),
            Some(Duration::from_millis(200)),
            |_, _| {},
        )
        .unwrap();
        assert!(outcome.timed_out);
    }

    #[test]
    fn kills_the_whole_process_group_on_timeout() {
        let dir = std::env::temp_dir().join(format!("idecode-grupo-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let pidfile = dir.join("pid");

        let script = format!("sleep 30 & echo $! > {}; wait", pidfile.display());
        let outcome =
            run_streaming(&shell(&script), Some(Duration::from_millis(500)), |_, _| {}).unwrap();
        assert!(outcome.timed_out);

        let pid: i32 = std::fs::read_to_string(&pidfile)
            .unwrap()
            .trim()
            .parse()
            .expect("pid del nieto");
        let mut alive = true;
        for _ in 0..60 {
            alive = unsafe { libc::kill(pid, 0) } == 0;
            if !alive {
                break;
            }
            std::thread::sleep(Duration::from_millis(50));
        }
        assert!(
            !alive,
            "el proceso lanzado por el script sobrevivió al timeout"
        );

        let _ = std::fs::remove_dir_all(&dir);
    }
}

#[cfg(all(test, windows))]
mod windows_tests {
    use super::*;
    use std::path::PathBuf;

    #[test]
    fn streams_output_and_reports_the_exit_code() {
        let spec = RunSpec {
            program: PathBuf::from("cmd"),
            args: ["/C", "echo hola"]
                .iter()
                .map(|value| value.to_string())
                .collect(),
            cwd: std::env::temp_dir(),
            env: Vec::new(),
        };
        let mut lines = Vec::new();
        let outcome = run_streaming(&spec, Some(Duration::from_secs(15)), |stream, line| {
            if stream == Stream::Stdout {
                lines.push(line);
            }
        })
        .unwrap();
        assert_eq!(outcome.exit_code, Some(0));
        assert!(
            lines.iter().any(|line| line.contains("hola")),
            "salida inesperada: {lines:?}"
        );
    }

    #[test]
    fn returns_without_hanging_when_a_grandchild_keeps_the_pipe_open() {
        let spec = RunSpec {
            program: PathBuf::from("cmd"),
            args: ["/C", "start /B ping -n 30 127.0.0.1 & ping -n 30 127.0.0.1"]
                .iter()
                .map(|value| value.to_string())
                .collect(),
            cwd: std::env::temp_dir(),
            env: Vec::new(),
        };
        let started = std::time::Instant::now();
        let outcome = run_streaming(&spec, Some(Duration::from_millis(500)), |_, _| {}).unwrap();
        assert!(outcome.timed_out);
        assert!(
            started.elapsed() < Duration::from_secs(20),
            "run_streaming no debería colgarse con un nieto vivo"
        );
    }
}
