//! Native and WebAssembly search use the same typed rules as interactive play.
//! Only complete, validated moves cross back to the host.
mod analysis;
#[cfg(all(feature = "training", not(target_arch = "wasm32")))]
mod batch;
mod budget;
#[cfg(not(target_arch = "wasm32"))]
pub(crate) mod connection;
mod encoder;
mod evaluation;
#[cfg(all(feature = "training", not(target_arch = "wasm32")))]
pub(crate) mod generation;
pub(crate) mod grid;
pub(crate) mod matching;
mod model;
pub(crate) mod onnx;
pub(crate) mod pairwise;
mod ports;
mod predictions;
#[cfg(not(target_arch = "wasm32"))]
pub(crate) mod process;
mod puct;
#[cfg(not(target_arch = "wasm32"))]
pub(crate) mod python;
mod registry;
mod report;
#[cfg(all(feature = "training", not(target_arch = "wasm32")))]
pub mod runner;
mod scorer;
mod search;
#[cfg(all(feature = "training", not(target_arch = "wasm32")))]
mod selfplay;
#[cfg(all(feature = "training", not(target_arch = "wasm32")))]
mod targets;
mod task;
mod tensors;
#[cfg(test)]
mod tests;
mod tree;
mod utility;

pub(crate) use crate::game_model::GameConfigMatcher;
pub(crate) use analysis::{Analysis, Settings};
pub(crate) use budget::Budget;
#[cfg(all(feature = "training", not(target_arch = "wasm32")))]
pub(crate) use encoder::ModelRequest;
pub(crate) use encoder::{BoundEncoder, Encoder, Encoding, OutputBinding};
#[cfg(all(feature = "training", not(target_arch = "wasm32")))]
pub(crate) use evaluation::TerminalData;
pub(crate) use evaluation::{Evaluate, Evaluation, Evaluator, MoveSampler};
pub(crate) use model::{Contract, InputLayout, ModelSpec, ModelTarget, OutputLayout};
pub(crate) use puct::{Puct, PuctMode};
pub(crate) use registry::{Descriptor, Registration, Registry};
pub(crate) use search::{PlayerOptions, PlayerSearch, Search, Tree};
pub(crate) use tensors::{Features, Prediction};
pub(crate) use utility::{
    Estimate, Forecast, Projection, ScoreForecast, SearchControl, Utility, WinLoss,
};
