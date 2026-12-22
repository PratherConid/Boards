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

pub(super) fn finalize<G: Game>(
    tree: &Search,
    root: &[Weight],
    choice: &Choice,
    game: &G,
    position: &Position<G::State>,
) -> Result<PolicyTargets> {
    let mut policies = PolicyTargets::new();
    if root.len() > 1 {
        let sum = root.iter().map(|w| w.target).sum::<f64>();
        if !sum.is_finite() || sum <= 0. {
            return Err("Empty policy supervision.".into());
        }
        policies.push(root.iter().map(|w| (w.target / sum) as f32).collect());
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
            |child: usize| (f64::from(tree.nodes[child].visits) / f64::from(node.visits)) as f32;
        if matches!(node.branch, Branch::Decision { sparse: true, .. }) {
            let draft = Id::offsets(&choice.selections[..=step]);
            let (legal, _) = game.inspect(position, &draft).into_actions(game.info());
            let mut policy = vec![0.; legal.len()].into_boxed_slice();
            restore_children(
                &node.edges,
                legal.into_iter().zip(&mut policy),
                |slot, child| *slot = probability(child),
            )?;
            policies.push(policy);
        } else if node.edges.len() > 1 {
            policies.push(
                node.edges
                    .iter()
                    .map(|e| e.child.map_or(0., probability))
                    .collect(),
            );
        }
    }
    Ok(policies)
}
