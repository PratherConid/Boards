import { readFile, writeFile } from "node:fs/promises";
import { basename } from "node:path";
import { createInterface } from "node:readline/promises";
import { stdin, stdout } from "node:process";
import { outputPath } from "./project-paths.js";
import { TerminalAI } from "./terminal/ai.js";
import { parseCommand } from "./core/commands.js";
import { readMatchFile, writeMatchFile } from "./match/files.js";
import { MatchSession, type Decision } from "./match/session.js";
import { RandomSelfPlay } from "./match/self-play.js";
import { terminalBoard } from "./terminal/board.js";
import { withNodeClegFonts } from "./terminal/cleg-files.js";
import { terminalConfig, terminalPresentation } from "./terminal/games.js";

async function readGame(path?: string): Promise<MatchSession> {
  if (!path) throw new Error("Supply the path to a game record.");
  const source = await readFile(path, "utf8");
  return withNodeClegFonts(() => readMatchFile(basename(path), source));
}

const [, , requested = "chess", ...args] = process.argv;
let session = requested === "record"
  ? await readGame(args[0]) : new MatchSession(await terminalConfig(requested, ...args), requested);
const ai = new TerminalAI();
let activeMove: Promise<void> | undefined;
let scheduledMove: NodeJS.Immediate | undefined;
let viewed = session.head;
let draft: number[] = [];
const reader = createInterface({ input: stdin, output: stdout });
let selfPlay: ReturnType<typeof setInterval> | undefined;

function stopSelfPlay() {
  clearInterval(selfPlay);
  selfPlay = undefined;
}

function playBatch(run: RandomSelfPlay) {
  try {
    if (run.advance() === "human") return;
  } catch (error) {
    console.error((error as Error).message);
  } finally {
    viewed = run.node;
  }
  stopSelfPlay();
  display();
}

function display() {
  const { game } = session;
  const { board, seats, id } = game.info;
  const view = game.view(viewed);
  for (const line of terminalBoard(board, seats, view, terminalPresentation(id))) console.log(line);
  const winners = view.result?.winners.map(seat => seats[seat]) ?? [];
  const outcome = winners.length === 1 ? `${winners[0]} wins`
    : winners.length ? winners.join(", ") : seats.length === 1 ? "No winner" : "Draw";
  const result = view.result
    ? `${view.result.reason}. ${outcome}`
    : view.actor === null ? view.notice ?? "Resolving position"
      : [`${seats[view.actor]} to move`, view.notice].filter(Boolean).join(" · ");
  console.log(`Node ${viewed} · ply ${view.ply} · ${result}`);
  if (view.result && view.scores) {
    console.log(view.scores.map((score, seat) => `${seats[seat]} ${score}`).join(" · "));
  }
}

function commit() {
  const actions = session.game.actions(viewed, draft);
  if (!actions.canFinish) throw new Error("Complete the move before submitting.");
  submit([...draft, actions.finish]);
}

function submit(selection: Decision, variation = viewed !== session.head) {
  viewed = variation ? session.variation(viewed, selection) : session.submit(session.revision, selection).node;
  draft = [];
}

async function playAI(remaining: number, visits: number | undefined, variation: boolean) {
  scheduledMove = undefined;
  try {
    do {
      submit(await ai.move(session, viewed, draft, visits), variation);
      if (--remaining === 0 || !session.game.isDecision(viewed)) break;
      if (stdin.isTTY) {
        display();
        scheduledMove = setImmediate(() => { activeMove = playAI(remaining, visits, variation); });
        return;
      }
    } while (remaining);
    display();
  } catch (error) {
    console.error((error as Error).message);
  }
}

display();
console.log("Type help for commands.");
for await (const input of reader) {
  try {
    await activeMove;
    const command = parseCommand(input);
    if (command.kind === "rewind") throw new Error("Rewind is only available in online games.");
    if (scheduledMove && command.kind !== "help" && command.kind !== "board") {
      clearImmediate(scheduledMove);
      scheduledMove = undefined;
    }
    if (selfPlay && command.kind !== "help" && command.kind !== "board") {
      stopSelfPlay();
      if (command.kind === "s" || command.kind === "cancel") {
        display();
        continue;
      }
    }
    const { game, head } = session;
    switch (command.kind) {
      case "quit": reader.close(); break;
      case "help":
        console.log("play e2 e4 | play Nf3 | play D4 [stone] | pass | finish | cancel | analyze [visits] | ai [visits] [moves] | em [moves] | temp value | algorithm list | algorithm ID | model list | model ID[=CHECKPOINT] | model file.onnx | model default | s (toggle random self-play) | moves | board | back | next | goto id | live | resign | draw | save file | load file | quit");
        break;
      case "algorithm":
        console.log(ai.selectAlgorithm(command.path, session));
        break;
      case "model":
        console.log(command.path === "list" ? ai.list(session) : "MCTS evaluator set to " + await ai.select(command.path, session));
        break;
      case "temp":
        ai.setTemperature(command.temperature);
        console.log(`Temperature set to ${command.temperature}.`);
        break;
      case "ai":
        await playAI(command.count, command.visits, viewed !== head);
        break;
      case "analyze":
        await ai.analyze(session, viewed, draft, command.visits);
        break;
      case "s": {
        const run = new RandomSelfPlay(session, viewed);
        draft = [];
        console.log("Random self-play started. Enter s again to stop.");
        selfPlay = setInterval(playBatch, 16, run);
        break;
      }
      case "board": display(); break;
      case "moves": {
        const actions = game.actions(viewed, draft);
        console.log([
          ...actions.vertices.map(id => game.info.board.vertices[id].label),
          ...actions.options.map(option => option.id),
          ...(actions.canFinish ? [actions.finishLabel] : []),
        ].join(" "));
        break;
      }
      case "play": {
        draft = game.selectLabels(viewed, draft, command.targets);
        const options = game.actions(viewed, draft);
        if (options.canFinish && options.vertices.length === 0 && options.options.length === 0) {
          commit();
          display();
        } else {
          console.log("Selection stored. Enter moves to see available continuations.");
        }
        break;
      }
      case "pass":
        if (draft.length || game.actions(viewed).finishLabel !== "Pass") throw new Error("Passing is unavailable.");
        commit();
        display();
        break;
      case "finish": commit(); display(); break;
      case "cancel": draft = []; break;
      case "back":
      case "next":
      case "go":
      case "live": {
        const node = game.describe(viewed);
        if (command.kind === "next" && node.children.length > 1) {
          console.log(`Continuations: ${node.children.map(id => `${id} ${game.describe(id).label}`).join(" · ")}. Use goto.`);
          break;
        }
        const target = command.kind === "go" ? command.node : command.kind === "live" ? head
          : command.kind === "back" ? node.parent ?? viewed : node.children[0] ?? viewed;
        game.describe(target);
        viewed = target;
        draft = [];
        display();
        break;
      }
      case "resign": {
        const actor = game.actor(viewed);
        if (actor === null || viewed !== head) throw new Error("Resign from an active live position.");
        viewed = session.resign(session.revision, actor);
        draft = [];
        display();
        break;
      }
      case "draw":
        if (viewed !== head) throw new Error("Agree to a draw from the live position.");
        viewed = session.agreeDraw(session.revision);
        draft = [];
        display();
        break;
      case "save": {
        await writeFile(outputPath(command.path), writeMatchFile(basename(command.path), session));
        console.log(`Saved ${command.path}`);
        break;
      }
      case "load": {
        session = await readGame(command.path);
        await ai.select("default", session);
        viewed = session.head;
        draft = [];
        display();
        break;
      }
    }
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
  }
}
await activeMove;
clearImmediate(scheduledMove);
stopSelfPlay();
