use crate::Result;
pub struct Token {
    pub text: String,
    pub offset: usize,
}
// A leading double quote distinguishes decoded strings from identifiers.
pub fn tokens(src: &str) -> Result<Vec<Token>> {
    let mut chars = src.char_indices().peekable();
    let mut out = vec![];
    while let Some((offset, c)) = chars.next() {
        if c.is_whitespace() {
            continue;
        }
        if c == '/' && chars.next_if(|&(_, v)| v == '/').is_some() {
            for (_, ch) in chars.by_ref() {
                if ch == '\n' {
                    break;
                }
            }
            continue;
        }
        let mut text = c.to_string();
        if c == '"' {
            loop {
                match chars.next().map(|(_, c)| c) {
                    Some('"') => break,
                    Some('\\') => text.push(match chars.next().map(|(_, c)| c) {
                        Some('t') => '\t',
                        Some('n') => '\n',
                        Some(c) => c,
                        None => return Err("Unfinished string escape.".into()),
                    }),
                    Some(ch) => text.push(ch),
                    None => return Err(format!("Unterminated string at {offset}.")),
                }
            }
        } else if c.is_ascii_alphabetic() || c == '_' {
            while let Some((_, ch)) =
                chars.next_if(|&(_, ch)| ch.is_ascii_alphanumeric() || ch == '_')
            {
                text.push(ch)
            }
        } else if c.is_ascii_digit() {
            while let Some((_, ch)) = chars.next_if(|&(_, ch)| ch.is_ascii_digit() || ch == '.') {
                text.push(ch)
            }
        } else if let Some((_, ch)) = chars.next_if(|&(_, ch)| {
            matches!(
                (c, ch),
                ('!' | '=' | '>' | '<', '=') | ('&', '&') | ('|', '|') | ('-', '>')
            )
        }) {
            text.push(ch)
        } else if !"(){}[],;+-*/%!#=<>".contains(c) {
            return Err(format!("Unexpected character '{c}' at {offset}."));
        }
        out.push(Token { text, offset })
    }
    out.push(Token {
        text: String::new(),
        offset: src.len(),
    });
    Ok(out)
}
