use super::*;
use std::cmp::Ordering;

#[derive(Clone)]
pub struct Function {
    pub name: String,
    pub bound: Vec<Option<Value>>,
}
#[derive(Clone)]
pub enum Value {
    Num(f64),
    Text(Rc<str>),
    Bool(bool),
    Board(Rc<Board>),
    Array(Type, Rc<Vec<Value>>),
    Set(Type, Rc<Vec<Value>>),
    Shape(Kind, Rc<[usize]>),
    Sel(Rc<Selector>),
    Form(modifiers::Form),
    Replacement(modifiers::Replacement),
    Mod(Rc<modifiers::Modifier>),
    Product(Rc<products::Filter>),
    Func(Rc<Function>),
}

pub fn integer(v: f64) -> Result<usize> {
    if v.fract() != 0. || !(0.0..=9007199254740991.).contains(&v) {
        return Err(format!("Expected nonnegative integer, got {v}."));
    }
    Ok(v as usize)
}

#[derive(Clone, Debug)]
pub enum Key {
    Number(f64),
    Bool(bool),
    Text(Rc<str>),
    Shape(Rc<[usize]>),
}
impl PartialEq for Key {
    fn eq(&self, other: &Self) -> bool {
        self.cmp(other).is_eq()
    }
}
impl Eq for Key {}
impl PartialOrd for Key {
    fn partial_cmp(&self, other: &Self) -> Option<Ordering> {
        Some(self.cmp(other))
    }
}
impl Ord for Key {
    fn cmp(&self, other: &Self) -> Ordering {
        match (self, other) {
            (Key::Number(a), Key::Number(b)) => a.partial_cmp(b).unwrap_or_else(|| a.total_cmp(b)),
            (Key::Bool(a), Key::Bool(b)) => a.cmp(b),
            (Key::Text(a), Key::Text(b)) => a.encode_utf16().cmp(b.encode_utf16()),
            (Key::Shape(a), Key::Shape(b)) => a.cmp(b),
            _ => unreachable!("set types are homogeneous"),
        }
    }
}
impl Value {
    pub fn num(&self) -> f64 {
        if let Self::Num(n) = self {
            *n
        } else {
            unreachable!()
        }
    }
    pub fn int(&self) -> Result<usize> {
        integer(self.num())
    }
    pub fn text(&self) -> &str {
        if let Self::Text(t) = self {
            t
        } else {
            unreachable!()
        }
    }
    pub fn boolean(&self) -> bool {
        matches!(self, Self::Bool(true))
    }
    pub fn list(&self) -> &[Value] {
        match self {
            Self::Set(_, v) | Self::Array(_, v) => v,
            _ => unreachable!(),
        }
    }
    pub fn graph(&self) -> &Board {
        if let Self::Board(b) = self {
            b
        } else {
            unreachable!()
        }
    }
    pub fn numbers(nums: &[f64]) -> Self {
        Self::Array(
            Type::Number,
            Rc::new(nums.iter().copied().map(Self::Num).collect()),
        )
    }
    pub fn key(&self) -> Key {
        match self {
            Self::Num(n) => Key::Number(*n),
            Self::Text(s) => Key::Text(s.clone()),
            Self::Bool(b) => Key::Bool(*b),
            Self::Shape(_, v) => Key::Shape(v.clone()),
            _ => unreachable!("not a set element"),
        }
    }
    pub fn set(t: Type, mut values: Vec<Value>) -> Self {
        let mut seen = std::collections::BTreeSet::new();
        values.retain(|v| seen.insert(v.key()));
        Self::Set(t, Rc::new(values))
    }
    pub fn ty(&self, program: &Program) -> Type {
        match self {
            Value::Num(_) => Type::Number,
            Value::Text(_) => Type::Text,
            Value::Bool(_) => Type::Bool,
            Value::Shape(k, _) => k.ty(),
            Value::Board(_) => Type::Board,
            Value::Sel(_) => Type::Selector,
            Value::Array(t, _) => t.clone().array(),
            Value::Set(t, _) => Type::Set(Box::new(t.clone())),
            Value::Form(_) => Type::Form,
            Value::Replacement(_) => Type::Replacement,
            Value::Mod(_) => Type::Modifier,
            Value::Product(_) => Type::Product,
            Value::Func(f) => {
                let def = &program.functions[&f.name];
                let params = def
                    .params
                    .iter()
                    .zip(&f.bound)
                    .filter(|(_, bound)| bound.is_none())
                    .map(|((ty, _), _)| ty.clone())
                    .collect();
                Type::Function(params, Box::new(def.result.clone()))
            }
        }
    }
    fn display(&self) -> String {
        match self {
            Self::Text(s) => s.to_string(),
            Self::Num(n) if *n == 0. => "0".into(),
            _ => self.num().to_string(),
        }
    }
}
pub fn binary(cx: &mut Context, op: &str, l: Value, r: Value) -> Result<Value> {
    use Value::*;
    let v = match (&l, &r) {
        (Set(t, a), Set(_, b)) => {
            cx.spend(a.len() + b.len())?;
            if op == "+" {
                Value::set(t.clone(), [a.as_slice(), b.as_slice()].concat())
            } else {
                let keys: std::collections::BTreeSet<_> = b.iter().map(Value::key).collect();
                Set(
                    t.clone(),
                    Rc::new(
                        a.iter()
                            .filter(|x| keys.contains(&x.key()) == (op == "*"))
                            .cloned()
                            .collect(),
                    ),
                )
            }
        }
        (Array(t, a), Array(_, b)) => {
            cx.spend(a.len() + b.len())?;
            Array(t.clone(), Rc::new([a.as_slice(), b.as_slice()].concat()))
        }
        (Text(_), _) | (_, Text(_)) if op == "+" => {
            let a = l.display();
            let b = r.display();
            cx.spend(a.len() + b.len())?;
            Text((a + &b).into())
        }
        (Text(s), Num(n)) | (Num(n), Text(s)) => {
            let n = integer(*n)?;
            cx.spend(n.saturating_mul(s.len().max(1)))?;
            Text(s.repeat(n).into())
        }
        (Array(t, a), Num(n)) | (Num(n), Array(t, a)) => {
            let n = integer(*n)?;
            cx.spend(n.saturating_mul(a.len().max(1)))?;
            Array(
                t.clone(),
                Rc::new((0..n).flat_map(|_| a.iter().cloned()).collect()),
            )
        }
        _ => {
            let number = |v: &Value| {
                if let Bool(b) = v {
                    u8::from(*b) as f64
                } else {
                    v.num()
                }
            };
            let (a, b) = (number(&l), number(&r));
            match op {
                "+" => Num(a + b),
                "-" => Num(a - b),
                "*" => Num(a * b),
                "/" => Num(a / b),
                "%" => Num(a % b),
                "<" => Bool(a < b),
                ">" => Bool(a > b),
                "<=" => Bool(a <= b),
                ">=" => Bool(a >= b),
                "==" => Bool(a == b),
                "!=" => Bool(a != b),
                _ => unreachable!(),
            }
        }
    };
    Ok(v)
}
