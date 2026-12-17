//! Interactive driver. Dropping the pending task cancels its complete
//! traversal. Only a successfully completed search becomes reusable.
use super::{
    predictions::Cache,
    registry::Binding,
    task::{Request, Step, Task},
    tensors::Batch,
    Budget, Contract, Evaluate, Prediction, Registry, Search, Strategy,
};
use crate::{
    game::{Position, Sampler},
    Id, Result,
};
use serde::Deserialize;
use serde_json::{json, Value};
use std::{rc::Rc, sync::Arc};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Settings {
    visits: u32,
    time_ms: Option<u64>,
    seed: u32,
    #[serde(default)]
    actions: Vec<Id>,
    #[serde(default)]
    reset: bool,
    #[serde(default)]
    ownership: bool,
}

type Job = Task<'static, (Search, Value)>;

struct Pending {
    task: Job,
    request: Request,
    ticket: Id,
}

pub struct Analysis<G: Evaluate> {
    pub tree: Search,
    pub registry: Registry<G>,
    evaluator: &'static str,
    bind: Binding<G>,
    cache: Cache,
    pending: Option<Pending>,
}

impl<G: Evaluate> Analysis<G> {
    pub fn new(game: &G) -> Result<Self> {
        let registry = Registry::new(game)?;
        Ok(Self {
            evaluator: registry.default_id(),
            bind: registry.get(registry.default_id())?.prepare(game, None)?,
            registry,
            tree: Search::default(),
            cache: Cache::new(0),
            pending: None,
        })
    }

    pub fn select(&mut self, game: &G, id: &str, spec: Option<Value>) -> Result<()> {
        let entry = self.registry.get(id)?;
        let contract = spec.map(Contract::read).transpose()?;
        self.bind = entry.prepare(game, contract.as_ref())?;
        self.evaluator = entry.info.id;
        self.cache = Cache::new(16 << 20);
        self.tree.clear();
        Ok(())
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
        line: Rc<Vec<Position<G::State>>>,
        id: Id,
        settings: Settings,
        ticket: Id,
    ) -> Result<Value> {
        let prefix = Id::checked_offsets(&settings.actions, game.info().finish() + 1)
            .ok_or("Invalid action ID.")?;
        let mut tree = std::mem::take(&mut self.tree);
        if settings.reset {
            tree.clear();
        }
        // Binding owns the prepared evaluator. No references to the registry
        // or the host session can escape into the suspended future.
        let job = Job::new(|port| {
            let strategy = (self.bind)(&game, port, 0);
            async move {
                let p = &line[id.index()];
                let mut rng = Sampler(settings.seed.into());
                let mut evaluator = match strategy {
                    Strategy::Direct(pick) => {
                        if game.actor(p).is_none()
                            || game.forced(p).is_some()
                            || !game.outcomes(p).is_empty()
                        {
                            return Err("Choose a playable position for the engine.".into());
                        }
                        let sample = pick(&game, p, &prefix, &mut rng)?;
                        return Ok((tree, json!({"sample": sample})));
                    }
                    Strategy::Search(eval) => eval,
                };
                let budget = Budget::new(settings.visits, settings.time_ms);
                tree.start(&*game, id, p, &prefix, &mut evaluator).await?;
                tree.observe_ownership(settings.ownership);
                let reused = tree.visits();
                tree.run(&*game, p, budget, &mut rng, &mut evaluator, &line)
                    .await?;
                let report = json!(tree.report(&*game, p, reused)?);
                Ok((tree, report))
            }
        });
        self.drive(job, ticket)
    }

    pub fn resume(&mut self, ticket: Id, prediction: Prediction, next: Id) -> Result<Value> {
        if self.pending.as_ref().map(|p| p.ticket) != Some(ticket) {
            return Err("Stale prediction ticket.".into());
        }
        let Pending { task, request, .. } = self.pending.take().unwrap();
        let codec = self
            .registry
            .get(self.evaluator)?
            .codec()
            .ok_or("No neural evaluator.")?;
        let prediction = prediction.checked(&codec.contract.layout, request.input.vertices())?;
        let value = Arc::new(prediction);
        self.cache
            .insert(Arc::clone(&request.input), Arc::clone(&value));
        request.answer(value);
        self.drive(task, next)
    }

    fn drive(&mut self, mut task: Job, ticket: Id) -> Result<Value> {
        loop {
            match task.advance()? {
                Step::Done((tree, result)) => {
                    self.tree = tree;
                    return Ok(result);
                }
                Step::Evaluate(request) => {
                    debug_assert_eq!(request.player, 0);
                    if let Some(value) = self.cache.get(&request.input) {
                        request.answer(value);
                    } else {
                        let input = Batch::pack([request.input.as_ref()])?;
                        self.pending = Some(Pending {
                            task,
                            request,
                            ticket,
                        });
                        return Ok(json!({"ticket": ticket, "evaluation": input}));
                    }
                }
            }
        }
    }
}
