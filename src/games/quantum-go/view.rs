use super::*;

impl Quantum {
    pub(super) fn describe<'a>(&'a self, p: &'a Position<State>) -> BoardView<'a> {
        let state = &p.state;
        let (cells, groups) = match &state.pending {
            Some(turn) => (turn.cells.as_slice(), turn.groups.as_slice()),
            None => (state.world.cells(), state.groups.as_ref()),
        };
        let mut stones = pieces(cells, "stone");
        if p.result.is_none() {
            for group in groups.iter().filter(|g| g.sites.len() > 1) {
                for &site in &group.sites {
                    stones[site.index()] = Some(PieceView {
                        label: Some(group.number.to_string().into()),
                        ..PieceView::new("quantum", group.owner.index())
                    });
                }
            }
        }
        let (scores, territory) = if p
            .result
            .as_ref()
            .is_some_and(|r| r.kind == Termination::Passes)
        {
            let score = self.go.score(&state.world);
            (Some(score.seats), score.territory)
        } else {
            (None, self.go.territory_owners(cells))
        };
        // Territory includes stones awaiting resolution. Captures count completed turns.
        let details = state.world.scoring_view(territory);
        let mut view = BoardView::new(GameView::QuantumGo(details), stones);
        view.scores = scores;
        if p.result.is_none() {
            if let Some(group) = state.active() {
                view.highlighted = Some(group.sites.as_slice().into());
                let prompt = if self.random_resolution(p) {
                    "Randomly resolving"
                } else {
                    "Choose one stone to keep in"
                };
                view.notice = Some(format!("{prompt} group {}", group.number));
            } else if let Some(reason) = state.failure {
                view.notice = Some(match self.rules.failed_placement {
                    FailedPlacement::Retry => format!("{reason} — board restored. Try again."),
                    _ => format!("{reason} — previous move counted as a pass"),
                });
            } else if state.world.passes > 0 {
                view.notice = Some(format!(
                    "{} of {} consecutive passes",
                    state.world.passes,
                    self.info().seats.len()
                ));
            }
        }
        view
    }
}
