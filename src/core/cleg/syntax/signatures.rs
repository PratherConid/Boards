use super::{types, Result, Type};
use Type::*;

pub fn builtin(name: &str) -> bool {
    signature(name, &[]).is_some()
}

fn selector(t: &Type) -> bool {
    matches!(t, Selector | Text | Set(_))
}
fn optional_selector(ts: &[Type]) -> bool {
    ts.is_empty() || ts.len() == 1 && selector(&ts[0])
}

pub(super) fn signature(name: &str, args: &[Type]) -> Option<Result<Type>> {
    let invalid = || Err(format!("Invalid arguments to '{name}' ({}).", types(args)));
    let guard = |valid: bool, result| if valid { Ok(result) } else { invalid() };
    let nums = |len| args.len() == len && args.iter().all(|a| *a == Number);
    let fixed = |params: &[Type], result| guard(params == args, result);
    Some(match name {
        "tetraB" | "dodecaB" | "icosaB" | "octaB" | "reg24CellB" | "reg120CellB"
        | "reg600CellB" => guard(nums(0), Board),
        "lineB" | "triB" | "regpolyB" | "trihexB" | "hexB" | "hexdelB" | "starB" | "orthoB"
        | "dodflakeB" | "icoflakeB" | "octaflakeB" | "cpentflakeB" | "apB" | "diamondCubicB" => {
            guard(nums(1), Board)
        }
        "rectB" | "snubsqB" | "sierB" | "polyflakeB" | "cpolyflakeB" | "torusB" | "hexGridB" => {
            guard(nums(2), Board)
        }
        "rectdB" | "cublatB" | "twsqB" | "gtsqB" | "simplexB" => guard(nums(3), Board),
        "hcubB" => fixed(&[Number, Number.array()], Board),
        "mengerB" => fixed(&[Number, Number, Text], Board),
        "strB" => fixed(&[Text, Text, Number, Number], Board),
        "rasterizeString" => fixed(&[Text, Text, Number, Number], Bool.array().array()),
        "prod" => fixed(&[Board, Board], Board),
        "subHcublatB" => {
            let point = Number.array();
            let cond = Function(vec![point.clone()], Box::new(Bool));
            let edge = Function(vec![point.clone(); 2], Box::new(Bool));
            let adj = Function(vec![point.clone()], Box::new(point.clone().array()));
            guard(
                (2..=3).contains(&args.len())
                    && args[0] == point.array()
                    && args[1] == cond
                    && args.get(2).is_none_or(|v| v == &edge || v == &adj),
                Board,
            )
        }
        "len" => guard(matches!(args, [Array(_) | Set(_)]), Number),
        "toSet" => match args {
            [Array(t)] => t.as_ref().clone().set(),
            _ => invalid(),
        },
        "has" => guard(
            matches!(args,[Array(t)|Set(t),v] if **t==*v&&v.clone().set().is_ok()),
            Bool,
        ),
        "randRmN" | "randRmP" | "randTakeN" | "randTakeP" => match args {
            [t @ Set(_), Number] => Ok(t.clone()),
            _ => invalid(),
        },
        "randInt" | "randReal" | "pow" => guard(nums(2), Number),
        "abs" | "sqrt" | "round" | "trunc" | "cos" | "sin" | "tan" | "cot" | "csc" | "sec" => {
            guard(nums(1), Number)
        }
        "max" | "min" => guard(
            !args.is_empty() && nums(args.len()) || args == [Number.array()],
            Number,
        ),
        "range" => guard(
            (1..=3).contains(&args.len()) && nums(args.len()),
            Number.array(),
        ),
        "mkEdge" => guard(nums(2), Edge),
        "mkTri" => guard(nums(3), Simp),
        "mkQuad" => guard(nums(4), Quad),
        "mkSimp" => guard(args.len() >= 3 && nums(args.len()), Simp),
        "mkSel" => guard(matches!(args, [Text | Set(_)]), Selector),
        "selectNode" | "selectEdge" | "selectTriangle" | "selectSimp" | "selectQuad" => {
            let t = match name {
                "selectNode" => Number,
                "selectEdge" => Edge,
                "selectQuad" => Quad,
                _ => Simp,
            };
            guard(matches!(args,[s,Board] if selector(s)), Set(Box::new(t)))
        }
        "modify" => fixed(&[Modifier.array(), Board], Board),
        "rectify" | "truncate" | "globalCentralize" => guard(nums(0), Modifier),
        "edgeSplit" | "scale" | "mergeClose" => guard(nums(1), Modifier),
        "nis" | "eis" => guard(matches!(args,[s] if selector(s)), Modifier),
        "quadCentralize" | "quadCentering" | "quadOctarize" | "triCentralize" | "triCentering" => {
            guard(optional_selector(args), Modifier)
        }
        "simpCentralize" | "simpCentering" | "triangleForm" | "quadForm" | "quadDiagForm"
        | "quadKnightForm" | "quadBishopForm" => guard(
            matches!(args,[Number,rest @ ..] if optional_selector(rest)),
            Modifier,
        ),
        "mkFormSel" | "mkLRS" => guard(
            matches!(args,[Text,rest @ ..] if optional_selector(rest)),
            if name == "mkLRS" { Replacement } else { Form },
        ),
        "form" => fixed(&[Number, Form.array()], Modifier),
        "localReplace" => fixed(&[Replacement.array()], Modifier),
        "psAll" => guard(nums(0), Product),
        "psBase" => guard(matches!(args,[Number,s] if selector(s)), Product),
        "psBaseNE" => guard(
            matches!(args,[Number,s,t] if selector(s)&&selector(t)),
            Product,
        ),
        "psUnion" | "psInter" => fixed(&[Product.array()], Product),
        "psDiff" => fixed(&[Product, Product], Product),
        "multiProd" => fixed(&[Board.array(), Product], Board),
        _ => return None,
    })
}
