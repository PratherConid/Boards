//! Emit one deterministic module for the JSON views shared by both hosts.
//! Only the developer tool and the contract check enable this feature.
use crate::{moves::ActionView, runtime::Initialization, status::Termination, view::BoardView};
use std::{
    any::TypeId,
    collections::{BTreeMap, HashSet},
};
use strum::VariantArray;
use ts_rs::{Config, TypeVisitor, TS};

struct Declarations {
    config: Config,
    visited: HashSet<TypeId>,
    types: BTreeMap<String, String>,
}

impl TypeVisitor for Declarations {
    fn visit<T: TS + 'static + ?Sized>(&mut self) {
        if T::output_path().is_none() || !self.visited.insert(TypeId::of::<T>()) {
            return;
        }
        let name = T::ident(&self.config);
        let declaration = if TypeId::of::<T>() == TypeId::of::<Termination>() {
            // Record validation also needs these serialized variants at runtime.
            let kinds = serde_json::to_string(Termination::VARIANTS).unwrap();
            format!("export const terminationKinds = {kinds} as const;\nexport type {name} = typeof terminationKinds[number];")
        } else {
            format!("export {}", T::decl(&self.config))
        };
        assert!(
            self.types.insert(name.clone(), declaration).is_none(),
            "Duplicate TypeScript view name {name}"
        );
        T::visit_dependencies(self);
    }
}

pub fn view_types() -> String {
    // Numeric board data uses JSON numbers. Opaque identifiers use the
    // existing Id64 contract, which preserves the full range through strings.
    let config = Config::new().with_large_int("number");
    let mut declarations = Declarations {
        config,
        visited: HashSet::new(),
        types: BTreeMap::new(),
    };
    declarations.visit::<Initialization<'static, ()>>();
    declarations.visit::<BoardView<'static>>();
    declarations.visit::<ActionView<'static>>();
    declarations.visit::<crate::ai::ModelTarget>();
    declarations.visit::<crate::ai::Prediction>();
    declarations.visit::<crate::ai::PlayerSearch<crate::go::GoSearchUtility>>();
    let play_puct = serde_json::to_string(&crate::ai::Puct::PLAY).unwrap();
    declarations.visit::<crate::go::GoSearchUtility>();
    declarations.visit::<crate::go::GoScoringRequest>();
    declarations.visit::<crate::go::Scoring>();
    let go_search = serde_json::to_string(&crate::go::GoSearchUtility::default()).unwrap();
    let go_profiles = crate::go::protocol_profiles();
    let names = serde_json::to_string(&crate::chess::NAMES[1..]).unwrap();
    let base = crate::chess::program::BASE_DEFINITIONS;
    let body = declarations
        .types
        .into_values()
        .collect::<Vec<_>>()
        .join("\n\n");
    format!(
        r#"// Generated from Rust by npm run generate:views. Edit the Rust definitions.
import type {{ BoardGraph }} from "./board.js";
import type {{ Id64 }} from "./id.js";
import type {{ Move }} from "./move.js";

export const playPuct: Puct = {play_puct};
export const defaultGoSearchUtility: GoSearchUtility = {go_search};
export const goProfiles = {go_profiles} as const;
export const chessPieceNames = {names} as const;
export const chessProgramNames = ["{base}", ...chessPieceNames] as const;
type ChessPieceName = typeof chessPieceNames[number];
type ChessProgramName = typeof chessProgramNames[number];

{body}
"#
    )
}
