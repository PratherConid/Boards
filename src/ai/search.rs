mod root;
use super::{
    scorer::Scorer,
    tree::{Branch, Decision, Node},
    utility::{RootProjection, SearchSettings},
    Evaluate, Puct, Utility,
};
use crate::{
    game::{Position, Status},
    Result,
};
pub(super) use root::{Rollouts, RootPolicy};
use std::rc::Rc;

/// A tree contains predictions, choices and statistics, never game snapshots.
/// Each batch owns its simulated positions, including any resources the
/// game attaches to them. Only search statistics survive across batches.
#[derive(Default)]
pub struct Tree {
    pub(super) puct: Puct,
    pub(super) nodes: Vec<Node>,
    pub(super) ownership: Option<super::report::Ownership>,
    pub(super) prefix: Vec<usize>,
}

impl Tree {
    pub fn visits(&self) -> u32 {
        self.nodes[0].visits
    }
}

/// One immutable projection for every backup at this root. Only interactive
/// analysis may extend the same search with another visit budget.
pub struct Search<G: Evaluate> {
    pub tree: Tree,
    projection: RootProjection<G>,
}

impl<G: Evaluate> Search<G> {
    pub async fn start(
        game: &G,
        root: &Position<G::State>,
        prefix: Vec<usize>,
        puct: Puct,
        settings: &SearchSettings<G>,
        evaluator: &mut Scorer<G>,
    ) -> Result<Self> {
        let Status::Decision { actor } = game.status(root) else {
            return Err("Select a playable position for analysis.".into());
        };
        let need = evaluator.utility.needs_root_forecast(game, settings);
        let decision = Decision::evaluate(game, root, &prefix, evaluator, need).await?;
        let projection = evaluator
            .utility
            .prepare(game, settings, &decision.forecast)?;
        let node = decision.project(game, root, actor.index(), &projection)?;
        let tree = Tree {
            puct,
            nodes: vec![node],
            ownership: None,
            prefix,
        };
        Ok(Self { tree, projection })
    }

    /// Bound the number of simulated boards held at once. Large
    /// budgets still get all requested visits. Only the scratch data changes.
    pub async fn run(
        &mut self,
        game: &G,
        root: &Position<G::State>,
        rollouts: &mut Rollouts<'_, impl RootPolicy>,
        evaluator: &mut Scorer<G>,
    ) -> Result<()> {
        let window = (262_144 / game.info().board.len().max(1)).max(1) as u32;
        let initial = self.tree.visits();
        if rollouts.budget.visits == 0 || initial == u32::MAX {
            return Err("Invalid visit budget.".into());
        }
        loop {
            let previous = self.tree.visits() - initial;
            let done = self
                .run_batch(game, root, rollouts, evaluator, previous, window)
                .await?;
            if self.tree.nodes.len() > window as usize {
                for node in self.tree.nodes.iter_mut().skip(1) {
                    node.compact();
                }
            }
            if done || self.tree.visits() == u32::MAX {
                return Ok(());
            }
        }
    }

    /// One simulation always reaches at least one complete decision. Prefix
    /// nodes borrow their base board. Only Finish or a rule event advances it.
    async fn run_batch(
        &mut self,
        game: &G,
        root: &Position<G::State>,
        rollouts: &mut Rollouts<'_, impl RootPolicy>,
        evaluator: &mut Scorer<G>,
        previous: u32,
        window: u32,
    ) -> Result<bool> {
        let tree = &mut self.tree;
        let mut positions = vec![None; tree.nodes.len()];
        positions[0] = Some(Rc::new(game.simulation_root(root)));
        let mut path = vec![];
        let mut prefix = vec![];
        for completed in 1..=(u32::MAX - tree.visits()) {
            path.clear();
            prefix.clone_from(&tree.prefix);
            let mut i = 0;
            let first = rollouts.root.select(&tree.nodes, rollouts.rng, &tree.puct);
            let mut advances = 0;
            let mut need_prediction = tree.visits() == 0;
            loop {
                path.push(i);
                let node = &tree.nodes[i];
                if need_prediction && advances == 0 && node.edges.len() > 1 {
                    rollouts.root.initial_prediction(node);
                    need_prediction = false;
                }
                let slot = if i == 0 {
                    first
                } else {
                    node.select(&tree.nodes, rollouts.rng, &tree.puct, false)
                };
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
                    Branch::Terminal { .. } => unreachable!(),
                };
                let chance = match &node.branch {
                    Branch::Chance(table) => Some(&table.ids()[edge.action]),
                    _ => None,
                };
                if play.is_some() || chance.is_some() {
                    advances += 1;
                    prefix.clear();
                }

                let child = edge.child.unwrap_or(tree.nodes.len());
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
                        let new =
                            Node::expand(game, &next, &prefix, evaluator, &self.projection).await?;
                        tree.nodes.push(new);
                        tree.nodes[i].edges[slot].child = Some(child);
                        positions.push(Some(next));
                    } else {
                        positions[child] = Some(next);
                    }
                }
                i = child;
                tree.nodes[i]
                    .materialize(game, positions[i].as_ref().unwrap(), &prefix, evaluator)
                    .await?;
                let next = &tree.nodes[i];
                // A forced continuation costs no policy evaluation. Bound the
                // length of forced runs in variants that can retry forever.
                if matches!(next.branch, Branch::Terminal { .. })
                    || (advances > 0
                        && next.visits == 0
                        && matches!(next.branch, Branch::Decision { .. })
                        && (next.edges.len() > 1 || advances >= 16))
                {
                    break;
                }
            }
            if let Some(stats) = &mut tree.ownership {
                if let Some(colors) = game.ownership(positions[i].as_ref().unwrap()) {
                    stats.record(colors);
                }
            }
            // Expansion places each parent before its
            // children. Borrow the leaf's predictions throughout backup.
            let (ancestors, leaves) = tree.nodes.split_at_mut(i);
            let leaf = &mut leaves[0];
            leaf.visits += 1;
            rollouts.root.observe(first, &leaf.estimate.utilities);
            for &ancestor in path.iter().rev() {
                ancestors[ancestor].record(&leaf.estimate);
            }
            if rollouts.budget.finished(previous + completed) {
                return Ok(true);
            }
            if completed >= window {
                return Ok(false);
            }
        }
        Ok(true)
    }
}
