//! Batches borrow the frozen window. Optimization takes whole decisions,
//! while measurement and export may visit a subset of their rows.
use super::{
    data::{window::Window, Partition},
    runner::game_record::Pick,
    sampling::Draws,
    Result,
};

#[derive(Clone, Copy)]
pub enum Selection {
    Validation,
    Export,
}

impl Window<'_> {
    pub fn draw(&self, draws: &mut Draws, count: usize) -> Result<Vec<Pick<'_>>> {
        let mut picks = vec![];
        let mut decisions = 0;
        for _ in 0..count {
            let Some(draw) = draws.next() else {
                break;
            };
            let rows = self.record(draw.id)?.picks(draw.index);
            if !draws.accept(draw, rows.len()) {
                break;
            }
            decisions += 1;
            picks.extend(rows);
        }
        if !picks.is_empty() {
            draws.batch(decisions, picks.len());
        }
        Ok(picks)
    }

    pub fn visit(
        &self,
        selection: Selection,
        limit: usize,
        mut visit: impl FnMut(&[Pick]) -> Result<()>,
    ) -> Result<()> {
        let partition = match selection {
            Selection::Export
                if !self
                    .games
                    .iter()
                    .any(|g| g.partition == Some(Partition::Valid)) =>
            {
                Partition::Train
            }
            _ => Partition::Valid,
        };
        let mut batch = vec![];
        for item in self.games.iter().filter(|g| g.partition == Some(partition)) {
            let game = self.record(item.id)?;
            let rows =
                (item.retained.first_decision..game.decisions.len()).flat_map(|i| game.picks(i));
            for pick in rows {
                batch.push(pick);
                if batch.len() == limit {
                    visit(&batch)?;
                    if matches!(selection, Selection::Export) {
                        return Ok(());
                    }
                    batch.clear();
                }
            }
        }
        if !batch.is_empty() {
            visit(&batch)?;
        }
        Ok(())
    }
}
