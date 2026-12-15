//! Native and WebAssembly search use the same typed rules as interactive play.
//! Only complete, validated moves cross back to the host.
#[cfg(all(feature = "training", not(target_arch = "wasm32")))]
mod batch;
mod budget;
mod evaluation;
mod model;
mod registry;
mod report;
#[cfg(all(feature = "training", not(target_arch = "wasm32")))]
pub mod runner;
mod search;
#[cfg(test)]
mod tests;
mod tree;

pub(crate) use budget::Budget;
pub(crate) use evaluation::{Evaluate, Evaluation, Evaluator};
pub(crate) use model::{Input, Prediction};
pub(crate) use registry::{Backend, Registration, Registry, Strategy};
pub(crate) use search::Search;
