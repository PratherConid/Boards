mod root;
use super::{
    scorer::Scorer,
    tree::{Branch, Node},
    utility::{RootProjection, SearchSettings},
    Evaluate, Projection, Puct, Utility,
};
use crate::{game::Position, moves::ActionPoint, Result};
#[cfg(all(feature = "training", not(target_arch = "wasm32")))]
pub(super) use root::draw;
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
        point: ActionPoint,
        puct: Puct,
        settings: &SearchSettings<G>,
        evaluator: &mut Scorer<G>,
    ) -> Result<Self> {
        debug_assert!(point.legal.len() > 1);
        let prediction = evaluator
            .predict(game, root, &point.prefix, &point.legal)
            .await?;
        let projection = evaluator
            .utility
            .prepare(game, settings, &prediction.forecast)?;
        let estimate = projection.project(game, root, prediction.forecast)?;
        let node = Node::decision(point, root.actor.index(), prediction.logits, estimate);
        let tree = Tree {
            puct,
            nodes: vec![node],
            ownership: None,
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

    /// Expand one player node per simulation. A new pending selection is
    /// already a valid leaf, even when no board transition has happened.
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
        for completed in 1..=(u32::MAX - tree.visits()) {
            path.clear();
            let mut i = 0;
            let first = rollouts.root.select(&tree.nodes, rollouts.rng, &tree.puct);
            loop {
                path.push(i);
                let node = &tree.nodes[i];
                let slot = if i == 0 {
                    first
                } else {
                    node.select(&tree.nodes, rollouts.rng, &tree.puct, false)
                };
                let edge = &node.edges[slot];
                let child = edge.child.unwrap_or(tree.nodes.len());
                if child == positions.len() || positions[child].is_none() {
                    let (next, frontier) =
                        node.follow(game, positions[i].as_ref().unwrap(), edge.action)?;
                    if child == positions.len() {
                        let new = Node::expand(game, &next, frontier, evaluator, &self.projection)
                            .await?;
                        tree.nodes.push(new);
                        tree.nodes[i].edges[slot].child = Some(child);
                        positions.push(Some(next));
                    } else {
                        positions[child] = Some(next);
                    }
                }
                i = child;
                let next = &mut tree.nodes[i];
                match next.branch {
                    Branch::Terminal { .. } => break,
                    Branch::Decision { .. } if next.visits == 0 => break,
                    Branch::Decision { .. } => {
                        next.materialize(game, positions[i].as_ref().unwrap(), evaluator)
                            .await?
                    }
                    Branch::Chance(_) => {}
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
