use super::*;

pub(super) fn derive(
    rule: &Rule,
    tables: &Tables,
    seen: &[usize],
    output: &mut Vec<usize>,
    budget: &mut Budget,
) -> Result<()> {
    let mut q = Query {
        rule,
        tables,
        seen,
        output,
        budget,
        bindings: [None; MAX_VARS],
        trail: [0; MAX_VARS],
        bound: 0,
    };
    if rule.joins.is_empty() {
        return q.emit();
    }
    // Assign each proof to the first input containing a newly derived row.
    for (delta, a) in rule.joins.iter().enumerate() {
        if seen[delta] < tables[a.relation].len() {
            q.join(0, delta)?;
        }
    }
    Ok(())
}

struct Query<'a> {
    rule: &'a Rule,
    tables: &'a Tables<'a>,
    seen: &'a [usize],
    bindings: [Option<usize>; MAX_VARS],
    trail: [usize; MAX_VARS],
    bound: usize,
    output: &'a mut Vec<usize>,
    budget: &'a mut Budget,
}
impl Query<'_> {
    fn lookup(&self, t: Term) -> Option<usize> {
        match t {
            Term::Var(v) => self.bindings[v],
            Term::Constant(n) => Some(n),
        }
    }
    fn emit(&mut self) -> Result<()> {
        for f in &self.rule.filters {
            match f {
                Filter::Different(a, b) if self.lookup(*a) == self.lookup(*b) => return Ok(()),
                Filter::Absent(a) => {
                    let mut key = [0; 8];
                    for (slot, &term) in key.iter_mut().zip(&a.terms) {
                        *slot = self.lookup(term).unwrap();
                    }
                    if self.tables[a.relation].contains(&key[..a.terms.len()]) {
                        return Ok(());
                    }
                }
                _ => {}
            }
        }
        self.budget.spend(8 + self.rule.head.terms.len())?;
        for &term in &self.rule.head.terms {
            self.output.push(self.lookup(term).unwrap());
        }
        Ok(())
    }
    fn join(&mut self, index: usize, delta: usize) -> Result<()> {
        let Some(atom) = self.rule.joins.get(index) else {
            return self.emit();
        };
        let table = &self.tables[atom.relation];
        let start = if index == delta { self.seen[index] } else { 0 };
        let end = if index < delta {
            self.seen[index]
        } else {
            table.len()
        };
        if start == end {
            return Ok(());
        }
        if let Some(ids) = self.lookup(atom.terms[0]).and_then(|key| table.ids(key)) {
            for &id in &ids[ids.partition_point(|&id| id < start)..] {
                if id >= end {
                    break;
                }
                self.try_row(table.row(id), atom, index, delta)?;
            }
        } else {
            for id in start..end {
                self.try_row(table.row(id), atom, index, delta)?;
            }
        }
        Ok(())
    }
    fn try_row(&mut self, row: &[usize], atom: &Atom, index: usize, delta: usize) -> Result<()> {
        self.budget.spend(1)?;
        let mark = self.bound;
        let matched = atom.terms.iter().zip(row).all(|(&t, &n)| {
            if let Some(value) = self.lookup(t) {
                return n == value;
            }
            if let Term::Var(v) = t {
                self.bindings[v] = Some(n);
                self.trail[self.bound] = v;
                self.bound += 1;
            }
            true
        });
        if matched {
            self.join(index + 1, delta)?;
        }
        while self.bound > mark {
            self.bound -= 1;
            self.bindings[self.trail[self.bound]] = None;
        }
        Ok(())
    }
}
