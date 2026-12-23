//! Discovery compares a model's declared predicate with the game's setup.
//! A selected model binds its input and output layouts to the concrete game.
use super::{
    grid::GridSpec,
    model::{Contract, EncoderOptions, InputLayout, Layout, ModelSpec, ModelTarget, OutputLayout},
    scorer::Codec,
    GameConfigMatcher,
};
use crate::{game::Game, Result};

type BuildCodec<G> = dyn Fn(Encoding<'_>) -> Result<Codec<G>>;

pub struct Encoder<G: Game> {
    pub id: &'static str,
    game: &'static str,
    revision: usize,
    accepts: Box<dyn Fn(&GameConfigMatcher) -> bool>,
    build: Box<BuildCodec<G>>,
}

/// Each model fixes its own options. Describing a board program needs no
/// concrete board. Binding always supplies the actual vertex count.
pub struct Encoding<'a> {
    pub options: EncoderOptions,
    pub grid: Option<&'a GridSpec>,
    pub vertices: Option<usize>,
    pub matcher: Option<&'a GameConfigMatcher>,
    pub expected_inputs: Option<&'a InputLayout>,
    game: &'static str,
    revision: usize,
    id: &'static str,
}

/// New model settings can be applied directly to a set of rules. Only a
/// fixed board can supply a default size.
#[cfg(all(feature = "training", not(target_arch = "wasm32")))]
pub struct ModelRequest<'a> {
    pub encoder: Option<&'a str>,
    pub matcher: Option<&'a GameConfigMatcher>,
    pub options: &'a EncoderOptions,
    pub grid: Option<&'a GridSpec>,
}

#[cfg(all(feature = "training", not(target_arch = "wasm32")))]
impl<'a> ModelRequest<'a> {
    pub fn encoding(
        self,
        game: &'static str,
        revision: usize,
        id: &'static str,
        vertices: Option<usize>,
    ) -> Result<Encoding<'a>> {
        if let Some(other) = self.encoder.filter(|&s| s != id) {
            return Err(format!("Unknown training encoder '{other}'."));
        }
        Ok(Encoding {
            game,
            revision,
            id,
            vertices,
            options: self.options.clone(),
            grid: self.grid,
            matcher: self.matcher,
            expected_inputs: None,
        })
    }
}

impl Encoding<'_> {
    pub fn contract(self, inputs: InputLayout, outputs: OutputLayout) -> Contract {
        Contract {
            format: super::model::FORMAT.into(),
            game: self.game.into(),
            rules_revision: self.revision,
            encoder: self.id.into(),
            encoder_options: self.options,
            layout: Layout { inputs, outputs },
            grid: self.grid.cloned(),
        }
    }
}

impl<G: Game> Encoder<G> {
    pub fn new(
        game: &'static str,
        revision: usize,
        id: &'static str,
        accepts: impl Fn(&GameConfigMatcher) -> bool + 'static,
        build: impl Fn(Encoding<'_>) -> Result<Codec<G>> + 'static,
    ) -> Self {
        Self {
            game,
            revision,
            id,
            accepts: Box::new(accepts),
            build: Box::new(build),
        }
    }

    fn codec(
        &self,
        options: &EncoderOptions,
        grid: Option<&GridSpec>,
        vertices: Option<usize>,
        matcher: Option<&GameConfigMatcher>,
        expected_inputs: Option<&InputLayout>,
    ) -> Result<Codec<G>> {
        (self.build)(Encoding {
            options: options.clone(),
            grid,
            vertices,
            matcher,
            expected_inputs,
            game: self.game,
            revision: self.revision,
            id: self.id,
        })
    }

    fn compatible(
        &self,
        game: &str,
        revision: usize,
        encoder: &str,
        matcher: &GameConfigMatcher,
    ) -> bool {
        self.game == game
            && self.revision == revision
            && self.id == encoder
            && (self.accepts)(matcher)
    }

    pub fn matches(&self, target: ModelTarget) -> bool {
        GameConfigMatcher::read(&target.game, target.game_config_matcher).is_ok_and(|matcher| {
            self.compatible(
                &target.game,
                target.rules_revision,
                &target.encoder,
                &matcher,
            )
        })
    }

    pub fn bind(&self, game: &G, network: &ModelSpec) -> Result<Codec<G>> {
        let model = &network.contract;
        if !self.compatible(
            &model.game,
            model.rules_revision,
            &model.encoder,
            &network.game_config_matcher,
        ) {
            return Err(format!(
                "The model does not match this {} setup and encoder.",
                self.game
            ));
        }
        let codec = self.codec(
            &model.encoder_options,
            model.grid.as_ref(),
            Some(game.info().board.len()),
            Some(&network.game_config_matcher),
            Some(&model.layout.inputs),
        )?;
        if codec.contract.layout.inputs != model.layout.inputs
            || codec.contract.encoder_options != model.encoder_options
        {
            return Err("The model input layout does not match its encoder options.".into());
        }
        if codec.contract.layout.outputs != model.layout.outputs {
            return Err("The model output layout does not match this game.".into());
        }
        Ok(codec)
    }

    #[cfg(all(feature = "training", not(target_arch = "wasm32")))]
    pub fn describe(&self, request: ModelRequest<'_>, vertices: Option<usize>) -> Result<Contract> {
        if request
            .matcher
            .is_some_and(|matcher| !(self.accepts)(matcher))
        {
            return Err("The declared source is outside gameConfigMatcher.".into());
        }
        let input = request.encoding(self.game, self.revision, self.id, vertices)?;
        Ok((self.build)(input)?.contract)
    }

    #[cfg(any(test, all(feature = "training", not(target_arch = "wasm32"))))]
    pub fn configure(
        &self,
        game: &G,
        options: &EncoderOptions,
        grid: Option<&GridSpec>,
    ) -> Result<Codec<G>> {
        self.codec(options, grid, Some(game.info().board.len()), None, None)
    }
}
