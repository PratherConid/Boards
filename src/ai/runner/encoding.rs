//! Select a learner's observation independently of the players doing the search.
use crate::{
    ai::{grid::GridSpec, model::EncoderOptions, Codec, Contract, Encoder, Evaluate, Registry},
    Result,
};

#[derive(Default)]
pub(super) struct EncoderArgs {
    id: Option<String>,
    options: Option<EncoderOptions>,
    overrides: EncoderOptions,
}

pub(super) fn override_field(flag: &str, value: &str) -> Result<(&'static str, serde_json::Value)> {
    let key = match flag {
        "--past-occu" => "pastOccu",
        "--n-bound" => "nBound",
        _ => return Err(format!("Unknown encoder argument {flag}.")),
    };
    let number = value
        .parse::<std::num::NonZeroU64>()
        .map_err(|_| format!("Go {flag} requires a positive integer."))?;
    Ok((key, number.get().into()))
}

impl EncoderArgs {
    pub fn new(id: String, options: EncoderOptions) -> Self {
        Self {
            id: Some(id),
            options: Some(options),
            overrides: EncoderOptions::new(),
        }
    }

    pub fn specified(&self) -> bool {
        self.id.is_some() || self.options.is_some() || !self.overrides.is_empty()
    }

    pub fn set(&mut self, flag: &str, value: String) -> Result<()> {
        match flag {
            "--encoder" if self.id.is_none() => self.id = Some(value),
            "--encoder" => return Err("Specify --encoder once.".into()),
            _ if self.options.is_some()
                || (flag == "--encoder-options" && !self.overrides.is_empty()) =>
            {
                return Err("Choose either --encoder-options or individual encoder flags.".into())
            }
            "--encoder-options" => {
                self.options = Some(
                    serde_json::from_str(&value)
                        .map_err(|e| format!("Invalid encoder options: {e}"))?,
                );
            }
            _ => {
                let (name, option) = override_field(flag, &value)?;
                if self.overrides.insert(name.into(), option).is_some() {
                    return Err(format!("Specify {flag} once."));
                }
            }
        }
        Ok(())
    }

    // A single flag changes just that field (e.g. history depth keeps the
    // recorded bound). An explicit encoder or JSON object starts fresh.
    fn select<'a, G: Evaluate>(
        &self,
        registry: &'a Registry<G>,
        fallback: Option<(&str, &EncoderOptions)>,
    ) -> Result<(Option<&'a Encoder<G>>, EncoderOptions)> {
        let inherited = fallback.filter(|_| self.id.is_none());
        let id = self.id.as_deref().or_else(|| inherited.map(|(id, _)| id));
        let options = self
            .options
            .as_ref()
            .or_else(|| inherited.map(|(_, opts)| opts));
        let encoder = registry.training_encoder(id)?;
        if encoder.is_none() && (options.is_some() || !self.overrides.is_empty()) {
            return Err("Encoder options require a neural encoder.".into());
        }
        let mut resolved = options.cloned().unwrap_or_default();
        resolved.extend(self.overrides.clone());
        Ok((encoder, resolved))
    }

    pub fn request<'a>(
        &'a self,
        primary: Option<&'a Contract>,
        grid: Option<&'a GridSpec>,
    ) -> crate::ai::ModelRequest<'a> {
        crate::ai::ModelRequest {
            encoder: self.id.as_deref(),
            options: match primary {
                Some(model) => &model.encoder_options,
                None => self.options.as_ref().unwrap_or(&self.overrides),
            },
            grid,
        }
    }

    pub fn configure<G: Evaluate>(
        &self,
        game: &G,
        registry: &Registry<G>,
        fallback: Option<(&str, &EncoderOptions)>,
    ) -> Result<Codec<G>> {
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
        // A neural teacher already validated its own codec and grid on binding.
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
