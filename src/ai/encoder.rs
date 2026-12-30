//! Discovery compares a model's declared predicate with the game's setup.
//! A selected model binds its input and output layouts to the concrete game.
mod outputs;
use super::{
    grid::GridSpec,
    model::{Contract, EncoderOptions, InputLayout, Layout, ModelSpec, ModelTarget, OutputLayout},
    tensors::{Features, Topology},
    Forecast, GameConfigMatcher, Prediction,
};
use crate::{
    game::{Game, Position},
    Result,
};
#[cfg(all(feature = "training", not(target_arch = "wasm32")))]
pub(crate) use outputs::Axis;
pub(crate) use outputs::OutputBinding;
use std::sync::Arc;

type Encode<G> =
    dyn Fn(&G, &Position<<G as Game>::State>, &[usize], &OutputBinding) -> Result<Features>;
type Decode = fn(Prediction) -> Result<Forecast>;

/// Both directions of the tensor contract for a concrete game and model.
/// Search and replay use the same encoder for every action prefix.
pub struct BoundEncoder<G: Game> {
    pub contract: Contract,
    pub(crate) outputs: OutputBinding,
    encode: Box<Encode<G>>,
    decode: Decode,
}

impl<G: Game> BoundEncoder<G> {
    pub fn new(
        contract: Contract,
        local: Option<OutputLayout>,
        encode: impl Fn(&G, &Position<G::State>, &[usize], &OutputBinding) -> Result<Features> + 'static,
        decode: Decode,
    ) -> Result<Self> {
        let model = &contract.layout.outputs;
        let outputs = OutputBinding::new(local.as_ref().unwrap_or(model), model)?;
        Ok(Self {
            contract,
            outputs,
            encode: Box::new(encode),
            decode,
        })
    }

    pub fn evaluation(
        &self,
        mut prediction: Prediction,
        actions: &[usize],
    ) -> Result<super::Evaluation> {
        self.outputs
            .project(&mut prediction, self.contract.layout.outputs.score_bins);
        Ok(super::Evaluation {
            logits: prediction.masked(actions)?,
            forecast: (self.decode)(prediction)?,
        })
    }

    pub fn topology(&self, game: &G) -> Result<Arc<Topology>> {
        Topology::new(&game.info().board, self.contract.grid.as_ref())
    }

    pub fn features(
        &self,
        game: &G,
        position: &Position<G::State>,
        prefix: &[usize],
    ) -> Result<Features> {
        let features = (self.encode)(game, position, prefix, &self.outputs)?;
        features.validate(game.info().board.len(), &self.contract.layout.inputs)?;
        Ok(features)
    }
}

type EncoderFactory<G> = dyn Fn(Encoding<'_>) -> Result<BoundEncoder<G>>;

pub struct Encoder<G: Game> {
    pub id: &'static str,
    game: &'static str,
    revision: usize,
    accepts: Box<dyn Fn(&GameConfigMatcher) -> bool>,
    build: Box<EncoderFactory<G>>,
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
        build: impl Fn(Encoding<'_>) -> Result<BoundEncoder<G>> + 'static,
    ) -> Self {
        Self {
            game,
            revision,
            id,
            accepts: Box::new(accepts),
            build: Box::new(build),
        }
    }

    fn prepare(
        &self,
        options: &EncoderOptions,
        grid: Option<&GridSpec>,
        vertices: Option<usize>,
        matcher: Option<&GameConfigMatcher>,
        expected_inputs: Option<&InputLayout>,
    ) -> Result<BoundEncoder<G>> {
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

    pub fn bind(&self, game: &G, network: &ModelSpec) -> Result<BoundEncoder<G>> {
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
        let bound = self.prepare(
            &model.encoder_options,
            model.grid.as_ref(),
            Some(game.info().board.len()),
            Some(&network.game_config_matcher),
            Some(&model.layout.inputs),
        )?;
        if bound.contract.layout.inputs != model.layout.inputs
            || bound.contract.encoder_options != model.encoder_options
        {
            return Err("The model input layout does not match its encoder options.".into());
        }
        if bound.contract.layout.outputs != model.layout.outputs {
            return Err("The model output layout does not match this game.".into());
        }
        Ok(bound)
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
    ) -> Result<BoundEncoder<G>> {
        self.prepare(options, grid, Some(game.info().board.len()), None, None)
    }
}
