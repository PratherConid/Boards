use super::*;

#[test]
fn reachable_with_changing_blockers() {
    let mut schema = Schema::default();
    let edge = schema.input("edge", 2).unwrap();
    let mut base = schema.facts(&Facts::default());
    for e in [[0, 1], [0, 2], [1, 3], [2, 3], [3, 0]] {
        base.insert(edge, &e);
    }
    let blocked = schema.input("blocked", 1).unwrap();
    let mut facts = schema.facts(&base);
    let program = schema
        .compile(
            "
        allowed(A) :- edge(A,B), not blocked(A).
        reach(A,B) :- edge(A,B).
        reach(A,C) :- reach(A,B), allowed(B), edge(B,C), different(A,C).
        lost(A,B) :- edge(A,C), edge(C,B), not reach(A,B).
    ",
        )
        .unwrap();
    let lost = schema.relation("lost", 2).unwrap();
    for i in [1, 2] {
        facts.insert(blocked, &[i]);
        program
            .run(&base, &mut facts, None, &mut Budget::new(10_000))
            .unwrap();
        assert_eq!(facts.rows(lost).any(|row| row == [0, 3]), i == 2);
    }
}

#[test]
fn large_terms_are_distinct_in_indexed_joins() {
    let mut schema = Schema::default();
    let program = schema.compile("n(7). n(4294967303). n(18446744073709551615). distinct(X) :- n(X), different(X,7), n(X).").unwrap();
    let mut facts = Facts::default();
    program
        .run(&Facts::default(), &mut facts, None, &mut Budget::new(200))
        .unwrap();
    let id = schema.relation("distinct", 1).unwrap();
    assert_eq!(
        facts.rows(id).flatten().copied().collect::<Vec<_>>(),
        [4294967303, u64::MAX]
    );
}

#[test]
fn rejects_invalid_rules_and_limits_joins() {
    for source in [
        "p(X) :- edge(X).",
        "p(Y) :- edge(X,X), not edge(Y,X).",
        "p(X) :- edge(X,Y), not q(Y). q(Y) :- p(Y).",
        "edge(X,X) :- edge(X,Y).",
    ] {
        let mut schema = Schema::default();
        schema.input("edge", 2).unwrap();
        assert!(schema.compile(source).is_err(), "{source}");
    }
    let mut schema = Schema::default();
    let program = schema
        .compile("n(1). n(2). p(X) :- n(X),n(Y),n(Z),different(X,X).")
        .unwrap();
    assert!(program
        .run(
            &Facts::default(),
            &mut Facts::default(),
            None,
            &mut Budget::new(22)
        )
        .is_err());
}
