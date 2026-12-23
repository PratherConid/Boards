use crate::{
    ai::generation::{GeneratedVec, Generator},
    generated::{fields, Board, Fields, Origin},
    graph::Graph,
    Id, Result,
};

fields! {
    pub(crate) struct Rules => Values {
        selector: Generator<String> => "selector",
        faces: GeneratedVec<GeneratedVec<Generator<u64>>> => "faces",
    }
}

impl Fields for Rules {
    type Game = super::Dots;

    fn on_cleg(fields: &mut Values, graph: &Graph, origin: &mut Origin, seed: u32) -> Result<()> {
        let source = fields
            .selector
            .take()
            .ok_or("Provide a Cleg face selector.")?;
        let faces = crate::cleg::faces(graph.clone(), &source, seed)?;
        origin.selector = Some(crate::cleg::Origin {
            source,
            seed: Some(seed),
        });
        fields.faces = Some(
            faces
                .into_iter()
                .map(|row| row.into_iter().map(|id| id as u64).collect())
                .collect(),
        );
        Ok(())
    }

    fn build(fields: Values, board: Option<Graph>) -> Result<Self::Game> {
        let faces = fields.faces.map(|faces| {
            faces
                .into_iter()
                .map(|row| row.into_iter().map(Id::new).collect())
                .collect()
        });
        Self::Game::from_options(board, faces)
    }

    fn validate(&self, board: Option<&Board>) -> Result<()> {
        match (board, &self.selector, &self.faces) {
            (None, None, None) | (Some(Board::Cleg { .. }), Some(_), None) => Ok(()),
            (Some(Board::Graph(graph)), None, Some(faces)) => {
                for group in faces.alternatives() {
                    if group.is_empty() {
                        return Err("A custom board needs at least one face.".into());
                    }
                    for face in group.iter().flat_map(Generator::alternatives) {
                        if face.len() < 3 || face.iter().any(|v| v.bounds().1 >= graph.len() as u64)
                        {
                            return Err("Each face needs at least three board vertices.".into());
                        }
                    }
                }
                Ok(())
            }
            _ => Err("Supply a Cleg board with a selector or an explicit board with faces.".into()),
        }
    }
}
