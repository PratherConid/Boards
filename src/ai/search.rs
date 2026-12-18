#[cfg(all(feature = "training", not(target_arch = "wasm32")))]
mod trace;
use super::{
    scorer::Scorer,
    tree::{Branch, Node},
    Budget, Evaluate,
};
use crate::{
    game::{Position, Sampler},
    moves::Choice,
    Id, Result,
};
use std::rc::Rc;
#[cfg(all(feature = "training", not(target_arch = "wasm32")))]
pub(super) use trace::{DecisionOptions, Trace};

/// A tree contains predictions, choices and statistics, never game snapshots.
/// The position cache lives only for one run. Dropping it lets the engine
/// reclaim speculative superko IDs without invalidating the retained tree.
#[derive(Default)]
pub struct Search {
    pub(super) nodes: Vec<Node>,
    pub(super) ownership: Option<super::report::Ownership>,
    pub(super) prefix: Vec<usize>,
    position: Id,
    /// Only training requests add exploration at the root. Track the actual
    /// overrides separately from ordinary PUCT visits for policy targets.
    exploratory: Vec<u32>,
}

impl Search {
    pub fn observe_ownership(&mut self, enabled: bool) {
        self.ownership = enabled.then(Default::default);
    }

    pub fn clear(&mut self) {
        self.nodes.clear();
        self.prefix.clear();
        self.exploratory.clear();
        self.ownership = None;
    }

    pub fn visits(&self) -> u32 {
        self.nodes.first().map_or(0, |root| root.visits)
    }

    pub async fn start<G: Evaluate>(
        &mut self,
        game: &G,
        id: Id,
        root: &Position<G::State>,
        prefix: &[usize],
        evaluator: &mut Scorer<G>,
    ) -> Result<()> {
        if self.position != id || self.prefix != prefix {
            self.clear();
        }
        if self.nodes.is_empty() {
            if game.actor(root).is_none()
                || game.forced(root).is_some()
                || !game.outcomes(root).is_empty()
            {
                return Err("Select a playable position for analysis.".into());
            }
            self.position = id;
            self.prefix = prefix.to_vec();
            self.nodes
                .push(Node::expand(game, root, prefix, evaluator).await?);
        }
        self.nodes[0]
            .materialize(game, root, prefix, evaluator)
            .await
    }

    /// Bound the number of cached boards between history cleanups. Large
    /// budgets still get all requested visits. Only the scratch data changes.
    pub async fn run<G: Evaluate>(
        &mut self,
        game: &G,
        root: &Position<G::State>,
        budget: Budget,
        rng: &mut Sampler,
        evaluator: &mut Scorer<G>,
        retained: &[Position<G::State>],
    ) -> Result<()> {
        let window = (262_144 / game.info().board.len().max(1)).max(1) as u32;
        let initial = self.visits();
        if self.nodes.is_empty() || budget.visits == 0 || initial == u32::MAX {
            return Err("Invalid visit budget.".into());
        }
        loop {
            let previous = self.visits() - initial;
            let mut done = false;
            let result = self
                .run_batch(game, root, rng, evaluator, |completed| {
                    done = budget.finished(previous + completed);
                    done || completed >= window
                })
                .await;
            // Only the recorded line owns long-lived superko identities.
            game.after_rollback(retained);
            result?;
            if self.nodes.len() > window as usize {
                for node in self.nodes.iter_mut().skip(1) {
                    node.compact();
                }
            }
            if done || self.visits() == u32::MAX {
                return Ok(());
            }
        }
    }

    /// One simulation always reaches at least one complete decision. Prefix
    /// nodes borrow their base board. Only Finish or a rule event advances it.
    async fn run_batch<G: Evaluate>(
        &mut self,
        game: &G,
        root: &Position<G::State>,
        rng: &mut Sampler,
        evaluator: &mut Scorer<G>,
        mut finished: impl FnMut(u32) -> bool,
    ) -> Result<()> {
        let mut positions = vec![None; self.nodes.len()];
        positions[0] = Some(Rc::new(root.clone()));
        let mut path = vec![];
        let mut prefix = vec![];
        for completed in 1..=(u32::MAX - self.visits()) {
            path.clear();
            prefix.clone_from(&self.prefix);
            let mut i = 0;
            let mut advances = 0;
            loop {
                path.push(i);
                let node = &self.nodes[i];
                let mut slot = node.select(&self.nodes, rng, &evaluator.policy);
                if i == 0 && !self.exploratory.is_empty() {
                    if let Some(other) =
                        node.underexplored(&self.nodes, evaluator.policy.forced_visits)
                    {
                        if slot != other {
                            slot = other;
                            self.exploratory[slot] += 1;
                        }
                    }
                }
                let edge = &node.edges[slot];
                let play = match &node.branch {
                    Branch::Decision { complete, .. } if edge.action == game.info().finish() => {
                        Some(complete.as_ref().ok_or("Invalid Finish action.")?)
                    }
                    Branch::Decision { .. } => {
                        prefix.push(edge.action);
                        None
                    }
                    Branch::Automatic(choice) => Some(choice),
                    Branch::Chance(_) => None,
                    Branch::Terminal => unreachable!(),
                };
                let chance = match &node.branch {
                    Branch::Chance(table) => Some(&table.ids()[edge.action]),
                    _ => None,
                };
                if play.is_some() || chance.is_some() {
                    advances += 1;
                    prefix.clear();
                }

                let child = edge.child.unwrap_or(self.nodes.len());
                if child == positions.len() || positions[child].is_none() {
                    let parent = positions[i].as_ref().unwrap();
                    let next = if let Some(choice) = play {
                        Rc::new(game.play(parent, choice)?)
                    } else if let Some(outcome) = chance {
                        Rc::new(game.resolve(parent, outcome)?)
                    } else {
                        Rc::clone(parent)
                    };
                    if child == positions.len() {
                        let new = Node::expand(game, &next, &prefix, evaluator).await?;
                        self.nodes.push(new);
                        self.nodes[i].edges[slot].child = Some(child);
                        positions.push(Some(next));
                    } else {
                        positions[child] = Some(next);
                    }
                }
                i = child;
                self.nodes[i]
                    .materialize(game, positions[i].as_ref().unwrap(), &prefix, evaluator)
                    .await?;
                let next = &self.nodes[i];
                // A forced continuation costs no policy evaluation. Bound the
                // length of forced runs in variants that can retry forever.
                if matches!(next.branch, Branch::Terminal)
                    || (advances > 0
                        && next.visits == 0
                        && matches!(next.branch, Branch::Decision { .. })
                        && (next.edges.len() > 1 || advances >= 16))
                {
                    break;
                }
            }
            if let Some(stats) = &mut self.ownership {
                if let Some(colors) = game.ownership(positions[i].as_ref().unwrap()) {
                    stats.record(colors);
                }
            }
            let values = self.nodes[i].values.clone();
            self.nodes[i].record(&values);
            for &ancestor in path.iter().rev() {
                self.nodes[ancestor].record(&values);
            }
            if finished(completed) {
                break;
            }
        }
        Ok(())
    }

    pub fn played(&mut self, from: Id, to: Id, choice: &Choice, finish: usize) {
        if self.nodes.is_empty() {
            return;
        }
        let mut target = None;
        if from == self.position {
            if let Branch::Automatic(forced) = &self.nodes[0].branch {
                if forced.r#move == choice.r#move {
                    target = self.nodes[0].edges[0].child;
                }
            } else {
                self.paths(0, finish, |candidate, child, _| {
                    if candidate.r#move == choice.r#move
                        && target.is_none_or(|i| self.nodes[child].visits > self.nodes[i].visits)
                    {
                        target = Some(child);
                    }
                });
            }
        }
        match target {
            Some(index) => self.promote(index, to),
            None => self.clear(),
        }
    }

    pub fn resolved(&mut self, from: Id, to: Id, outcome: &str) {
        let target = self.nodes.first().and_then(|node| {
            let Branch::Chance(table) = &node.branch else {
                return None;
            };
            node.edges[table.ids().iter().position(|id| id == outcome)?].child
        });
        if let Some(child) = target.filter(|_| self.position == from) {
            self.promote(child, to);
        } else {
            self.clear();
        }
    }

    /// Compact the reachable subtree. Each node has exactly one parent.
    fn promote(&mut self, root: usize, to: Id) {
        let mut old = std::mem::take(&mut self.nodes)
            .into_iter()
            .map(Some)
            .collect::<Vec<_>>();
        self.nodes.push(old[root].take().unwrap());
        self.position = to;
        self.prefix.clear();
        self.exploratory.clear();
        self.ownership = None;
        let mut i = 0;
        while i < self.nodes.len() {
            for j in 0..self.nodes[i].edges.len() {
                if let Some(child) = self.nodes[i].edges[j].child {
                    self.nodes[i].edges[j].child = Some(self.nodes.len());
                    self.nodes.push(old[child].take().unwrap());
                }
            }
            i += 1;
        }
    }
}
