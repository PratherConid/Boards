//! Search deadlines use elapsed time. The host remains responsible for
//! clock expiration and can always interrupt the worker.
#[cfg(not(target_arch = "wasm32"))]
use std::time::Instant;

#[cfg(target_arch = "wasm32")]
#[wasm_bindgen::prelude::wasm_bindgen]
extern "C" {
    #[wasm_bindgen(js_namespace = performance, js_name = now)]
    fn now_ms() -> f64;
}

#[derive(Clone)]
struct Timer {
    #[cfg(not(target_arch = "wasm32"))]
    start: Instant,
    #[cfg(target_arch = "wasm32")]
    start: f64,
    ms: u64,
}

impl Timer {
    fn new(ms: u64) -> Self {
        Self {
            #[cfg(not(target_arch = "wasm32"))]
            start: Instant::now(),
            #[cfg(target_arch = "wasm32")]
            start: now_ms(),
            ms,
        }
    }

    fn expired(&self) -> bool {
        #[cfg(not(target_arch = "wasm32"))]
        return self.start.elapsed().as_millis() >= u128::from(self.ms);
        #[cfg(target_arch = "wasm32")]
        return now_ms() - self.start >= self.ms as f64;
    }
}

#[derive(Clone)]
pub struct Budget {
    pub visits: u32,
    timer: Option<Timer>,
}

impl Budget {
    pub fn new(visits: u32, ms: Option<u64>) -> Self {
        Self {
            visits,
            timer: ms.map(Timer::new),
        }
    }

    /// Always finish at least one simulation, even with no time left.
    pub fn finished(&self, completed: u32) -> bool {
        completed >= self.visits || self.timer.as_ref().is_some_and(Timer::expired)
    }
}
