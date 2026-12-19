//! Discovery depends only on a game's declared rules and board program.
//! A selected model binds its own input layout to the concrete game.
use super::{
    grid::GridSpec,
    model::{setup_key, Contract, EncoderOptions, Layout, ModelConfig},
    scorer::Codec,
};
use crate::{game::Game, Result};

type BuildCodec<G> = dyn Fn(Encoding<'_>) -> Result<Codec<G>>;

pub struct Encoder<G: Game> {
    pub id: &'static str,
    pub key: String,
    game: &'static str,
    revision: usize,
    config: ModelConfig,
    build: Box<BuildCodec<G>>,
}

/// Each model fixes its own options. Describing a board program needs no
/// concrete board. Binding always supplies the actual vertex count.
pub struct Encoding<'a> {
    pub options: EncoderOptions,
    pub grid: Option<&'a GridSpec>,
    pub vertices: Option<usize>,
    pub expected_layout: Option<&'a Layout>,
    game: &'static str,
    revision: usize,
    id: &'static str,
    config: &'a ModelConfig,
}

/// New model settings can be applied directly to a set of rules. Only a
/// fixed board can supply a default size.
#[cfg(all(feature = "training", not(target_arch = "wasm32")))]
pub struct ModelRequest<'a> {
    pub encoder: Option<&'a str>,
    pub options: &'a EncoderOptions,
    pub grid: Option<&'a GridSpec>,
}

impl Encoding<'_> {
    pub fn contract(self, layout: Layout) -> Contract {
        Contract {
            format: super::model::FORMAT.into(),
            game: self.game.into(),
            rules_revision: self.revision,
            encoder: self.id.into(),
            encoder_options: self.options,
            layout,
            game_configs: vec![self.config.clone()],
            grid: self.grid.cloned(),
        }
    }
}

impl<G: Game> Encoder<G> {
    pub fn new(
        game: &'static str,
        revision: usize,
        id: &'static str,
        config: ModelConfig,
        build: impl Fn(Encoding<'_>) -> Result<Codec<G>> + 'static,
    ) -> Self {
        Self {
            game,
            revision,
            id,
            key: setup_key(game, revision, id, &config),
            config,
            build: Box::new(build),
        }
    }

    fn codec(
        &self,
        options: &EncoderOptions,
        grid: Option<&GridSpec>,
        vertices: Option<usize>,
        expected_layout: Option<&Layout>,
    ) -> Result<Codec<G>> {
        (self.build)(Encoding {
            options: options.clone(),
            grid,
            vertices,
            expected_layout,
            game: self.game,
            revision: self.revision,
            id: self.id,
            config: &self.config,
        })
    }

    pub fn bind(&self, game: &G, model: &Contract) -> Result<Codec<G>> {
        if !model.keys().contains(&self.key) {
            return Err(format!(
                "The model does not match this {} setup and encoder.",
                self.game
            ));
        }
        let codec = self.codec(
            &model.encoder_options,
            model.grid.as_ref(),
            Some(game.info().board.len()),
            Some(&model.layout),
        )?;
        if codec.contract.layout != model.layout
            || codec.contract.encoder_options != model.encoder_options
        {
            return Err("The model layout does not match its encoder options.".into());
        }
        Ok(codec)
    }

    #[cfg(all(feature = "training", not(target_arch = "wasm32")))]
    pub fn describe(&self, request: ModelRequest<'_>, vertices: Option<usize>) -> Result<Contract> {
        if let Some(id) = request.encoder.filter(|&id| id != self.id) {
            return Err(format!("Unknown training encoder '{id}'."));
        }
        Ok(self
            .codec(request.options, request.grid, vertices, None)?
            .contract)
    }

    #[cfg(any(test, all(feature = "training", not(target_arch = "wasm32"))))]
    pub fn configure(
        &self,
        game: &G,
        options: &EncoderOptions,
        grid: Option<&GridSpec>,
    ) -> Result<Codec<G>> {
        self.codec(options, grid, Some(game.info().board.len()), None)
    }
}
