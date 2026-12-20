use super::*;

impl Quantum {
    pub(super) fn describe(&self, p: &Position<State>) -> Value {
        let state = &p.state;
        let (cells, groups) = match &state.pending {
            Some(turn) => (turn.cells.as_slice(), turn.groups.as_slice()),
            None => (state.world.cells(), state.groups.as_ref()),
        };
        let mut stones = pieces(cells, "stone");
        if p.result.is_none() {
            for group in groups.iter().filter(|g| g.sites.len() > 1) {
                for &site in &group.sites {
                    stones[site.index()] = json!({"kind":"quantum","color":group.owner,"label":group.number.to_string()});
                }
            }
        }
        let mut view = board_view(stones);
        view["captures"] = json!(state.world.captures);
        let territory = if p.result.as_ref().is_some_and(|r| r.kind == "passes") {
            let score = self.go.score(&state.world);
            view["scores"] = json!(score.seats);
            score.territory
        } else {
            self.go.territory_owners(cells)
        };
        view["territory"] = json!(territory);
        if p.result.is_none() {
            if let Some(group) = state.active() {
                view["highlighted"] = json!(group.sites);
                let prompt = if self.random_resolution(p) {
                    "Randomly resolving"
                } else {
                    "Choose one stone to keep in"
                };
                view["notice"] = json!(format!("{prompt} group {}", group.number));
            } else if let Some(reason) = state.failure {
                view["notice"] = json!(match self.rules.failed_placement {
                    FailedPlacement::Retry => format!("{reason} — board restored. Try again."),
                    _ => format!("{reason} — previous move counted as a pass"),
                });
            } else if state.world.passes > 0 {
                view["notice"] = json!(format!(
                    "{} of {} consecutive passes",
                    state.world.passes,
                    self.info().seats.len()
                ));
            }
        }
        view
    }
}
