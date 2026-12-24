//! Estimate the security of existing chains and prioritize local tactics.
//! Unsettled territory can change owners with one move, so we leave exact
//! region scoring to the game and to the check for a winning final pass.
use super::super::{algo::Group, config::Turn, Go, Placement, State};
use crate::{
    ai::{Evaluation, Forecast},
    game::Position,
    Id,
};
mod policy;

#[derive(Clone, Copy)]
struct Chain<'a> {
    group: &'a Group,
    mine: bool,
    scores: bool,
    guarded: bool,
}

/// Build a direct index for all neighboring-chain queries during this evaluation.
/// Share this pass over the groups with the value calculation.
fn position<'a>(game: &Go, p: &'a Position<State>) -> (Forecast, Vec<Option<Chain<'a>>>) {
    let world = &p.state.world;
    let cfg = game.rules();
    let n = world.cells().len();
    let density = world.board.occupied() as f64 / n as f64;
    let mut at = vec![None; n];
    let mut points = vec![(0., 0.); cfg.counts.colors];
    let turn = &cfg.turns[p.ply % cfg.counts.turns];
    for group in world.board.groups() {
        let k = Id::new(group.color - 1).index();
        let scoring = &cfg.scoring[k];
        let chain = Chain {
            group,
            mine: scoring.benefits(p.actor.index()),
            scores: scoring.has_beneficiary(),
            guarded: !turn.capturable(group, world.cells()),
        };
        for i in &group.members {
            at[i.index()] = Some(chain);
        }
        let liberties = group.liberties.len() as f64;
        // Net exposure is high in atari and falls quickly when liberties
        // are added. An empty point can give breathing room to several chains.
        let risk = if chain.guarded {
            0.
        } else {
            1.25 / liberties.max(1.).powi(2)
        };
        // Survival contributes to the stone estimate and spare liberties
        // to potential territory. Area scoring adds the two as before.
        let (stones, territory) = &mut points[k];
        *stones += group.members.len() as f64 * (1. - risk);
        *territory += 0.8 * (liberties - 2.).max(0.);
    }
    let scores = game.core.seat_scores(world, points);
    let magnitude = 0.36 + 0.54 * density;
    let scale = 0.9 * (n as f64).sqrt();
    let forecast =
        super::utility::forecast(scores, |lead| (magnitude * libm::tanh(lead / scale)) as f32);
    (forecast, at)
}

fn pass(game: &Go, p: &Position<State>) -> f32 {
    let world = &p.state.world;
    if world.passes + 1 >= game.rules().counts.turns {
        // A final pass skips cleanup. Its outcome can be read directly.
        let scores = game.core.score(world).seats;
        if scores.iter().enumerate().all(|(i, &s)| {
            i == p.actor.index()
                || world.resigned.contains(&i.into())
                || s < scores[p.actor.index()]
        }) {
            return 24.;
        }
    }
    -1.5
}

pub(super) fn evaluate(
    game: &Go,
    p: &Position<State>,
    prefix: &[usize],
    actions: &[usize],
) -> Evaluation {
    let (forecast, at) = position(game, p);
    let site = prefix.first().copied();
    let n = game.core.info.board.len();
    let mut weights = vec![
        f32::NEG_INFINITY;
        if site.is_some() {
            game.rules().counts.colors
        } else {
            n
        }
    ];
    let world = &p.state.world;
    // A pass repeats the same arrangement by definition. Wait for a
    // placement to return to a previous board before using this preference.
    let returning = world.passes == 0 && world.history.revisited;
    let mut prior = policy::Prior::new(game, p, &at);
    for &m in &p.state.legal.placements {
        if site.is_some_and(|s| s != m.site()) {
            continue;
        }
        // Pick a vertex first, then a color when this vertex has alternatives.
        let key = if site.is_some() {
            m.color_index()
        } else {
            m.site()
        };
        let repetition = if returning && m.revisit { 6. } else { 0. };
        weights[key] = weights[key].max(prior.weight(m) - repetition);
    }
    let logits = actions
        .iter()
        .map(|&action| {
            if action == game.core.info.finish() {
                pass(game, p)
            } else if site.is_some() {
                weights[action - n]
            } else {
                weights[action]
            }
        })
        .collect();
    Evaluation { forecast, logits }
}
