//! Native Leptos desktop entrypoint and hardware-only GPU capability inspection.

#[cfg(feature = "desktop")]
mod desktop;
mod gpu;

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let arguments: Vec<String> = std::env::args().skip(1).collect();
    if arguments.as_slice() == ["--gpu-info"] {
        use std::io::Write;
        serde_json::to_writer(std::io::stdout().lock(), &gpu::inspect())?;
        std::io::stdout().lock().write_all(b"\n")?;
        return Ok(());
    }
    #[cfg(feature = "desktop")]
    {
        desktop::run(&arguments)
    }
    #[cfg(not(feature = "desktop"))]
    {
        Err("this build supports --gpu-info only; rebuild with the desktop feature to launch the app".into())
    }
}
