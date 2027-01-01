mod candidates;
mod root;
mod selection;
mod settings;
#[cfg(test)]
mod tests;
use super::{
    scorer::Scorer,
    tree::Node,
    utility::{RootProjection, SearchSettings},
    Evaluate, Projection, Puct, PuctMode, Utility,
};
use crate::{
    frontier::{ActionPoint, Frontier},
    game::Position,
    Result,
};
pub(super) use root::{Rollouts, RootPolicy};
use selection::Selection;
pub(crate) use settings::{PlayerOptions, PlayerSearch};
use std::rc::Rc;
#[cfg(all(feature = "training", not(target_arch = "wasm32")))]
pub(super) use {candidates::Candidates, root::draw};

impl PuctMode {
    /// Selection and compaction must agree on which priors a bandit can see.
    fn joins(self, parent: &Node, child: &Node) -> bool {
        matches!(
            (self, &parent.frontier, &child.frontier),
            (Self::Flat, Frontier::Decision(a, _), Frontier::Decision(b, _)) if a.actor == b.actor
        )
    }
}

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

    /// Only the starting node of each bandit is materialized on entry.
    /// Preserve all other priors it needs to choose a path.
    fn compact(&mut self) {
        for i in 0..self.nodes.len() {
            let (earlier, later) = self.nodes.split_at_mut(i + 1);
            let parent = &earlier[i];
            for j in parent.edges.iter().filter_map(|edge| edge.child) {
                let child = &mut later[j - i - 1];
                if !self.puct.mode.joins(parent, child) {
                    child.compact();
                }
            }
        }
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
        point: &ActionPoint,
        legal: Vec<usize>,
        settings: &PlayerSearch<SearchSettings<G>>,
        evaluator: &mut Scorer<G>,
    ) -> Result<Self> {
        debug_assert!(legal.len() > 1);
        let prediction = evaluator.predict(game, root, point, &legal).await?;
        let projection =
            evaluator
                .utility
                .prepare(game, &settings.utility, &prediction.forecast)?;
        let estimate = projection.project(game, root, prediction.forecast)?;
        let node = Node::decision(point.clone(), legal, prediction.logits, estimate);
        let tree = Tree {
            puct: settings.puct,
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
                self.tree.compact();
            }
            if done || self.tree.visits() == u32::MAX {
                return Ok(());
            }
        }
    }

    /// Expand one player node per simulation. Chance events do not end a rollout.
    async fn run_batch(
        &mut self,
        game: &G,
        root: &Position<G::State>,
        rollouts: &mut Rollouts<'_, impl RootPolicy>,
        evaluator: &mut Scorer<G>,
        previous: u32,
        window: u32,
    ) -> Result<bool> {
        let mut positions = vec![None; self.tree.nodes.len()];
        positions[0] = Some(Rc::new(game.simulation_root(root)));
        let mut path = vec![];
        let mut selection = Selection::default();
        for completed in 1..=(u32::MAX - self.tree.visits()) {
            path.clear();
            let mut i = 0;
            loop {
                for slot in selection.select(&self.tree, i, rollouts) {
                    path.push((i, slot));
                    i = self
                        .follow(game, evaluator, &mut positions, i, slot)
                        .await?;
                }
                let next = &self.tree.nodes[i];
                match next.frontier {
                    Frontier::Terminal { .. } => break,
                    Frontier::Decision(..) if next.visits == 0 => break,
                    _ => {}
                }
            }
            if let Some(stats) = &mut self.tree.ownership {
                if let Some(colors) = game.ownership(positions[i].as_ref().unwrap()) {
                    stats.record(colors);
                }
            }
            // Expansion places each parent before its
            // children. Borrow the leaf's predictions throughout backup.
            let (ancestors, leaves) = self.tree.nodes.split_at_mut(i);
            let leaf = &mut leaves[0];
            leaf.visits += 1;
            rollouts.root.observe(path[0].1, &leaf.estimate.utilities);
            for &(ancestor, _) in path.iter().rev() {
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

    /// Follow one action, regardless of how many actions PUCT chose together.
    async fn follow(
        &mut self,
        game: &G,
        evaluator: &mut Scorer<G>,
        positions: &mut Vec<Option<Rc<Position<G::State>>>>,
        parent: usize,
        slot: usize,
    ) -> Result<usize> {
        let nodes = &mut self.tree.nodes;
        let edge = &nodes[parent].edges[slot];
        if let Some(child) = edge.child {
            if positions[child].is_some() {
                return Ok(child);
            }
        }
        let position = positions[parent].as_ref().unwrap();
        let (next, frontier) = nodes[parent]
            .frontier
            .advance(game, position, edge.action)?;
        if let Some(child) = edge.child {
            nodes[child]
                .materialize(game, &next, frontier, evaluator)
                .await?;
            positions[child] = Some(next);
            return Ok(child);
        }
        let new = Node::expand(game, &next, frontier, evaluator, &self.projection).await?;
        let child = nodes.len();
        nodes[parent].edges[slot].child = Some(child);
        nodes.push(new);
        positions.push(Some(next));
        Ok(child)
    }
}
