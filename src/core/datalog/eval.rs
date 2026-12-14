use super::*;

// A negative dependency must be complete before its consumer starts.
fn levels(rules: &[Rule], count: usize) -> Result<Vec<usize>> {
    let mut level = vec![0; count];
    for _ in 0..=count {
        let mut changed = false;
        for r in rules {
            let head = r.head.relation;
            let before = level[head];
            for join in &r.joins {
                level[head] = level[head].max(level[join.relation]);
            }
            for f in &r.filters {
                if let Filter::Absent(a) = f {
                    level[head] = level[head].max(level[a.relation] + 1);
                }
            }
            changed |= before != level[head];
        }
        if !changed {
            return Ok(level);
        }
    }
    Err("Recursion through negation.".into())
}

impl Program {
    pub(super) fn new(inputs: usize, arities: &[usize], rules: Vec<Rule>) -> Result<Self> {
        let level = levels(&rules, arities.len())?;
        let mut strata: Vec<Vec<Rule>> = (0..=level.iter().copied().max().unwrap_or(0))
            .map(|_| vec![])
            .collect();
        for rule in rules {
            strata[level[rule.head.relation]].push(rule);
        }
        Ok(Self {
            inputs,
            arities: arities[inputs..].to_vec(),
            strata,
        })
    }

    /// A query can skip rules unrelated to its requested relations.
    pub fn dependencies(&self, outputs: &[usize]) -> Vec<bool> {
        let mut needed = vec![false; self.inputs + self.arities.len()];
        for &id in outputs {
            needed[id] = true;
        }
        loop {
            let mut changed = false;
            for r in self.strata.iter().flatten() {
                if !needed[r.head.relation] {
                    continue;
                }
                for id in r
                    .joins
                    .iter()
                    .map(|a| a.relation)
                    .chain(r.filters.iter().filter_map(|f| match f {
                        Filter::Absent(a) => Some(a.relation),
                        _ => None,
                    }))
                {
                    changed |= !needed[id];
                    needed[id] = true;
                }
            }
            if !changed {
                return needed;
            }
        }
    }

    /// Replace previous derived rows, retaining the input tables. Passing no
    /// dependency mask materializes every relation, including unused helpers.
    pub fn run(
        &self,
        base: &Facts,
        local: &mut Facts,
        needed: Option<&[bool]>,
        work: &mut Budget,
    ) -> Result<()> {
        local.tables.truncate(self.inputs - local.offset);
        local
            .tables
            .extend(self.arities.iter().map(|&arity| Table::new(arity)));
        let mut pending = vec![];
        for group in &self.strata {
            let mut cursors = vec![[0; MAX_BODY]; group.len()];
            loop {
                let mut changed = false;
                for (rule, seen) in group.iter().zip(&mut cursors) {
                    let id = rule.head.relation;
                    if needed.is_some_and(|mask| !mask[id]) {
                        continue;
                    }
                    work.spend(1)?;
                    let tables = Tables { base, local };
                    query::derive(rule, &tables, seen, &mut pending, work)?;
                    for (cursor, atom) in seen.iter_mut().zip(&rule.joins) {
                        *cursor = tables[atom.relation].len();
                    }
                    let out = &mut local.tables[id - local.offset];
                    let before = out.len();
                    for row in pending.chunks_exact(rule.head.terms.len()) {
                        out.insert(row);
                    }
                    pending.clear();
                    changed |= before != out.len();
                }
                if !changed {
                    break;
                }
            }
        }
        Ok(())
    }
}
