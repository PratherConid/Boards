//! Select a learner's observation independently of the players doing the search.
use crate::{
    ai::{
        grid::GridSpec, model::EncoderOptions, BoundEncoder, Contract, Encoder, Evaluate, Registry,
    },
    Result,
};
use std::num::NonZeroU64;

#[derive(clap::Args, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct GoInputs {
    /// Number of previous Go boards to include, newest first.
    #[arg(long, value_name = "N")]
    #[serde(skip_serializing_if = "Option::is_none")]
    past_occu: Option<NonZeroU64>,
    /// Number of previous serialized Go actions, including every Finish.
    #[arg(long, value_name = "N")]
    #[serde(skip_serializing_if = "Option::is_none")]
    past_action: Option<NonZeroU64>,
    /// Go vertex bound for liberty channels, group sizes and optional capture counts.
    #[arg(long, value_name = "N")]
    #[serde(skip_serializing_if = "Option::is_none")]
    n_bound: Option<NonZeroU64>,
}

#[derive(clap::Args, Default)]
pub(super) struct EncoderArgs {
    /// Learner encoder ID.
    #[arg(long = "encoder", value_name = "ID")]
    pub id: Option<String>,
    /// Replace the complete encoder settings.
    #[arg(long = "encoder-options", value_name = "JSON", conflicts_with = "GoInputs",
          value_parser = super::cli::parse_json::<EncoderOptions>)]
    options: Option<EncoderOptions>,
    #[command(flatten)]
    overrides: Option<GoInputs>,
}

impl EncoderArgs {
    pub fn new(id: String, options: EncoderOptions) -> Self {
        Self {
            id: Some(id),
            options: Some(options),
            ..Self::default()
        }
    }

    pub fn specified(&self) -> bool {
        self.id.is_some() || self.options.is_some() || self.overrides.is_some()
    }

    // Individual flags keep any other recorded settings. An explicit encoder
    // or a complete JSON object starts fresh.
    pub fn options(&self, inherited: Option<&EncoderOptions>) -> EncoderOptions {
        let mut options = self
            .options
            .as_ref()
            .or(inherited)
            .cloned()
            .unwrap_or_default();
        if let Some(flags) = &self.overrides {
            options.extend(super::cli::fields(flags));
        }
        options
    }

    fn select<'a, G: Evaluate>(
        &self,
        registry: &'a Registry<G>,
        fallback: Option<(&str, &EncoderOptions)>,
    ) -> Result<(Option<&'a Encoder<G>>, EncoderOptions)> {
        let inherited = fallback.filter(|_| self.id.is_none());
        let id = self.id.as_deref().or_else(|| inherited.map(|(id, _)| id));
        let encoder = registry.training_encoder(id)?;
        let options = self.options(inherited.map(|(_, opts)| opts));
        if encoder.is_none() && (self.options.is_some() || !options.is_empty()) {
            return Err("Encoder options require a neural encoder.".into());
        }
        Ok((encoder, options))
    }

    pub fn configure<G: Evaluate>(
        &self,
        game: &G,
        registry: &Registry<G>,
        fallback: Option<(&str, &EncoderOptions)>,
    ) -> Result<BoundEncoder<G>> {
        let (encoder, options) = self.select(registry, fallback)?;
        encoder
            .ok_or("No encoder for this game.")?
            .configure(game, &options, None)
    }

    pub fn for_selfplay<G: Evaluate>(
        &self,
        game: &G,
        registry: &Registry<G>,
        teacher: Option<&Contract>,
        grid: Option<&GridSpec>,
    ) -> Result<(Option<String>, EncoderOptions)> {
        let fallback = teacher.map(|m| (m.encoder.as_str(), &m.encoder_options));
        let (encoder, mut options) = self.select(registry, fallback)?;
        // A neural teacher already validated its own encoder and grid on binding.
        // Check only learner requirements that differ from the teacher's.
        if let Some(encoder) = encoder {
            if fallback != Some((encoder.id, &options)) {
                options = encoder
                    .configure(game, &options, grid)?
                    .contract
                    .encoder_options;
            }
        }
        if let Some(grid) = grid.filter(|g| Some(*g) != teacher.and_then(|m| m.grid.as_ref())) {
            encoder.ok_or("A grid needs a neural encoder.")?;
            grid.check(&game.info().board)?;
        }
        Ok((encoder.map(|e| e.id.to_string()), options))
    }
}
