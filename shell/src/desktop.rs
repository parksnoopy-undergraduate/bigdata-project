//! Wry/Tao shell. The bundled Leptos UI and native DSH backend share an origin.
//! No remote document receives an arbitrary-command IPC bridge.

use std::{
    error::Error,
    fs,
    io::{BufRead, BufReader, Read},
    path::{Path, PathBuf},
    process::{Child, ChildStdin, Command, Stdio},
    thread,
    time::{Duration, Instant},
};
use tao::{
    dpi::LogicalSize,
    event::{Event, StartCause, WindowEvent},
    event_loop::{ControlFlow, EventLoopBuilder},
    window::WindowBuilder,
};
use url::Url;
use wry::{WebView, WebViewBuilder};
#[cfg(target_os = "linux")]
use {tao::platform::unix::WindowExtUnix, wry::WebViewBuilderExtUnix};

static ASSETS: &[(&str, &[u8])] = include!(concat!(env!("OUT_DIR"), "/assets.rs"));

enum UserEvent {
    Started(Result<Backend, String>),
    Ready,
}

struct Backend {
    child: Child,
    input: Option<ChildStdin>,
    _assets: tempfile::TempDir,
    url: Url,
}

impl Drop for Backend {
    fn drop(&mut self) {
        self.input.take();
        let until = Instant::now() + Duration::from_secs(8);
        while Instant::now() < until {
            if self.child.try_wait().ok().flatten().is_some() {
                return;
            }
            thread::sleep(Duration::from_millis(25));
        }
        #[cfg(unix)]
        if let Ok(raw) = i32::try_from(self.child.id()) {
            let _ = nix::sys::signal::killpg(
                nix::unistd::Pid::from_raw(raw),
                nix::sys::signal::Signal::SIGKILL,
            );
        }
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

// The pipe closes even if the webview aborts the parent process.
fn supervise() -> Result<(), Box<dyn Error>> {
    let root = std::env::current_dir()?;
    let mut child = Command::new("node")
        .arg(root.join("node_modules/@deepseek-ai/dsh/lib/bin.js"))
        .args(["--profile", "research", "--no-open", "--port", "0"])
        .stdin(Stdio::null())
        .spawn()?;
    let (tx, rx) = std::sync::mpsc::sync_channel(1);
    thread::spawn(move || {
        let _ = std::io::stdin().lock().take(1).read_to_end(&mut Vec::new());
        let _ = tx.send(());
    });
    loop {
        match child.try_wait() {
            Ok(Some(status)) => {
                return if status.success() {
                    Ok(())
                } else {
                    Err("DSH backend stopped unexpectedly".into())
                };
            }
            Err(_) => break,
            Ok(None) => (),
        }
        if !matches!(
            rx.recv_timeout(Duration::from_millis(50)),
            Err(std::sync::mpsc::RecvTimeoutError::Timeout)
        ) {
            break;
        }
    }
    #[cfg(unix)]
    if let Ok(raw) = i32::try_from(child.id()) {
        let _ = nix::sys::signal::kill(
            nix::unistd::Pid::from_raw(raw),
            nix::sys::signal::Signal::SIGTERM,
        );
    }
    let until = Instant::now() + Duration::from_secs(5);
    while Instant::now() < until {
        if child.try_wait().ok().flatten().is_some() {
            return Ok(());
        }
        thread::sleep(Duration::from_millis(25));
    }
    let _ = child.kill();
    child.wait()?;
    Ok(())
}

fn launch(root: &Path) -> Result<Backend, Box<dyn Error>> {
    if !root
        .join("node_modules/@deepseek-ai/dsh/lib/bin.js")
        .is_file()
        || !root
            .join("dsh/profiles/research/cordis.patch.yml")
            .is_file()
    {
        return Err(
            "research backend is not installed in this workspace; run bun run setup first".into(),
        );
    }
    let private = root.join(".research/desktop");
    fs::create_dir_all(&private)?;
    let assets = tempfile::Builder::new().prefix("ui-").tempdir_in(private)?;
    for (relative, contents) in ASSETS {
        let path = assets.path().join(relative);
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent)?;
        }
        fs::write(path, contents)?;
    }
    let mut command = Command::new(std::env::current_exe()?);
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        command.process_group(0);
    }
    let mut child = command
        .arg("--backend")
        .current_dir(root)
        .env(
            "DSH_HOME",
            std::env::var_os("DSH_HOME").map_or_else(|| root.join("dsh"), PathBuf::from),
        )
        .env("DSH_TELEMETRY_DISABLED", "1")
        .env("ARCHIFY_UPDATE_CHECK_DISABLED", "1")
        .env("RESEARCH_UI_DIST", assets.path())
        .env("RESEARCH_NATIVE_EXECUTABLE", std::env::current_exe()?)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()?;
    let input = child.stdin.take();
    let stdout = child.stdout.take().ok_or("backend stdout unavailable")?;
    let stderr = child.stderr.take().ok_or("backend stderr unavailable")?;
    thread::spawn(move || {
        let _ = std::io::copy(&mut BufReader::new(stderr), &mut std::io::stderr());
    });
    let (tx, rx) = std::sync::mpsc::sync_channel(1);
    thread::spawn(move || {
        let mut reader = BufReader::new(stdout).take(262_144);
        let mut line = String::new();
        while reader.read_line(&mut line).is_ok_and(|count| count != 0) {
            if let Some((_, text)) = line.split_once("dsh web: ") {
                let parsed = text
                    .split_whitespace()
                    .next()
                    .and_then(|text| Url::parse(text).ok());
                let _ = tx.send(parsed);
                break;
            }
            line.clear();
        }
        let _ = std::io::copy(&mut reader.into_inner(), &mut std::io::sink());
    });
    let placeholder = Url::parse("http://127.0.0.1/")?;
    let mut backend = Backend {
        child,
        input,
        _assets: assets,
        url: placeholder,
    };
    let mut url = rx
        .recv_timeout(Duration::from_secs(30))
        .map_err(|_| "DSH startup failed or timed out; no authentication URL was logged")?
        .ok_or("DSH did not provide a valid local entrypoint")?;
    if url.scheme() != "http"
        || !matches!(url.host_str(), Some("0.0.0.0" | "127.0.0.1" | "localhost"))
        || url.port().is_none()
        || !url.username().is_empty()
        || url.password().is_some()
    {
        return Err("DSH returned a non-local entrypoint".into());
    }
    url.set_host(Some("127.0.0.1"))?;
    backend.url = url;
    Ok(backend)
}

pub fn run(arguments: &[String]) -> Result<(), Box<dyn Error>> {
    if arguments == ["--backend"] {
        return supervise();
    }
    let mut root = std::env::current_dir()?;
    let mut verify = false;
    let mut index = 0;
    while index < arguments.len() {
        match arguments[index].as_str() {
            "--workspace" => {
                index += 1;
                root = PathBuf::from(arguments.get(index).ok_or("--workspace needs a path")?);
            }
            "--verify-ui" => verify = true,
            _ => {
                return Err(
                    "usage: bigdata-project [--workspace PATH] [--verify-ui] | --gpu-info".into(),
                );
            }
        }
        index += 1;
    }
    let root = root.canonicalize()?;
    let event_loop = EventLoopBuilder::<UserEvent>::with_user_event().build();
    let window = WindowBuilder::new()
        .with_title("Research Method Comparison")
        .with_inner_size(LogicalSize::new(1280.0, 900.0))
        .build(&event_loop)?;
    let proxy = event_loop.create_proxy();
    let startup_proxy = proxy.clone();
    thread::spawn(move || {
        let _ = startup_proxy.send_event(UserEvent::Started(
            launch(&root).map_err(|error| error.to_string()),
        ));
    });
    let mut backend: Option<Backend> = None;
    let mut webview: Option<WebView> = None;
    let mut closing = false;
    let deadline = Instant::now() + Duration::from_secs(45);
    event_loop.run(move |event, _, flow| {
        *flow = if verify {
            ControlFlow::WaitUntil(deadline)
        } else {
            ControlFlow::Wait
        };
        match event {
            Event::NewEvents(StartCause::ResumeTimeReached { .. }) if verify => {
                let _ = std::io::Write::write_all(
                    &mut std::io::stderr().lock(),
                    b"native UI readiness timed out\n",
                );
                backend.take();
                *flow = ControlFlow::ExitWithCode(1);
            }
            Event::UserEvent(UserEvent::Started(Ok(started))) => {
                if closing {
                    drop(started);
                    *flow = ControlFlow::Exit;
                    return;
                }
                let origin = started.url.origin().ascii_serialization();
                let ready_proxy = proxy.clone();
                let builder = WebViewBuilder::new()
                    .with_url(started.url.as_str())
                    .with_navigation_handler(move |text| {
                        Url::parse(&text)
                            .is_ok_and(|url| url.origin().ascii_serialization() == origin)
                    })
                    .with_ipc_handler(move |request| {
                        if request.body() == "research-ui-ready" {
                            let _ = ready_proxy.send_event(UserEvent::Ready);
                        }
                    });
                #[cfg(target_os = "linux")]
                let built = window
                    .default_vbox()
                    .ok_or_else(|| "native window has no GTK container".to_owned())
                    .and_then(|container| {
                        builder
                            .build_gtk(container)
                            .map_err(|error| error.to_string())
                    });
                #[cfg(not(target_os = "linux"))]
                let built = builder.build(&window).map_err(|error| error.to_string());
                backend = Some(started);
                match built {
                    Ok(view) => webview = Some(view),
                    Err(_) => {
                        backend.take();
                        *flow = ControlFlow::ExitWithCode(1);
                    }
                }
            }
            Event::UserEvent(UserEvent::Started(Err(message))) => {
                let _ = std::io::Write::write_all(
                    &mut std::io::stderr().lock(),
                    format!("{message}\n").as_bytes(),
                );
                *flow = ControlFlow::ExitWithCode(1);
            }
            Event::UserEvent(UserEvent::Ready) if verify => {
                let _ = std::io::Write::write_all(
                    &mut std::io::stdout().lock(),
                    b"Leptos native UI ready\n",
                );
                webview.take();
                backend.take();
                *flow = ControlFlow::Exit;
            }
            Event::WindowEvent {
                event: WindowEvent::CloseRequested,
                ..
            } => {
                if backend.is_none() {
                    closing = true;
                    window.set_visible(false);
                } else {
                    webview.take();
                    backend.take();
                    *flow = ControlFlow::Exit;
                }
            }
            _ => {}
        }
    })
}
