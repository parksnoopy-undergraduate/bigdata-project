//! Build and embed the real Leptos assets, using a separate Cargo target lock.

use std::{
    env, fs,
    path::{Path, PathBuf},
    process::Command,
};

fn main() -> Result<(), Box<dyn std::error::Error>> {
    println!("cargo::rerun-if-env-changed=RESEARCH_SKIP_UI_BUILD");
    println!("cargo::rerun-if-env-changed=RUSTUP_TOOLCHAIN");
    let manifest = PathBuf::from(env::var("CARGO_MANIFEST_DIR")?);
    let root = manifest.parent().ok_or("shell has no workspace root")?;
    let out = PathBuf::from(env::var("OUT_DIR")?);
    for path in [
        "package.json",
        "bun.lock",
        "bunfig.toml",
        "patches",
        "plugins/research/package.json",
        "plugins/research/tsconfig.json",
        "plugins/research/src",
        "plugins/conversation/package.json",
        "dsh/profiles/research/package.json",
        "ui/src",
        "ui/index.html",
        "ui/experiment.css",
        "ui/fonts",
        "ui/Trunk.toml",
        "ui/Cargo.toml",
        "Cargo.lock",
    ] {
        println!("cargo::rerun-if-changed={}", root.join(path).display());
    }
    if env::var_os("CARGO_FEATURE_DESKTOP").is_none() {
        fs::write(out.join("assets.rs"), "&[]")?;
        return Ok(());
    }
    let dist = out.join("dist");
    if env::var_os("RESEARCH_SKIP_UI_BUILD").is_some() {
        return Err("desktop builds must build the real UI; skipping it is not supported".into());
    }
    // Cargo owns the complete desktop build, including its local DSH plugin.
    // A renamed workspace must not depend on links or JS left by an older setup.
    for args in [
        vec!["install", "--frozen-lockfile", "--ignore-scripts"],
        vec!["run", "tsc", "-p", "plugins/research/tsconfig.json"],
    ] {
        let output = Command::new("bun")
            .current_dir(root)
            .args(&args)
            .output()
            .map_err(|_| "cannot run bun; install Bun to build the desktop backend")?;
        if !output.status.success() {
            return Err(format!(
                "desktop backend preparation failed (bun {}):\n{}{}",
                args.join(" "),
                String::from_utf8_lossy(&output.stdout),
                String::from_utf8_lossy(&output.stderr)
            )
            .into());
        }
    }
    let mut command = Command::new("trunk");
    for (key, _) in env::vars_os() {
        let name = key.to_string_lossy();
        if (name.starts_with("CARGO_") && name != "CARGO_HOME")
            || name.starts_with("__CARGO")
            || name.starts_with("CLIPPY_")
            || [
                "TARGET",
                "HOST",
                "PROFILE",
                "OPT_LEVEL",
                "DEBUG",
                "NUM_JOBS",
                "OUT_DIR",
                "RUSTC",
                "RUSTDOC",
                "RUSTC_LINKER",
                "RUSTC_WORKSPACE_WRAPPER",
            ]
            .contains(&name.as_ref())
        {
            command.env_remove(key);
        }
    }
    command
        .current_dir(root.join("ui"))
        .args(["build", "--locked", "--dist"])
        .arg(&dist)
        .env("CARGO_TARGET_DIR", root.join("target/ui"));
    if env::var("PROFILE").as_deref() == Ok("release") {
        command.arg("--release");
    }
    let output = command.output().map_err(
        |_| "cannot run trunk; install trunk and the wasm32-unknown-unknown Rust target",
    )?;
    if !output.status.success() {
        return Err(format!(
            "Leptos build failed:\n{}{}",
            String::from_utf8_lossy(&output.stdout),
            String::from_utf8_lossy(&output.stderr)
        )
        .into());
    }
    let mut files = Vec::new();
    collect(&dist, &mut files)?;
    files.sort();
    let mut source = String::from("&[\n");
    for file in files {
        let relative = file
            .strip_prefix(&dist)?
            .to_str()
            .ok_or("asset name is not UTF-8")?
            .replace('\\', "/");
        source.push_str(&format!(
            "({relative:?}, include_bytes!({:?})),\n",
            file.to_str().ok_or("asset path is not UTF-8")?
        ));
    }
    source.push(']');
    fs::write(out.join("assets.rs"), source)?;
    Ok(())
}

fn collect(directory: &Path, files: &mut Vec<PathBuf>) -> std::io::Result<()> {
    for entry in fs::read_dir(directory)? {
        let entry = entry?;
        if entry.file_name().to_string_lossy().starts_with('.') {
            continue;
        }
        if entry.file_type()?.is_dir() {
            collect(&entry.path(), files)?;
        } else if entry.file_type()?.is_file() {
            files.push(entry.path());
        }
    }
    Ok(())
}
