//! Batches borrow the frozen window. Optimization takes whole decisions,
//! while measurement and export may visit a subset of their rows.
use super::{
    augmentation::Augmenter,
    data::{window::Window, Partition},
    runner::{game_record::Pick, learner::TrainingBatch},
    sampling::Draws,
    Result,
};

#[derive(Clone, Copy)]
pub enum Selection {
    Validation,
    Export,
}

impl Window<'_> {
    pub(super) fn draw(
        &self,
        draws: &mut Draws,
        count: usize,
        mut augmenter: Option<Augmenter>,
    ) -> Result<TrainingBatch<'_>> {
        let mut batch = TrainingBatch::default();
        let mut decisions = 0;
        for _ in 0..count {
            let Some(draw) = draws.next() else {
                break;
            };
            let game = self.record(draw.id)?;
            let rows = game.picks(draw.index);
            if !draws.accept(draw, rows.len()) {
                break;
            }
            if let Some(augmenter) = &mut augmenter {
                batch
                    .grid_transforms
                    .extend(augmenter.for_decision(&game.topology, rows.len())?);
            }
            decisions += 1;
            batch.rows.extend(rows);
        }
        if !batch.rows.is_empty() {
            draws.batch(decisions, batch.rows.len());
        }
        Ok(batch)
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
