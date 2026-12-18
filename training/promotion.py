"""Compare a candidate with declared opponents. No teacher or checkpoint selection."""

from artifacts import file_digest, save_json, staging
from evaluate import report
from native import Runtime, Schedule
from options import Evaluation
from run_store import Iteration


def compare_players(runtime: Runtime, schedule: Schedule, work: Iteration, gate: Evaluation | None, incumbent):
    if gate is None:
        save_json(work.matches, [])
        return False
    budgets = [("visits", gate.visits)]
    if gate.ms:
        budgets.append(("ms", gate.ms))
    matchups = [(name, name, limit) for name, limit in gate.opponents.items()]
    if incumbent:
        matchups.append(("incumbent", incumbent, gate.incumbent))
    results = []
    for key, amount in budgets:
        for i, (label, opponent, threshold) in enumerate(matchups):
            path = work.folder / f"match-{key}-{i}.jsonl"
            with staging(path) as tmp:
                tmp.unlink()  # The runner uses exclusive file creation.
                timing = runtime.match(tmp, schedule, gate, work.export, opponent, key, amount)
                result = report(tmp)
                coverage = {str(j): count for j, count in enumerate(gate.pairsBySource)}
                if {k: v["pairs"] for k, v in result["families"].items()} != coverage:
                    raise ValueError("Match schedule did not cover the requested sources")
            overall = result["overall"]
            lower = overall["score"] - gate.confidencePenalty * (overall["pairedSE"] or 0)
            passed = lower >= threshold
            results.append({
                "opponent": label, "budget": {key: amount}, "threshold": threshold,
                "passed": passed, "adjustedScore": lower, "scores": result, "runtime": timing,
                "records": file_digest(path), "seed": schedule.seed,
            })
            print(f"{label} at {amount} {key}   score {overall['score']:.3f}   passed {passed}", flush=True)
    save_json(work.matches, results)
    return all(r["passed"] for r in results)
