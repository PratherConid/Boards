//! A game registers an encoder once. Each model or learner chooses its
//! own concrete codec, with an exact layout and the matching feature code.
use super::{
    model::{setup_key, Contract, EncoderOptions, Layout},
    scorer::Codec,
};
use crate::{
    game::{Game, Info},
    Result,
};
use serde_json::Value;

pub struct Encoder<G: Game> {
    pub id: &'static str,
    pub key: String,
    config: Value,
    build: fn(&G, Encoding<'_>) -> Result<Codec<G>>,
}

/// The game supplies the layout. The registry supplies the setup and model
/// options used to build it, including the expected dimensions on load.
pub struct Encoding<'a> {
    pub options: &'a EncoderOptions,
    model: Option<&'a Contract>,
    info: &'a Info,
    id: &'static str,
    config: &'a Value,
}

impl Encoding<'_> {
    pub fn expected_layout(&self) -> Option<&Layout> {
        self.model.map(|m| &m.layout)
    }

    pub fn contract(self, layout: Layout) -> Contract {
        Contract {
            format: super::model::FORMAT.into(),
            game: self.info.id.into(),
            rules_revision: self.info.version,
            encoder: self.id.into(),
            encoder_options: self.options.clone(),
            layout,
            game_configs: vec![self.config.clone()],
            grid: self.model.and_then(|m| m.grid.clone()),
        }
    }
}

impl<G: Game> Encoder<G> {
    pub fn new(
        game: &G,
        id: &'static str,
        config: Value,
        build: fn(&G, Encoding<'_>) -> Result<Codec<G>>,
    ) -> Self {
        let info = game.info();
        let key = setup_key(info.id, info.version, id, &config);
        Self {
            id,
            key,
            config,
            build,
        }
    }

    fn build(
        &self,
        game: &G,
        options: &EncoderOptions,
        model: Option<&Contract>,
    ) -> Result<Codec<G>> {
        (self.build)(
            game,
            Encoding {
                options,
                model,
                info: game.info(),
                id: self.id,
                config: &self.config,
            },
        )
    }

    pub fn bind(&self, game: &G, model: &Contract) -> Result<Codec<G>> {
        if !model.keys().contains(&self.key) {
            return Err(format!(
                "The model does not match this {} setup and encoder.",
                game.info().id
            ));
        }
        let codec = self.build(game, &model.encoder_options, Some(model))?;
        if codec.contract.layout != model.layout {
            return Err("The model layout does not match its encoder options.".into());
        }
        Ok(codec)
    }

    #[cfg(any(test, all(feature = "training", not(target_arch = "wasm32"))))]
    pub fn configure(&self, game: &G, options: &EncoderOptions) -> Result<Codec<G>> {
        self.build(game, options, None)
    }
}
