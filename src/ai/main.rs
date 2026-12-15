#[cfg(not(target_arch = "wasm32"))]
fn main() {
    if let Err(message) = boards::run_ai(std::env::args().skip(1)) {
        eprintln!("boards-ai: {message}");
        std::process::exit(1);
    }
}

#[cfg(target_arch = "wasm32")]
fn main() {}
