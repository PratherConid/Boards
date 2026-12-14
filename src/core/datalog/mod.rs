//! Finite, function-free Datalog. The caller decides which facts to keep
//! between evaluations. Programs can read their inputs but never redefine them.
mod eval;
mod parse;
mod query;
mod table;
#[cfg(test)]
mod tests;

use crate::Result;
use std::collections::HashMap;
use table::Table;

const MAX_BODY: usize = 16;
const MAX_VARS: usize = 32;

#[derive(Clone, Copy)]
enum Term {
    Var(usize),
    Constant(u64),
}
struct Atom {
    relation: usize,
    terms: Vec<Term>,
}
enum Filter {
    Different(Term, Term),
    Absent(Atom),
}
struct Rule {
    head: Atom,
    joins: Vec<Atom>,
    filters: Vec<Filter>,
}

/// Work is charged across queries, including unsuccessful joins and duplicates.
pub(crate) struct Budget(usize);
impl Budget {
    pub fn new(steps: usize) -> Self {
        Self(steps)
    }
    pub(crate) fn spend(&mut self, cost: usize) -> Result<()> {
        self.0 = self
            .0
            .checked_sub(cost)
            .ok_or("Datalog evaluation exceeded its work limit.")?;
        Ok(())
    }
}

#[derive(Clone, Default)]
pub(crate) struct Schema {
    names: HashMap<String, usize>,
    arities: Vec<usize>,
    constants: HashMap<String, u64>,
}

impl Schema {
    pub fn len(&self) -> usize {
        self.arities.len()
    }
    pub fn constant(&mut self, name: &str, value: usize) {
        self.constants.insert(name.into(), value as u64);
    }

    pub fn input(&mut self, name: &str, arity: usize) -> Result<usize> {
        if !(1..=8).contains(&arity) || name == "different" {
            return Err(format!(
                "Invalid relation {name}/{arity}. Use 1 to 8 arguments."
            ));
        }
        if self.names.contains_key(name) {
            return Err(format!("Cannot redefine input relation {name}."));
        }
        let id = self.arities.len();
        self.names.insert(name.into(), id);
        self.arities.push(arity);
        Ok(id)
    }

    pub fn contains(&self, name: &str) -> bool {
        self.names.contains_key(name)
    }

    pub fn relation(&self, name: &str, arity: usize) -> Result<usize> {
        let id = self
            .names
            .get(name)
            .copied()
            .ok_or_else(|| format!("Unknown relation {name}/{arity}."))?;
        if self.arities[id] != arity {
            return Err(format!("Expected {name}/{}.", self.arities[id]));
        }
        Ok(id)
    }

    /// Derived relations extend this schema. Clone the schema to give independent
    /// programs private names over the same read-only input relations.
    pub fn compile(&mut self, source: &str) -> Result<Program> {
        let inputs = self.arities.len();
        let rules = self.parse(source)?;
        Program::new(inputs, &self.arities, rules)
    }

    pub fn facts(&self, base: &Facts) -> Facts {
        Facts {
            offset: base.tables.len(),
            tables: self.arities[base.tables.len()..]
                .iter()
                .map(|&n| Table::new(n))
                .collect(),
        }
    }
}

#[derive(Default)]
pub(crate) struct Facts {
    offset: usize,
    tables: Vec<Table>,
}

impl Facts {
    pub fn insert(&mut self, relation: usize, values: &[usize]) {
        let mut row = [0; 8];
        for (slot, &value) in row.iter_mut().zip(values) {
            *slot = value as u64;
        }
        self.tables[relation - self.offset].insert(&row[..values.len()]);
    }

    pub fn rows(&self, id: usize) -> impl Iterator<Item = &[u64]> {
        self.tables[id - self.offset].rows()
    }

    pub fn clear(&mut self, id: usize) {
        self.tables[id - self.offset].clear();
    }
}

pub(crate) struct Program {
    inputs: usize,
    arities: Vec<usize>,
    strata: Vec<Vec<Rule>>,
}

struct Tables<'a> {
    base: &'a Facts,
    local: &'a Facts,
}
impl std::ops::Index<usize> for Tables<'_> {
    type Output = Table;
    fn index(&self, id: usize) -> &Table {
        if id < self.local.offset {
            &self.base.tables[id]
        } else {
            &self.local.tables[id - self.local.offset]
        }
    }
}
