//! Batches borrow individual decisions from the frozen window.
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

impl<'a> Draws<'a> {
    pub(super) fn next_batch(
        &mut self,
        count: usize,
        mut augmenter: Option<Augmenter>,
    ) -> Result<TrainingBatch<'a>> {
        let mut batch = TrainingBatch::default();
        for _ in 0..count {
            let Some(sample) = self.next_sample()? else {
                break;
            };
            if let Some(augmenter) = &mut augmenter {
                batch
                    .grid_transforms
                    .push(augmenter.for_decision(&sample.game.topology)?);
            }
            batch.rows.push(sample);
        }
        if !batch.rows.is_empty() {
            self.record_batch(batch.rows.len());
        }
        Ok(batch)
    }
}

impl Window<'_> {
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
            let rows = game.samples().skip(item.retained.first_sample);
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
