use super::*;

#[derive(Default)]
struct PlacementSites {
    regular: Vec<usize>,
    fixed: Vec<usize>,
}

impl Quantum {
    // Contact is measured against the settled board. Sites chosen together
    // never disqualify one another, so completed groups remain unordered.
    fn placement_sites(&self, p: &Position<State>) -> PlacementSites {
        let cells = p.state.world.cells();
        let graph = &self.info().board;
        let mut sites = PlacementSites::default();
        for (site, &color) in cells.iter().enumerate() {
            if color != 0 {
                continue;
            }
            if self.rules.touch_autocollapse
                && graph
                    .adjacent(site)
                    .any(|i| self.relevant_stone(p.actor, cells[i]))
            {
                sites.fixed.push(site);
            } else {
                sites.regular.push(site);
            }
        }
        // A touching site always completes a single stone, even when the
        // configured group sizes do not include one or no group can fit.
        if self
            .group_sizes
            .first()
            .is_none_or(|&min| min > sites.regular.len())
        {
            sites.regular.clear();
        }
        sites
    }

    fn placement(&self, mut sites: Vec<usize>) -> Choice {
        sites.sort_unstable();
        let label = sites
            .iter()
            .map(|&i| self.info().board.name(i))
            .collect::<Vec<_>>()
            .join(" / ");
        Choice::new(&sites, label, [("sites", vertices(&sites))])
    }

    pub(super) fn keep_label(&self, group: &Group, site: usize) -> String {
        format!(
            "{} keeps {}",
            self.info().seats[group.owner.index()],
            self.info().board.name(site)
        )
    }

    pub(super) fn choices(&self, p: &Position<State>, actions: &[usize]) -> Draft {
        if let Some(group) = p.state.active() {
            if self.random_resolution(p) {
                return Draft::default();
            }
            return match actions {
                [] => Draft::next(crate::Id::offsets(&group.sites)),
                &[site] if group.sites.contains(&site.into()) => Draft::done(Choice::new(
                    actions,
                    self.keep_label(group, site),
                    [("keep", vertex(site))],
                )),
                _ => Draft::default(),
            };
        }
        if p.state.world.resigned.contains(&p.actor) {
            return if actions.is_empty() {
                Draft::done(Choice::pass())
            } else {
                Draft::default()
            };
        }
        let PlacementSites { mut regular, fixed } = self.placement_sites(p);
        if actions.is_empty() {
            regular.extend(fixed);
            regular.sort_unstable();
            let mut draft = Draft::done(Choice::pass());
            draft.next = regular;
            return draft;
        }
        if let &[site] = actions {
            if fixed.binary_search(&site).is_ok() {
                return Draft::done(self.placement(vec![site]));
            }
        }
        let mut selected = vec![false; self.info().board.len()];
        for &site in actions {
            if regular.binary_search(&site).is_err() || selected[site] {
                return Draft::default();
            }
            selected[site] = true;
        }
        let count = actions.len();
        let mut draft = Draft::default();
        if self.group_sizes.binary_search(&count).is_ok() {
            draft.complete = Some(self.placement(actions.to_vec()));
        }
        if let Some(&next) = self.group_sizes.iter().find(|&&size| size > count) {
            if regular.len() >= next {
                regular.retain(|&site| !selected[site]);
                draft.next = regular;
                draft.hint = Some(if draft.complete.is_some() {
                    format!("{count} selected · Finish or continue to {next}")
                } else {
                    format!("{count} of {next} selected")
                });
            }
        }
        draft
    }

    // Each fixed site and optional pass contributes one move. Each regular size k
    // contributes C(n,k-selected) completions among n remaining sites.
    // None leaves the draw in the single-choice pool.
    // C(n,k) can exceed f64 on large graphs. Scale the running weights by
    // the largest allowed binomial coefficient seen so far.
    fn sample_size(
        &self,
        n: usize,
        selected: usize,
        singles: usize,
        rng: &mut Sampler,
    ) -> Option<usize> {
        let mut log_count = 0.0;
        let mut log_scale = 0.0;
        let mut total = singles as f64;
        let mut chosen = None;
        let mut previous = 0;
        for &size in &self.group_sizes {
            let Some(size) = size.checked_sub(selected) else {
                continue;
            };
            if size > n {
                break;
            }
            for k in previous..size {
                log_count += ((n - k) as f64 / (k + 1) as f64).ln();
            }
            previous = size;
            if log_count > log_scale {
                total *= (log_scale - log_count).exp();
                log_scale = log_count;
            }
            let weight = (log_count - log_scale).exp();
            total += weight;
            if rng.fraction() * total < weight {
                chosen = Some(size);
            }
        }
        chosen
    }

    pub(super) fn sample(
        &self,
        p: &Position<State>,
        prefix: &[usize],
        rng: &mut Sampler,
    ) -> Result<Choice> {
        if p.state.active().is_some() {
            return rng.complete(self, p, prefix.to_vec());
        }
        let PlacementSites { mut regular, fixed } = if prefix.is_empty() {
            self.placement_sites(p)
        } else {
            let draft = self.choices(p, prefix);
            if draft.next.is_empty() {
                return draft
                    .complete
                    .ok_or_else(|| "No legal group continues these selections.".into());
            }
            PlacementSites {
                regular: draft.next,
                fixed: vec![],
            }
        };
        // Every placement can fail, even on a nonempty board. Include a voluntary
        // pass on retries so self-play can leave such a position.
        let retry = prefix.is_empty()
            && self.rules.failed_placement == FailedPlacement::Retry
            && p.state.failure.is_some();
        let singles = fixed.len() + usize::from(retry);
        let Some(size) = self.sample_size(regular.len(), prefix.len(), singles, rng) else {
            if singles == 0 {
                return Ok(Choice::pass());
            }
            return Ok(match fixed.get(rng.index(singles)) {
                Some(&site) => self.placement(vec![site]),
                None => Choice::pass(),
            });
        };
        let mut chosen = prefix.to_vec();
        for _ in 0..size {
            chosen.push(regular.swap_remove(rng.index(regular.len())));
        }
        Ok(self.placement(chosen))
    }
}
