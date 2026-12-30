//! Common preparation for games whose defaults are applied by the game
//! constructor. Fields that were omitted remain absent after the draw.
use super::{Board, Draw, Generate, Generator, Graph, Origin, Resolve, Result, Value};
use serde::{de::DeserializeOwned, Deserialize};
use std::convert::Infallible;

pub trait Fields: DeserializeOwned + Resolve<Range = Infallible> + Send + Sync {
    type Game: crate::ai::Evaluate;

    fn validate(&self, board: Option<&Board>) -> Result<()>;

    fn on_cleg(
        _fields: &mut Self::Output,
        _graph: &Graph,
        _origin: &mut Origin,
        _seed: u32,
    ) -> Result<()> {
        Ok(())
    }

    fn build(fields: Self::Output, board: Option<Graph>) -> Result<Self::Game>;
}

pub struct Template<T: Fields> {
    board: Option<Board>,
    rules: Generator<T>,
}

impl<T: Fields> Template<T> {
    pub fn rules(&self) -> &[T] {
        self.rules.alternatives()
    }
}

impl<T: Fields> Generate for Template<T>
where
    T::Output: Clone + Send + Sync,
{
    type Game = T::Game;
    type Config = (T::Output, Option<Graph>);

    fn read(mut input: Value) -> Result<Self> {
        #[derive(Deserialize)]
        #[serde(deny_unknown_fields)]
        struct Source {
            board: Board,
            rules: Value,
        }
        let (board, rules) = if input["board"].get("kind").is_some() {
            let Source { board, rules } =
                serde_json::from_value(input).map_err(|e| e.to_string())?;
            (Some(board), rules)
        } else {
            let graph = input
                .as_object_mut()
                .and_then(|v| v.remove("board"))
                .map(Graph::parse)
                .transpose()?;
            (graph.map(Board::Graph), input)
        };
        let rules = Generator::<T>::read(rules)?;
        for template in rules.alternatives() {
            template.validate(board.as_ref())?;
        }
        Ok(Self { board, rules })
    }

    fn draw(
        &self,
        [board_seed, seed]: [u32; 2],
        draw: &mut Draw<'_>,
    ) -> Result<(Self::Config, Option<Origin>)> {
        let mut fields = draw.field("rules", &self.rules);
        let Some(board) = &self.board else {
            return Ok(((fields, None), None));
        };
        let (graph, mut origin) = board.draw(board_seed, draw)?;
        if let Some(origin) = &mut origin {
            T::on_cleg(&mut fields, &graph, origin, seed)?;
        }
        Ok(((fields, Some(graph)), origin))
    }

    fn build((fields, board): Self::Config) -> Result<Self::Game> {
        T::build(fields, board)
    }
}

/// Derive the type of each drawn field from its generator. The JSON name
/// also identifies the independent random stream used by that field.
macro_rules! fields {
    ($vis:vis struct $name:ident => $values:ident {
        $($field:ident : $ty:ty => $key:literal),* $(,)?
    }) => {
        #[derive(serde::Deserialize)]
        #[serde(deny_unknown_fields)]
        $vis struct $name {
            $(#[serde(rename = $key, default, deserialize_with = "crate::game::present")]
              $field: Option<$ty>,)*
        }

        #[derive(Clone)]
        $vis struct $values {
            $($field: Option<<$ty as $crate::ai::generation::Resolve>::Output>,)*
        }

        impl $crate::ai::generation::Resolve for $name {
            type Output = $values;
            type Range = std::convert::Infallible;
            fn resolve(&self, draw: &mut $crate::ai::generation::Draw<'_>) -> Self::Output {
                $values {
                    $($field: self.$field.as_ref().map(|field| draw.field($key, field)),)*
                }
            }
        }
    };
}

pub(crate) use fields;
