//! A searched move contributes one probability vector per non-forced
//! choice along its played path, in the rules' legal action order.
use super::{policy::Weight, Branch, Search};
use crate::{
    ai::tree::restore_children,
    game::{Game, Position},
    moves::Choice,
    Id, Result,
};

pub type PolicyTargets = Vec<Box<[f32]>>;

/// One entry of KL(target || prediction), in nats.
pub fn kl_term(target: f64, prediction: f32) -> f64 {
    if target > 0. {
        target * (target / f64::from(prediction).max(1e-100)).ln()
    } else {
        0.
    }
}

pub(super) fn finalize<G: Game>(
    tree: &Search,
    root: &[Weight],
    choice: &Choice,
    game: &G,
    position: &Position<G::State>,
) -> Result<(PolicyTargets, f64)> {
    let mut policies = PolicyTargets::new();
    let mut surprise = 0.;
    if root.len() > 1 {
        let sum = root.iter().map(|w| w.target).sum::<f64>();
        if !sum.is_finite() || sum <= 0. {
            return Err("Empty policy supervision.".into());
        }
        policies.push(
            root.iter()
                .zip(&tree.nodes[0].edges)
                .map(|(w, edge)| {
                    let p = w.target / sum;
                    surprise += kl_term(p, edge.prior);
                    p as f32
                })
                .collect(),
        );
    }
    // Every rollout completes the move, so visits at a later prefix are
    // exactly the sum of its children's visits, including optional Finish.
    let mut node = &tree.nodes[0];
    for (step, action) in choice.selections.iter().enumerate() {
        let next = node
            .edges
            .iter()
            .find(|e| e.action == action.index())
            .and_then(|e| e.child)
            .ok_or("Missing played search path.")?;
        node = &tree.nodes[next];
        let probability =
            |child: usize| f64::from(tree.nodes[child].visits) / f64::from(node.visits);
        // Compaction preserves exactly the visited edges. All omitted
        // actions have zero target probability and contribute zero KL.
        for edge in &node.edges {
            if let Some(child) = edge.child {
                surprise += kl_term(probability(child), edge.prior);
            }
        }
        if matches!(node.branch, Branch::Decision { sparse: true, .. }) {
            let draft = Id::offsets(&choice.selections[..=step]);
            let (legal, _) = game.inspect(position, &draft).into_actions(game.info());
            let mut policy = vec![0.; legal.len()].into_boxed_slice();
            restore_children(
                &node.edges,
                legal.into_iter().zip(&mut policy),
                |slot, child| *slot = probability(child) as f32,
            )?;
            policies.push(policy);
        } else if node.edges.len() > 1 {
            policies.push(
                node.edges
                    .iter()
                    .map(|e| e.child.map_or(0., probability) as f32)
                    .collect(),
            );
        }
    }
    // A decision has unit total weight shared equally by its real choices.
    let mean = surprise.max(0.) / policies.len().max(1) as f64;
    Ok((policies, mean))
}
