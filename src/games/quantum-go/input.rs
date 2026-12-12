use super::*;

fn combinations(n: usize, take: usize) -> usize {
    match take {
        0 => 1,
        1 => n,
        2 => n * n.saturating_sub(1) / 2,
        3 => n * n.saturating_sub(1) * n.saturating_sub(2) / 6,
        _ => 0,
    }
}

fn used_sets<'a>(p: &'a Position<State>, eligible: &[bool], prefix: &[usize]) -> Vec<&'a [usize]> {
    p.state
        .used
        .iter()
        .filter(|(actor, sites)| {
            *actor == p.actor
                && sites.iter().all(|&i| eligible[i])
                && prefix.iter().all(|i| sites.contains(i))
        })
        .map(|(_, sites)| sites.as_slice())
        .collect()
}

impl Quantum {
    fn eligible(&self, s: &State) -> Vec<bool> {
        self.roles(s)
            .into_iter()
            .map(|[b, w]| b + w < s.worlds.len())
            .collect()
    }
    fn site_choice(&self, sites: &[usize]) -> Choice {
        let label = sites
            .iter()
            .map(|&i| self.info().board.name(i))
            .collect::<Vec<_>>()
            .join(" / ");
        Choice::new(sites, label, [("sites", vertices(sites))])
    }
    pub(super) fn choices(&self, p: &Position<State>, a: &[usize]) -> Draft {
        let s = &p.state;
        if s.pending.is_some() || a.len() > 3 {
            return Draft::default();
        }
        let eligible = self.eligible(s);
        if a.iter()
            .enumerate()
            .any(|(i, &id)| !eligible[id] || a[..i].contains(&id))
        {
            return Draft::default();
        }
        let used = used_sets(p, &eligible, a);
        let mut draft = Draft::default();
        if a.is_empty() {
            draft.complete = Some(Choice::pass())
        } else if a.len() >= 2 && !used.iter().any(|sites| sites.len() == a.len()) {
            let mut sites = a.to_vec();
            sites.sort_unstable();
            draft.complete = Some(self.site_choice(&sites));
        }
        if a.len() < 3 {
            let count = eligible.iter().filter(|&&ok| ok).count();
            draft.next = (0..eligible.len())
                .filter(|i| {
                    if !eligible[*i] || a.contains(i) {
                        return false;
                    }
                    let left = count - a.len() - 1;
                    (2usize..=3).any(|size| {
                        let Some(take) = size.checked_sub(a.len() + 1) else {
                            return false;
                        };
                        combinations(left, take)
                            > used
                                .iter()
                                .filter(|sites| sites.len() == size && sites.contains(i))
                                .count()
                    })
                })
                .collect();
        }
        draft
    }

    pub(super) fn random_sites(&self, p: &Position<State>, rng: &mut Sampler) -> Result<Choice> {
        let eligible = self.eligible(&p.state);
        let mut used = used_sets(p, &eligible, &[]);
        let n = eligible.iter().filter(|&&ok| ok).count();
        let total = combinations(n, 2) + combinations(n, 3) - used.len();
        if total == 0 {
            return Ok(Choice::pass());
        }
        // Select by rank among sorted pairs and triples. Count the completions
        // of each prefix without materializing millions of sets on a 19x19 board.
        let pairs = combinations(n, 2) - used.iter().filter(|s| s.len() == 2).count();
        let mut rank = rng.index(total);
        let size = if rank < pairs {
            2
        } else {
            rank -= pairs;
            3
        };
        used.retain(|s| s.len() == size);
        let mut choice = Vec::with_capacity(size);
        let sites = (0..eligible.len()).filter(|&i| eligible[i]);
        for (i, site) in sites.enumerate() {
            let depth = choice.len();
            let count = combinations(n - i - 1, size - depth - 1)
                - used.iter().filter(|s| s[depth] == site).count();
            if rank >= count {
                rank -= count;
                continue;
            }
            used.retain(|s| s[depth] == site);
            choice.push(site);
            if choice.len() == size {
                return Ok(self.site_choice(&choice));
            }
        }
        Err("No quantum placement is available.".into())
    }
}
