//! Keep the newest trainable rows in each split. Only the game straddling
//! the cutoff needs its per-prefix statistics recomputed.
use super::{
    super::{files, runner::targets::Example, store::Store},
    stats::Prefix,
    Game, Partition, Record, Records, Result,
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
    pub feature_bytes: usize,
}

impl From<&Game> for Reference {
    fn from(game: &Game) -> Self {
        Self {
            id: game.loc.id,
            partition: game.partition.expect("games have been split"),
            size: game.size,
            feature_bytes: game.feature_bytes,
        }
    }
}

/// A suffix of a verified game. The underlying game stays intact, so
/// sampler draws and deferred decisions use absolute decision indices.
#[derive(Serialize, Deserialize)]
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
    pub fn tail(rows: &[Example], limit: usize) -> Result<Self> {
        if limit == 0 || limit > rows.len() {
            return Err("Invalid retained row count.".into());
        }
        let mut start = rows.len() - limit;
        while start > 0 && rows[start - 1].node == rows[start].node {
            start -= 1;
        }
        let count = |slice: &[Example]| slice.chunk_by(|a, b| a.node == b.node).count();
        let mut prefixes = BTreeMap::<usize, Prefix>::new();
        for row in &rows[start..] {
            prefixes
                .entry(row.draft.len())
                .or_default()
                .observe(row, &row.targets()?);
        }
        Ok(Self {
            first_decision: count(&rows[..start]),
            decisions: count(&rows[start..]),
            rows: rows.len() - start,
            prefixes,
        })
    }
}

impl Records<'_> {
    fn restore_game(&self, entry: Reference, limit: usize) -> Result<Game> {
        let raw = self.raw(entry.id)?;
        let record: Record = serde_json::from_slice(&raw)?;
        let retained = Retained::tail(&record.examples, limit.min(record.examples.len()))?;
        let mut game = Game::metadata(
            entry.id,
            record,
            raw.len(),
            entry.size,
            entry.feature_bytes,
            retained,
        )?;
        game.partition = Some(entry.partition);
        Ok(game)
    }

    /// Return indices so fresh coverage can still see each complete game.
    /// Only changed or missing entries need a new slot.
    pub(super) fn retain_tail(
        &self,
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
                games.push(self.restore_game(Reference::from(game), remaining)?);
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
