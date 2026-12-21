use super::*;
use crate::ai::{Evaluate, Evaluation, Registration};

impl Dots {
    fn incentive(&self, state: &Claims, i: usize, j: usize) -> f32 {
        let Ok(k) = self
            .info
            .board
            .edges
            .binary_search(&edge(i, j).map(Id::from))
        else {
            return 0.;
        };
        if state.edges[k].is_some() {
            return 0.;
        }
        self.edge_faces[k]
            .iter()
            .map(|id| {
                let face = &self.faces[id.index()];
                match face
                    .edges
                    .iter()
                    .filter(|e| state.edges[e.index()].is_none())
                    .count()
                {
                    1 => 2.5,
                    2 => -1.,
                    _ => 0.,
                }
            })
            .sum()
    }
}

impl Evaluate for Dots {
    type Utility = crate::ai::WinLoss;

    fn evaluators(&self) -> Vec<Registration<Self>> {
        vec![Registration::builtin(
            "shape-completion",
            "Shape completion",
            |_| Box::new(Self::shape_completion),
        )]
    }
}

impl Dots {
    fn shape_completion(
        &self,
        p: &Position<Claims>,
        prefix: &[usize],
        actions: &[usize],
    ) -> Evaluation {
        let s = &p.state;
        let logits = actions
            .iter()
            .map(|&i| match prefix {
                [from] => self.incentive(s, *from, i),
                _ => self
                    .info
                    .board
                    .adjacent(i)
                    .map(|j| self.incentive(s, i, j))
                    .fold(0., f32::max),
            })
            .collect();
        Evaluation::duel(
            (s.scores[0] as f32 - s.scores[1] as f32) / (self.faces.len() as f32).sqrt().max(1.),
            logits,
        )
    }
}
