//! Keep the newest trainable rows in each split. Only the game straddling
//! the cutoff needs its per-prefix statistics recomputed.
use super::{
    super::{runner::game_record::GameRecord, store::Store},
    history::{History, Rows},
    stats::Prefix,
    Game, Partition, Records, Result,
};
use std::collections::BTreeMap;

/// A suffix of a verified game. The underlying game stays intact, so
/// sampler draws and deferred decisions use absolute sample indices.
#[derive(Clone)]
pub struct Retained {
    pub first_sample: usize,
    pub decisions: usize,
    pub rows: usize,
    pub prefixes: BTreeMap<usize, Prefix>,
}

impl Retained {
    /// A decision's trained prefixes share unit weight. Include the entire
    /// oldest decision when the cutoff falls between two of its prefixes.
    pub(super) fn tail(game: &GameRecord, limit: usize) -> Self {
        let mut rows = 0;
        let mut samples = game.samples();
        let count = samples.len();
        let mut prefixes = BTreeMap::<usize, Prefix>::new();
        while rows < limit {
            let Some(sample) = samples.next_back() else {
                break;
            };
            let decision = sample.decision;
            rows += decision.rows.len();
            for pick in sample.picks() {
                prefixes
                    .entry(pick.row.prefix)
                    .or_default()
                    .observe(pick.policy(0), decision.weight());
            }
        }
        Self {
            first_sample: samples.len(),
            decisions: count - samples.len(),
            rows,
            prefixes,
        }
    }
}

impl Records<'_> {
    pub fn retained(&self, id: usize, rows: usize) -> Result<Retained> {
        let game = self.games.get(&id).ok_or("Missing retained game.")?;
        Ok(Retained::tail(game, rows))
    }

    /// Return indices so fresh coverage can still see each complete game.
    /// Only changed or missing entries need a new slot.
    pub(super) fn retain_tail(
        &mut self,
        store: &Store,
        iteration: usize,
        games: &mut Vec<Game>,
        partition: Partition,
        mut remaining: usize,
    ) -> Result<Vec<usize>> {
        let mut tail = vec![];
        for i in (0..games.len()).rev() {
            if remaining == 0 {
                break;
            }
            let game = &games[i];
            if game.partition != Some(partition) {
                continue;
            }
            let retained = &game.retained;
            let index = if retained.rows > remaining
                || (retained.first_sample > 0 && retained.rows < remaining)
            {
                let mut cut = game.clone();
                cut.retained = self.retained(game.id, remaining)?;
                games.push(cut);
                games.len() - 1
            } else {
                i
            };
            remaining = remaining.saturating_sub(games[index].retained.rows);
            tail.push(index);
        }
        // Normally all needed rows are still resident. If the window grew
        // faster than the split, recover only the missing older games.
        if remaining != 0 {
            let state = store.state()?;
            let history = History::read(store, &state, iteration - 1)?;
            let before = tail.last().map_or(usize::MAX, |&i| games[i].id);
            let mut rows = Rows::default();
            *rows.for_split(partition) = remaining;
            let older = self.restore(history, before, rows, None)?;
            let first = games.len();
            games.extend(older);
            tail.extend((first..games.len()).rev());
        }
        tail.reverse();
        Ok(tail)
    }
}
