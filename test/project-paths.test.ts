import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { link, symlink } from "node:fs/promises";
import { dirname, join } from "node:path";
import test from "node:test";
import { outputDirectory, outputPath, projectRoot } from "../src/project-paths.js";
import { openDatabase } from "../src/server/database.js";
import { workDirectory } from "./work-directory.js";

test("Node outputs stay inside Boards through missing directories and redirected parents", async context => {
  const work = await workDirectory("online");
  context.after(work.remove);
  const outside = dirname(projectRoot);
  assert.throws(() => outputPath(join(projectRoot + "-other", "save.json")), /inside Boards/);
  const redirect = join(work.path, "redirect");
  await symlink(outside, redirect, "junction");
  assert.throws(() => outputPath(join(redirect, "missing", "game.json")), /inside Boards/);
  assert.throws(() => outputDirectory(work.path), /link in build outputs/);

  const database = join(work.path, "blocked.sqlite");
  await symlink(outside, database + "-wal", "junction");
  assert.throws(() => openDatabase(database), /inside Boards/);
  assert.equal(existsSync(database), false);
  const local = join(work.path, "new", "game.sqlite");
  openDatabase(local).close();
  assert.ok(existsSync(local));
  const alias = join(work.path, "alias");
  await symlink(dirname(local), alias, "junction");
  assert.equal(outputPath(join(alias, "game.sqlite")), local);
  await link(local, join(work.path, "copy.sqlite"));
  assert.throws(() => outputPath(local), /hard link/);
  assert.throws(() => outputDirectory(dirname(local)), /hard link/);
});
