mod ai;
use crate::{game::*, graph::Graph, moves::*, Id, Result};
use serde_json::{json, Value};
use std::collections::HashSet;

#[derive(serde::Serialize)]
#[serde(transparent)]
struct Face {
    vertices: Vec<Id>,
    #[serde(skip)]
    edges: Vec<Id>,
}
#[derive(serde::Serialize)]
#[cfg_attr(feature = "view-types", derive(ts_rs::TS))]
#[serde(rename_all = "camelCase")]
pub struct DotsView<'a> {
    #[cfg_attr(feature = "view-types", ts(as = "&'a [Option<usize>]"))]
    edge_colors: &'a [Option<Id>],
    faces: Vec<ClaimedFace<'a>>,
}

#[derive(serde::Serialize)]
#[cfg_attr(feature = "view-types", derive(ts_rs::TS))]
struct ClaimedFace<'a> {
    #[cfg_attr(feature = "view-types", ts(as = "&'a [usize]"))]
    vertices: &'a [Id],
    #[cfg_attr(feature = "view-types", ts(as = "usize"))]
    color: Id,
}

pub struct Dots {
    info: Info,
    faces: Vec<Face>,
    edge_faces: Vec<Vec<Id>>,
}
#[derive(Clone)]
pub struct Claims {
    edges: Vec<Option<Id>>,
    faces: Vec<Option<Id>>,
    scores: [usize; 2],
    closed: usize,
}
fn edge<T: Ord + Copy>(a: T, b: T) -> [T; 2] {
    [a.min(b), a.max(b)]
}
#[cfg(all(feature = "training", not(target_arch = "wasm32")))]
pub(crate) fn generated(mut setup: crate::generated::Generated) -> Result<(Value, Value)> {
    let rules = &mut setup.rules;
    let seed = setup.seed;
    let Some(Value::String(selector)) = rules.remove("selector") else {
        return Err("Provide a Cleg face selector.".into());
    };
    if rules.len() != 1 || !rules.contains_key("board") {
        return Err("Only a selector is needed for a generated Dots board.".into());
    }
    let board = Graph::parse(rules["board"].clone())?;
    let faces = crate::cleg::faces(board, &selector, seed)?;
    setup.origin["selector"] = json!({"source":selector,"seed":seed});
    rules.insert("faces".into(), json!(faces));
    Ok(setup.flat("dots"))
}

impl Dots {
    pub fn new(mut config: Value) -> Result<Self> {
        if config.get("columns").is_some() || config.get("rows").is_some() {
            return Err("Use a board and faces instead of box dimensions.".into());
        }
        match (config.get("board"), config.get("faces")) {
            (None, None) => {
                let graph = crate::cleg::preset(include_str!(
                    "../../../public/board_presets/rect_5_5.cleg"
                ))?;
                config["board"] = json!(graph.definition());
                config["faces"] = json!(crate::cleg::faces(graph, "(all quad)", 0)?);
            }
            (Some(board), Some(faces)) if !board.is_null() && !faces.is_null() => {}
            _ => return Err("Supply both a board and faces.".into()),
        }
        let board = Graph::parse(config["board"].take())?;
        let boundaries: Vec<Vec<Id>> =
            serde_json::from_value(config["faces"].take()).map_err(|_| "Invalid board faces.")?;
        if boundaries.is_empty() {
            return Err("A custom board needs at least one face.".into());
        }
        let mut distinct = HashSet::new();
        let mut faces = vec![];
        let mut edge_faces = vec![vec![]; board.edges.len()];
        for vertices in boundaries {
            if vertices.len() < 3
                || vertices.iter().collect::<HashSet<_>>().len() != vertices.len()
                || vertices.iter().any(|&v| v >= Id::from(board.len()))
            {
                return Err("Each face needs at least three distinct board vertices.".into());
            }
            let mut edges = vec![];
            for (i, &a) in vertices.iter().enumerate() {
                let b = vertices[(i + 1) % vertices.len()];
                let id = board
                    .edges
                    .binary_search(&edge(a, b))
                    .map_err(|_| "Consecutive face vertices must be joined by edges.")?;
                edges.push(Id::from(id));
                edge_faces[id].push(Id::from(faces.len()));
            }
            edges.sort_unstable();
            if !distinct.insert(edges.clone()) {
                return Err("Face boundaries must be distinct.".into());
            }
            faces.push(Face { vertices, edges });
        }
        let title = if faces.iter().all(|f| f.vertices.len() == 4) {
            "Dots and Boxes"
        } else {
            "Dots and Polygons"
        };
        let mut info = Info::new(GameId::Dots, title, board);
        info.seats = vec!["Blue".into(), "Rust".into()];
        info.colors = vec!["#315e95".into(), "#a65536".into()];
        info.settings
            .push(Setting::new("Claimable shapes", faces.len().to_string()));
        Ok(Self {
            info,
            faces,
            edge_faces,
        })
    }
}
impl Game for Dots {
    type State = Claims;
    fn setup(&self) -> impl serde::Serialize + '_ {
        #[derive(serde::Serialize)]
        struct Rules<'a> {
            faces: &'a [Face],
        }
        crate::graph::OnBoard {
            board: self.info.board.definition(),
            rules: Rules { faces: &self.faces },
        }
    }
    fn info(&self) -> &Info {
        &self.info
    }
    fn initial(&self) -> Result<Position<Claims>> {
        Ok(Position::new(
            Claims {
                edges: vec![None; self.edge_faces.len()],
                faces: vec![None; self.faces.len()],
                scores: [0; 2],
                closed: 0,
            },
            0,
            0,
        ))
    }
    fn view<'a>(&'a self, p: &'a Position<Claims>) -> BoardView<'a> {
        let s = &p.state;
        let faces = s
            .faces
            .iter()
            .zip(&self.faces)
            .filter_map(|(&owner, face)| {
                owner.map(|color| ClaimedFace {
                    vertices: &face.vertices,
                    color,
                })
            })
            .collect();
        let details = DotsView {
            edge_colors: &s.edges,
            faces,
        };
        let mut view = BoardView::new(GameView::Dots(details), vec![None; self.info.board.len()]);
        view.scores = Some(s.scores.map(|n| n as f64).into());
        if p.result.is_none() && s.closed > 0 {
            view.notice = Some(format!("{} claimed · Play again", s.closed));
        }
        view
    }
    fn fields(&self) -> &[&str] {
        &["edge"]
    }
    fn random_move(
        &self,
        p: &Position<Claims>,
        prefix: &[usize],
        rng: &mut Sampler,
    ) -> Result<Choice> {
        if !prefix.is_empty() {
            return rng.complete(self, p, prefix.to_vec());
        }
        let pair = rng.choose(
            self.info
                .board
                .edges
                .iter()
                .zip(&p.state.edges)
                .filter_map(|(edge, owner)| owner.is_none().then_some(edge)),
        )?;
        rng.complete(self, p, pair.map(Id::index).to_vec())
    }
    fn draft(&self, p: &Position<Claims>, a: &[usize]) -> Draft {
        let board = &self.info.board;
        let available = |i, j| {
            board
                .edges
                .binary_search(&edge(i, j).map(Id::from))
                .is_ok_and(|k| p.state.edges[k].is_none())
        };
        match *a {
            [] => Draft::next(
                (0..board.len())
                    .filter(|&i| board.adjacent(i).any(|j| available(i, j)))
                    .collect(),
            ),
            [i] => Draft::next(board.adjacent(i).filter(|&j| available(i, j)).collect()),
            [i, j] if available(i, j) => {
                let pair = edge(i, j);
                Draft::done(Choice::new(
                    &pair,
                    format!("{}–{}", board.name(pair[0]), board.name(pair[1])),
                    [("edge", vertices(&pair))],
                ))
            }
            _ => Draft::default(),
        }
    }
    fn play(&self, p: &Position<Claims>, c: &Choice) -> Result<Position<Claims>> {
        let id = self
            .info
            .board
            .edges
            .binary_search(&[c.selections[0], c.selections[1]])
            .map_err(|_| "Invalid edge.")?;
        let mut s = p.state.clone();
        s.edges[id] = Some(p.actor);
        s.closed = 0;
        for &i in &self.edge_faces[id] {
            if self.faces[i.index()]
                .edges
                .iter()
                .all(|&j| s.edges[j.index()].is_some())
            {
                s.faces[i.index()] = Some(p.actor);
                s.closed += 1
            }
        }
        s.scores[p.actor.index()] += s.closed;
        let actor = if s.closed > 0 {
            p.actor.index()
        } else {
            1 - p.actor.index()
        };
        let mut next = Position::new(s, actor, p.ply + 1);
        if next.ply == self.edge_faces.len() {
            let scores = next.state.scores;
            next.result = Some(Outcome::new(
                Termination::Score,
                (0..2).filter(|&i| scores[i] > scores[1 - i]).collect(),
                "All edges claimed",
            ))
        }
        Ok(next)
    }
}
