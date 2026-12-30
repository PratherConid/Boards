//! Interactive driver. Dropping the pending task cancels its complete
//! traversal. Only a successfully completed search becomes reusable.
use super::{
    predictions::Cache,
    scorer::Binding,
    search::Rollouts,
    task::{Request, Step, Task},
    tensors::Batch,
    Budget, Evaluate, ModelSpec, Prediction, Puct, Registry, Search, Utility,
};
use crate::{
    game::{Position, Sampler, Status},
    moves::MoveInput,
    Id, Result,
};
use serde::Deserialize;
use serde_json::{json, Value};
use std::{rc::Rc, sync::Arc};

/// A review stops at one root. Play samples each successive action.
#[derive(Deserialize)]
#[serde(tag = "operation", rename_all = "camelCase")]
enum Operation {
    Review,
    Play { temperature: f64 },
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Settings {
    #[serde(flatten)]
    operation: Operation,
    visits: u32,
    time_ms: Option<u64>,
    seed: u32,
    #[serde(default)]
    puct: Puct,
    #[serde(default)]
    actions: Vec<Id>,
    #[serde(default)]
    reset: bool,
    #[serde(default)]
    ownership: bool,
    #[serde(default)]
    utility: super::utility::Options,
    #[serde(default)]
    search_utility: super::utility::Options,
}

struct Active<G: Evaluate> {
    position: Id,
    objective: G::Utility,
    settings: super::utility::SearchSettings<G>,
    search: Search<G>,
}

type Job<G> = Task<'static, (Option<Active<G>>, Value)>;

struct Pending<G: Evaluate> {
    task: Job<G>,
    request: Request,
    ticket: Id,
}

pub struct Analysis<G: Evaluate> {
    active: Option<Active<G>>,
    pub registry: Registry<G>,
    binding: Binding<G>,
    cache: Cache,
    pending: Option<Pending<G>>,
}

impl<G: Evaluate> Analysis<G> {
    pub fn new(game: &G) -> Result<Self> {
        let registry = Registry::new(game)?;
        Ok(Self {
            binding: registry.get(registry.default_id())?.prepare(game, None)?,
            registry,
            active: None,
            cache: Cache::new(0),
            pending: None,
        })
    }

    pub fn select(&mut self, game: &G, id: &str, spec: Option<Value>) -> Result<()> {
        let entry = self.registry.get(id)?;
        let model = spec.map(ModelSpec::read).transpose()?;
        self.binding = entry.prepare(game, model.as_ref())?;
        self.cache = Cache::new(16 << 20);
        self.clear();
        Ok(())
    }

    /// A different root invalidates the tree and its projection together.
    /// Raw network predictions remain valid for the selected model.
    pub fn clear(&mut self) {
        self.active = None;
    }

    pub fn waiting(&self) -> bool {
        self.pending.is_some()
    }

    pub fn cancel(&mut self) {
        self.pending = None;
    }

    pub fn start(
        &mut self,
        game: Rc<G>,
        position: Position<G::State>,
        id: Id,
        settings: Settings,
        ticket: Id,
    ) -> Result<Value> {
        if !matches!(game.status(&position), Status::Decision { .. }) {
            return Err("Select a playable position for analysis.".into());
        }
        if matches!(settings.operation, Operation::Play { temperature } if !temperature.is_finite() || temperature < 0.)
        {
            return Err("Invalid action temperature.".into());
        }
        let prefix = Id::checked_offsets(&settings.actions, game.info().finish())
            .ok_or("Invalid action ID.")?;
        settings.puct.validate()?;
        if matches!(self.binding, Binding::Neural { .. }) && !settings.utility.is_empty() {
            return Err("Neural search uses the utility settings saved in the model.".into());
        }
        let builtin = G::Utility::read(&settings.utility)?;
        let utility = G::Utility::read_search(&settings.search_utility)?;
        let mut previous = self.active.take().filter(|active| {
            matches!(settings.operation, Operation::Review)
                && !settings.reset
                && active.position == id
                && active.search.tree.puct == settings.puct
                && active.settings == utility
        });
        // Binding owns the prepared evaluator. No references to the registry
        // or the host session can escape into the suspended future.
        let job = Job::new(|port| {
            let evaluator = self.binding.scorer(&game, Some(port), builtin);
            async move {
                let mut evaluator = evaluator?;
                let p = &position;
                let mut rng = Sampler(settings.seed.into());
                let budget = Budget::new(settings.visits, settings.time_ms);
                let recovery = if prefix.is_empty() {
                    game.recovery_move(p)
                } else {
                    None
                };
                if let (Operation::Play { .. }, Some(choice)) = (&settings.operation, &recovery) {
                    return Ok((None, json!({"choice": choice})));
                }

                // A visit budget belongs to one action. The deadline belongs
                // to the entire live move. Only the requested root is reported.
                let mut evaluation = None;
                let mut path = prefix;
                loop {
                    let point = match game.next_action(p, path)? {
                        MoveInput::Select(point) => point,
                        MoveInput::Complete(choice) => {
                            let mut report = json!({"choice": choice});
                            if let Some(first) = evaluation {
                                report["evaluation"] = first;
                            }
                            return Ok((None, report));
                        }
                    };
                    path = point.prefix.clone();
                    let reused = previous.take().filter(|active| {
                        active.search.tree.nodes[0].prefix() == path
                            && active.objective == evaluator.utility
                    });
                    let mut search = match reused {
                        Some(active) => active.search,
                        None => {
                            Search::start(&*game, p, point, settings.puct, &utility, &mut evaluator)
                                .await?
                        }
                    };
                    let first = evaluation.is_none();
                    search.tree.ownership = (first && settings.ownership).then(Default::default);
                    let visits = search.tree.visits();
                    search
                        .run(
                            &*game,
                            p,
                            &mut Rollouts::new(budget.clone(), &mut rng),
                            &mut evaluator,
                        )
                        .await?;
                    if first {
                        evaluation = Some(json!(search.tree.report(
                            game.info(),
                            visits,
                            recovery.as_ref().map(|c| c.label.clone()),
                        )));
                    }
                    match settings.operation {
                        Operation::Play { temperature } => {
                            path.push(search.tree.select(temperature, &mut rng)?)
                        }
                        Operation::Review => {
                            let active = Active {
                                position: id,
                                objective: evaluator.utility,
                                settings: utility,
                                search,
                            };
                            return Ok((Some(active), json!({"evaluation": evaluation})));
                        }
                    }
                }
            }
        });
        self.drive(job, ticket)
    }

    pub fn resume(&mut self, ticket: Id, prediction: Prediction, next: Id) -> Result<Value> {
        if self.pending.as_ref().map(|p| p.ticket) != Some(ticket) {
            return Err("Stale prediction ticket.".into());
        }
        let Pending { task, request, .. } = self.pending.take().unwrap();
        let outputs = self.binding.output_layout().ok_or("No neural evaluator.")?;
        let prediction = prediction.checked(outputs, request.input.vertices())?;
        let value = Arc::new(prediction);
        self.cache
            .insert(Arc::clone(&request.input), Arc::clone(&value));
        request.answer(value);
        self.drive(task, next)
    }

    fn drive(&mut self, mut task: Job<G>, ticket: Id) -> Result<Value> {
        loop {
            match task.advance()? {
                Step::Done((active, result)) => {
                    self.active = active;
                    return Ok(result);
                }
                Step::Evaluate(request) => {
                    if let Some(value) = self.cache.get(&request.input) {
                        request.answer(value);
                    } else {
                        let input = Batch::pack([request.input.parts()])?;
                        self.pending = Some(Pending {
                            task,
                            request,
                            ticket,
                        });
                        return Ok(json!({"ticket": ticket, "input": input}));
                    }
                }
            }
        }
    }
}
