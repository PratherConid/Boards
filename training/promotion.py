"""Apply a predeclared comparison to the exported weights."""

from artifacts import file_digest, save_json, staging
from evaluate import report


def compare_players(runtime, folder, work, run, incumbent):
    cfg = run["settings"]
    gate = cfg["evaluation"]
    if gate is None:
        save_json(work / "matches.json", [])
        return False
    budgets = [("visits", gate["visits"])]
    if gate["ms"]:
        budgets.append(("ms", gate["ms"]))
    candidate = work / "candidate.onnx"
    matchups = [(name, name, limit) for name, limit in gate["opponents"].items()]
    if incumbent:
        previous = folder / incumbent["directory"] / "candidate.onnx"
        if file_digest(previous) != incumbent["onnx"]:
            raise ValueError("The incumbent export has changed")
        matchups.append(("incumbent", previous, gate["incumbent"]))
    results = []
    for key, amount in budgets:
        for i, (label, opponent, threshold) in enumerate(matchups):
            path = work / f"match-{key}-{i}.jsonl"
            with staging(path) as tmp:
                # The runner uses exclusive file creation.
                tmp.unlink()
                timing = runtime.play(
                    tmp, "match", "--config", folder / "recipes.json", "--model", candidate,
                    "--against", opponent, "--games", 2 * gate["pairs"], f"--{key}", amount,
                    "--opening", gate["opening"], "--seed", cfg["seed"], "--run", run["id"],
                    "--max-events", cfg["search"]["maxEvents"],
                )
                result = report(tmp)
            overall = result["overall"]
            lower = overall["score"] - gate["confidencePenalty"] * (overall["pairedSE"] or 0)
            passed = lower >= threshold
            results.append({
                "opponent": label, "budget": {key: amount}, "threshold": threshold,
                "passed": passed, "adjustedScore": lower, "scores": result, "runtime": timing,
                "records": file_digest(path),
            })
            print(f"{label} at {amount} {key}   score {overall['score']:.3f}   passed {passed}", flush=True)
    save_json(work / "matches.json", results)
    return all(r["passed"] for r in results)
