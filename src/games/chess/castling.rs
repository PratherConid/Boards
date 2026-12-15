use super::*;

#[derive(Clone, Copy, PartialEq, Eq)]
pub(super) enum Castling {
    Disabled,
    Standard,
    Chess960,
}

pub struct Castle {
    pub select_rook: bool,
    pub side: i8,
    pub right: u8,
    pub from: Id,
    pub to: Id,
    pub rook: Id,
    pub landing: Id,
    pub empty: Vec<Id>,
    pub transit: Vec<Id>,
}
fn span(a: usize, b: usize) -> std::ops::RangeInclusive<usize> {
    a.min(b)..=a.max(b)
}
fn line(side: i8, from: usize, rook: usize, method: Castling) -> Castle {
    let rank = if side == 1 { 0 } else { 56 };
    let short = rook > from;
    let to = rank + if short { 6 } else { 2 };
    let landing = rank + if short { 5 } else { 3 };
    let empty = span(from, to)
        .chain(span(rook, landing))
        .filter(|&i| i != from && i != rook)
        .map(Id::from)
        .collect();
    let transit = span(from, to)
        .filter(|&i| i != to || i == from)
        .map(Id::from)
        .collect();
    let right = 1 << (2 * seat(side) + usize::from(!short));
    Castle {
        select_rook: method == Castling::Chess960,
        side,
        right,
        from: from.into(),
        to: to.into(),
        rook: rook.into(),
        landing: landing.into(),
        empty,
        transit,
    }
}

pub(super) fn read(cells: &[i8], rights: &str, method: Castling) -> Result<Vec<Castle>> {
    if rights == "-" {
        return Ok(vec![]);
    }
    if method == Castling::Disabled {
        return Err("This board geometry has no castling.".into());
    }
    if method == Castling::Standard {
        let valid: String = "KQkq".chars().filter(|&c| rights.contains(c)).collect();
        if valid != rights {
            return Err("Invalid castling rights.".into());
        }
    } else if rights.len() > 4
        || !rights
            .chars()
            .all(|c| "abcdefghkq".contains(c.to_ascii_lowercase()))
    {
        return Err("Invalid Chess960 castling rights.".into());
    }
    let mut result = vec![];
    let mut used = 0;
    for mark in rights.chars() {
        let side = if mark.is_ascii_uppercase() { 1 } else { -1 };
        let rank = if side == 1 { 0 } else { 56 };
        let from = cells
            .iter()
            .position(|&p| p == side * KING)
            .ok_or("Castling rights require a King.")?;
        let castle = if method == Castling::Standard {
            let rook = rank
                + if mark.eq_ignore_ascii_case(&'k') {
                    7
                } else {
                    0
                };
            if from != rank + 4 || cells[rook] != side * ROOK {
                return Err(
                    "Castling rights require a king and rook on their starting squares.".into(),
                );
            }
            line(side, from, rook, method)
        } else {
            let invalid="Chess960 castling rights require a king and the indicated rook on their back rank.";
            if !(rank..rank + 8).contains(&from) {
                return Err(invalid.into());
            }
            let rook = match mark.to_ascii_lowercase() {
                'k' => (from + 1..rank + 8)
                    .rev()
                    .find(|&i| cells[i] == side * ROOK),
                'q' => (rank..from).find(|&i| cells[i] == side * ROOK),
                c => Some(rank + c as usize - 'a' as usize),
            }
            .filter(|&i| cells[i] == side * ROOK)
            .ok_or(invalid)?;
            line(side, from, rook, method)
        };
        if used & castle.right != 0 {
            return Err("Choose one castling rook per side of each king.".into());
        }
        used |= castle.right;
        result.push(castle)
    }
    result.sort_by_key(|c| c.right);
    Ok(result)
}
