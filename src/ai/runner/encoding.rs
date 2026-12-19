//! Select a learner's observation independently of the players doing the search.
use crate::{
    ai::{grid::GridSpec, model::EncoderOptions, Codec, Contract, Encoder, Evaluate, Registry},
    Result,
};

#[derive(Default)]
pub(super) struct EncoderArgs {
    id: Option<String>,
    options: Option<EncoderOptions>,
}

impl EncoderArgs {
    pub fn specified(&self) -> bool {
        self.id.is_some() || self.options.is_some()
    }

    pub fn set(&mut self, flag: &str, value: String) -> Result<()> {
        match flag {
            "--encoder" if self.id.is_none() => self.id = Some(value),
            "--encoder" => return Err("Specify --encoder once.".into()),
            _ if self.options.is_some() => {
                return Err("Specify --encoder-options or --past-occu once.".into())
            }
            "--past-occu" => {
                let steps = value
                    .parse::<std::num::NonZeroUsize>()
                    .map_err(|_| "Go --past-occu requires a positive integer.")?;
                self.options = Some(EncoderOptions::from_iter([(
                    "pastOccu".into(),
                    steps.get().into(),
                )]));
            }
            "--encoder-options" => {
                self.options = Some(
                    serde_json::from_str(&value)
                        .map_err(|e| format!("Invalid encoder options: {e}"))?,
                );
            }
            _ => return Err(format!("Unknown encoder argument {flag}.")),
        }
        Ok(())
    }

    // Options alone keep the inherited encoder. Naming an encoder explicitly
    // starts from its defaults, even when it has the same ID as the fallback.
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
        if encoder.is_none() && options.is_some() {
            return Err("Encoder options require a neural encoder.".into());
        }
        Ok((encoder, options.cloned().unwrap_or_default()))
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
            .configure(game, &options)
    }

    pub fn for_selfplay<G: Evaluate>(
        &self,
        game: &G,
        registry: &Registry<G>,
        teacher: Option<&Contract>,
        grid: Option<&GridSpec>,
    ) -> Result<(Option<String>, EncoderOptions)> {
        let fallback = teacher.map(|m| (m.encoder.as_str(), &m.encoder_options));
        let (encoder, options) = self.select(registry, fallback)?;
        // A neural teacher already validated its own codec and grid on binding.
        // Check only learner requirements that differ from the teacher's.
        if let Some(encoder) = encoder {
            if !options.is_empty() && fallback != Some((encoder.id, &options)) {
                encoder.configure(game, &options)?;
            }
        }
        if let Some(grid) = grid.filter(|g| Some(*g) != teacher.and_then(|m| m.grid.as_ref())) {
            encoder.ok_or("A grid needs a neural encoder.")?;
            grid.check(&game.info().board)?;
        }
        Ok((encoder.map(|e| e.id.to_string()), options))
    }
}
