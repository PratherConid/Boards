use super::*;

fn letter(piece: i8) -> char {
    b" PNBRQK"[piece as usize] as char
}
fn normalize(s: &str) -> String {
    let token = s.trim().trim_end_matches(['+', '#', '?', '!']);
    if token == "0-0" || token == "0-0-0" {
        return token.replace('0', "O");
    }
    if let Some((before, "Q" | "R" | "B" | "N")) = token.rsplit_once('=') {
        return format!("{}{}", before, token.chars().last().unwrap());
    }
    token.into()
}

impl Chess {
    pub fn label(&self, m: Step) -> String {
        if let Some(i) = m.castle {
            return if self.castles[i.index()].rook > m.from {
                "O-O"
            } else {
                "O-O-O"
            }
            .into();
        }
        let board = &self.info.board;
        let mut label = format!(
            "{}–{}",
            board.name(m.from.index()),
            board.name(m.to.index())
        );
        if let Some(piece) = m.promote {
            label.push('=');
            label.push(letter(piece))
        }
        label
    }
    pub fn san(&self, s: &State, m: Step) -> String {
        if m.castle.is_some() {
            return self.label(m);
        }
        let cells = &s.board.cells;
        let piece = cells[m.from.index()].abs();
        let capture = cells[m.to.index()] != 0 || (piece == PAWN && Some(m.to) == s.board.ep);
        let origin = self.info.board.name(m.from.index());
        let mut text = String::new();
        if piece == PAWN {
            if capture {
                text.push_str(&origin[..1])
            }
        } else {
            text.push(letter(piece));
            let alternatives: Vec<_> = s
                .moves
                .iter()
                .filter(|other| {
                    other.castle.is_none()
                        && other.from != m.from
                        && other.to == m.to
                        && cells[other.from.index()] == cells[m.from.index()]
                })
                .collect();
            if !alternatives.is_empty() {
                text.push_str(
                    if alternatives
                        .iter()
                        .all(|o| o.from.index() % 8 != m.from.index() % 8)
                    {
                        &origin[..1]
                    } else if alternatives
                        .iter()
                        .all(|o| o.from.index() / 8 != m.from.index() / 8)
                    {
                        &origin[1..]
                    } else {
                        origin
                    },
                )
            }
        }
        if capture {
            text.push('x')
        }
        text.push_str(self.info.board.name(m.to.index()));
        if let Some(kind) = m.promote {
            text.push('=');
            text.push(letter(kind))
        }
        text
    }
    pub fn parse_san(&self, p: &Position<State>, text: &str) -> Result<Move> {
        let target = normalize(text);
        let mut matches = p
            .state
            .moves
            .iter()
            .filter(|&&m| normalize(&self.san(&p.state, m)) == target);
        if let Some(&m) = matches.next() {
            if matches.next().is_none() && p.result.is_none() {
                return Ok(self.choice(m, false).r#move);
            }
        }
        Err(format!("No unique legal Chess move matches {text}."))
    }
}
