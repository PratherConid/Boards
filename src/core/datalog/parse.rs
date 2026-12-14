use super::*;

struct Literal<'a> {
    name: &'a str,
    terms: Vec<Term>,
    negative: bool,
}

struct Clause<'a> {
    head: Literal<'a>,
    body: Vec<Literal<'a>>,
    variables: usize,
}

fn identifier(name: &str) -> bool {
    name.starts_with(|c: char| c.is_ascii_alphabetic())
        && name.chars().all(|c| c.is_ascii_alphanumeric() || c == '_')
}

fn clause<'a>(text: &'a str, constants: &HashMap<String, usize>) -> Result<Clause<'a>> {
    let mut vars = HashMap::new();
    let mut literal = |s: &'a str| -> Result<(Literal<'a>, &'a str)> {
        let (name, tail) = s.trim().split_once('(').ok_or("Expected a predicate")?;
        let (args, rest) = tail.split_once(')').ok_or("Expected ')'")?;
        let name = name.trim();
        let negative = name.starts_with("not ");
        let name = name.strip_prefix("not ").unwrap_or(name).trim();
        if !identifier(name) || !name.starts_with(|c: char| c.is_ascii_lowercase()) {
            return Err(format!("Invalid predicate {name}"));
        }
        let mut terms = vec![];
        for arg in args.split(',').map(str::trim) {
            let term = if identifier(arg) && arg.starts_with(|c: char| c.is_ascii_uppercase()) {
                let next = vars.len();
                Term::Var(*vars.entry(arg).or_insert(next))
            } else if let Ok(value) = arg.parse::<u32>() {
                Term::Constant(value as usize)
            } else if let Some(&value) = constants.get(arg) {
                Term::Constant(value)
            } else {
                return Err(format!("Unknown term '{arg}'"));
            };
            terms.push(term);
        }
        Ok((
            Literal {
                name,
                terms,
                negative,
            },
            rest.trim(),
        ))
    };
    let (head, rest) = literal(text)?;
    if head.negative {
        return Err("Negated rule head".into());
    }
    let mut body = vec![];
    if !rest.is_empty() {
        let mut next = rest.strip_prefix(":-").ok_or("Expected ':-'")?;
        loop {
            let (item, rest) = literal(next)?;
            body.push(item);
            if rest.is_empty() {
                break;
            }
            next = rest.strip_prefix(',').ok_or("Expected ','")?;
        }
    }
    if vars.len() > MAX_VARS || body.len() > MAX_BODY {
        return Err(format!(
            "A clause can have at most {MAX_VARS} variables and {MAX_BODY} conditions."
        ));
    }
    Ok(Clause {
        head,
        body,
        variables: vars.len(),
    })
}

impl Schema {
    pub(super) fn parse(&mut self, source: &str) -> Result<Vec<Rule>> {
        if source.len() > 8192 {
            return Err("A program can have at most 8192 bytes.".into());
        }
        let inputs = self.arities.len();
        let text = source
            .lines()
            .map(|line| line.split('%').next().unwrap())
            .collect::<Vec<_>>()
            .join(" ");
        let mut clauses = vec![];
        let mut rest = text.trim();
        // Register every head before resolving references, including recursion.
        while !rest.is_empty() {
            let (part, tail) = rest.split_once('.').ok_or("Missing '.' after rule")?;
            let c = clause(part, &self.constants).map_err(|e| format!("{e} in {}", part.trim()))?;
            if self.names.get(c.head.name).is_some_and(|&id| id >= inputs) {
                self.relation(c.head.name, c.head.terms.len())?;
            } else {
                self.input(c.head.name, c.head.terms.len())?;
            }
            if clauses.len() >= 64 {
                return Err("Use at most 64 clauses per program.".into());
            }
            clauses.push(c);
            rest = tail.trim();
        }
        clauses.into_iter().map(|c| self.resolve(c)).collect()
    }

    fn resolve(&self, c: Clause) -> Result<Rule> {
        let atom = |literal: Literal| -> Result<Atom> {
            Ok(Atom {
                relation: self.relation(literal.name, literal.terms.len())?,
                terms: literal.terms,
            })
        };
        let mut bound = vec![false; c.variables];
        let mut joins = vec![];
        let mut filters = vec![];
        for item in c.body {
            if item.negative {
                filters.push(Filter::Absent(atom(item)?));
            } else if item.name == "different" {
                let [a, b] = item.terms[..] else {
                    return Err("Expected different/2".into());
                };
                filters.push(Filter::Different(a, b));
            } else {
                for term in &item.terms {
                    if let Term::Var(v) = *term {
                        bound[v] = true;
                    }
                }
                joins.push(atom(item)?);
            }
        }
        if bound.contains(&false) {
            return Err(format!("Unbound variable in rule for {}", c.head.name));
        }
        Ok(Rule {
            head: atom(c.head)?,
            joins,
            filters,
        })
    }
}
