//! KataGo's asynchronous analysis protocol. There is one final result per
//! query since we ask for just the last turn and no intermediate reports.
use crate::{ai::connection::Protocol, Result};
use serde::Deserialize;
use serde_json::Value;
use std::io::{self, BufRead, Write};

pub(super) struct Analysis;

#[derive(Deserialize)]
#[serde(untagged)]
enum Message {
    Error { error: String },
    Warning { warning: String },
    Loaded { models: Vec<Value> },
    Analysis(Report),
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Report {
    turn_number: usize,
    is_during_search: bool,
    root_info: Root,
    move_infos: Vec<Candidate>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Root {
    current_player: String,
    visits: u32,
}

#[derive(Deserialize)]
struct Candidate {
    order: usize,
    r#move: String,
}

#[derive(Clone, Copy)]
pub(super) enum Expected {
    Loaded,
    Move { turn: usize, color: &'static str },
}

pub(super) struct Played {
    pub point: String,
    pub visits: u32,
}

impl Message {
    fn validate(self, expected: Expected) -> Result<Option<Played>> {
        match (self, expected) {
            (Self::Error { error }, _) => Err(format!("KataGo error: {error}")),
            // Old networks can silently substitute the nearest supported rule
            // after issuing a warning. That would invalidate the comparison.
            (Self::Warning { warning }, _) => Err(format!("KataGo warning: {warning}")),
            (Self::Loaded { models }, Expected::Loaded) if models.len() == 1 => Ok(None),
            (Self::Analysis(report), Expected::Move { turn, color }) => {
                if report.is_during_search
                    || report.turn_number != turn
                    || report.root_info.current_player != color
                {
                    return Err("KataGo returned an incomplete result or the wrong turn.".into());
                }
                let mut best = report.move_infos.into_iter().filter(|m| m.order == 0);
                let chosen = best.next().ok_or("KataGo did not choose a move.")?;
                if best.next().is_some() {
                    return Err("KataGo returned multiple first choices.".into());
                }
                Ok(Some(Played {
                    point: chosen.r#move,
                    visits: report.root_info.visits,
                }))
            }
            _ => Err("Unexpected KataGo response.".into()),
        }
    }
}

impl Protocol for Analysis {
    const NAME: &'static str = "KataGo analysis";
    type Request = Value;
    type Expected = Expected;
    type Reply = Option<Played>;

    fn write(out: &mut impl Write, ticket: u64, mut request: Value) -> io::Result<()> {
        request["id"] = ticket.to_string().into();
        serde_json::to_writer(&mut *out, &request)?;
        out.write_all(b"\n")
    }

    fn read(
        input: &mut impl BufRead,
        expected: impl Fn(u64) -> Result<Expected>,
    ) -> Result<(u64, Result<Self::Reply>)> {
        #[derive(Deserialize)]
        struct Frame {
            id: String,
            #[serde(flatten)]
            message: Message,
        }
        let mut line = String::new();
        if input.read_line(&mut line).map_err(|e| e.to_string())? == 0 {
            return Err("Engine closed stdout. Check KataGo diagnostics.".into());
        }
        let frame: Frame =
            serde_json::from_str(&line).map_err(|e| format!("Invalid analysis reply: {e}"))?;
        let ticket = frame.id.parse().map_err(|_| "Invalid KataGo query ID.")?;
        Ok((ticket, frame.message.validate(expected(ticket)?)))
    }
}

#[test]
fn only_the_final_first_ranked_move_for_the_requested_turn_is_accepted() {
    use serde_json::json;
    let read = |v: &Value| {
        let bytes = serde_json::to_vec(v).unwrap();
        let (_, result) = Analysis::read(&mut bytes.as_slice(), |id| {
            assert_eq!(id, 42);
            Ok(Expected::Move {
                turn: 3,
                color: "W",
            })
        })
        .unwrap();
        result
    };
    let mut report = json!({
        "id":"42", "turnNumber":3, "isDuringSearch":false,
        "rootInfo":{"currentPlayer":"W","visits":32},
        "moveInfos":[{"order":1,"move":"A4"},{"order":0,"move":"pass"}]
    });
    let chosen = read(&report).unwrap().unwrap();
    assert_eq!((chosen.point.as_str(), chosen.visits), ("pass", 32));
    report["turnNumber"] = json!(1);
    assert!(read(&report).is_err());
    report["turnNumber"] = json!(3);
    report["isDuringSearch"] = json!(true);
    assert!(read(&report).is_err());
    assert!(read(&json!({"id":"42","warning":"Rules changed"})).is_err());
}
