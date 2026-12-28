//! The same self-play controls apply to standalone games, training and resume.
#[derive(clap::Args, serde::Serialize)]
#[command(next_help_heading = "Self-play visits and sample selection")]
#[serde(rename_all = "camelCase")]
pub struct SamplingArgs {
    /// Base training weight of a cheap search (0). Policy surprise can still select it.
    #[arg(long, value_name = "X")]
    #[serde(skip_serializing_if = "Option::is_none")]
    cheap_search_target_weight: Option<f64>,
    /// Reduce visits when one seat has a sustained lead (true).
    #[arg(long, num_args = 0..=1, default_missing_value = "true")]
    #[serde(skip_serializing_if = "Option::is_none")]
    reduce_visits: Option<bool>,
    /// Minimum win-minus-loss to begin reducing visits (0.9).
    #[arg(long, value_name = "X")]
    #[serde(skip_serializing_if = "Option::is_none")]
    reduce_visits_threshold: Option<f64>,
    /// Consecutive previous searches required for reduction (3).
    #[arg(long, value_name = "N")]
    #[serde(skip_serializing_if = "Option::is_none")]
    reduce_visits_threshold_lookback: Option<usize>,
    /// Minimum visits for a reduced full search (defaults to cheap visits).
    #[arg(long, value_name = "N")]
    #[serde(skip_serializing_if = "Option::is_none")]
    reduced_visits_min: Option<u32>,
    /// Base training weight at maximum reduction (0.1).
    #[arg(long, value_name = "X")]
    #[serde(skip_serializing_if = "Option::is_none")]
    reduced_visits_weight: Option<f64>,
    /// Fraction of training samples allocated by policy surprise (0.5).
    #[arg(long, value_name = "X")]
    #[serde(skip_serializing_if = "Option::is_none")]
    policy_surprise_data_weight: Option<f64>,
    /// Maximum fraction allocated by value surprise (0.1).
    #[arg(long, value_name = "X")]
    #[serde(skip_serializing_if = "Option::is_none")]
    value_surprise_data_weight: Option<f64>,
    /// Compare the original prediction to the same turn's search instead of the short TD target (false).
    #[arg(long, num_args = 0..=1, default_missing_value = "true")]
    #[serde(skip_serializing_if = "Option::is_none")]
    use_search_value_surprise: Option<bool>,
}
