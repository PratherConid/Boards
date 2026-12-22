//! Keep the newest trainable rows in each split. Only the game straddling
//! the cutoff needs its per-prefix statistics recomputed.
use super::{
    super::{files, runner::game_record::GameRecord, store::Store},
    stats::Prefix,
    Game, Partition, Records, Result,
};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

/// One entry per completed game, including games evicted on arrival. A
/// wider window can recover them from the original split and raw record.
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Reference {
    pub id: usize,
    partition: Partition,
    size: usize,
}

impl From<&Game> for Reference {
    fn from(game: &Game) -> Self {
        Self {
            id: game.loc.id,
            partition: game.partition.expect("games have been split"),
            size: game.size,
        }
    }
}

/// A suffix of a verified game. The underlying game stays intact, so
/// sampler draws and deferred decisions use absolute decision indices.
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Retained {
    pub first_decision: usize,
    pub decisions: usize,
    pub rows: usize,
    pub prefixes: BTreeMap<usize, Prefix>,
}

impl Retained {
    /// A decision's trained prefixes share unit weight. Include the entire
    /// oldest decision when the cutoff falls between two of its prefixes.
    pub(super) fn tail(game: &GameRecord, limit: usize) -> Self {
        let mut rows = 0;
        let mut first = game.decisions.len();
        while rows < limit && first > 0 {
            first -= 1;
            rows += game.decisions[first].rows.len();
        }
        let mut prefixes = BTreeMap::<usize, Prefix>::new();
        for decision in &game.decisions[first..] {
            for row in &decision.rows {
                prefixes
                    .entry(row.prefix)
                    .or_default()
                    .observe(row, decision.weight());
            }
        }
        Self {
            first_decision: first,
            decisions: game.decisions.len() - first,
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

    fn restore_game(&mut self, entry: Reference, limit: usize) -> Result<Game> {
        let (record, bytes) = self.load(entry.id)?;
        let retained = self.retained(entry.id, limit)?;
        let mut game = Game::metadata(entry.id, record, bytes, entry.size, retained)?;
        game.partition = Some(entry.partition);
        Ok(game)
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
                || (retained.first_decision > 0 && retained.rows < remaining)
            {
                let mut cut = game.clone();
                cut.retained = self.retained(game.loc.id, remaining)?;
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
        #[derive(Deserialize)]
        struct History {
            fresh: Vec<Reference>,
        }
        let before = tail.last().map_or(usize::MAX, |&i| games[i].loc.id);
        for i in (1..iteration).rev() {
            if remaining == 0 {
                break;
            }
            let history: History = files::read(&store.iteration(i).folder.join("dataset.json"))?;
            for entry in history.fresh.into_iter().rev() {
                if entry.partition != partition || entry.id >= before {
                    continue;
                }
                let item = self.restore_game(entry, remaining)?;
                remaining = remaining.saturating_sub(item.retained.rows);
                tail.push(games.len());
                games.push(item);
                if remaining == 0 {
                    break;
                }
            }
        }
        if remaining != 0 {
            return Err("Replay history is missing training or validation rows.".into());
        }
        tail.reverse();
        Ok(tail)
    }
}
