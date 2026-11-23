#!/usr/bin/env node
/**
 * Tiny backlog for planned work that is not part of the video pipeline.
 *
 * Usage:
 *   node scripts/tasks.cjs list [status]          # all, or planned/active/done/blocked
 *   node scripts/tasks.cjs show <id>
 *   node scripts/tasks.cjs add <title> [--id=slug] [--notes=text] [--priority=low|medium|high]
 *   node scripts/tasks.cjs set <id> <status> [note]
 *   node scripts/tasks.cjs rm <id>
 */
const fs = require("fs");
const path = require("path");

const FILE = path.join(__dirname, "..", "queue", "tasks.json");

function load() {
  try {
    return JSON.parse(fs.readFileSync(FILE, "utf-8"));
  } catch {
    return { tasks: [] };
  }
}

function save(data) {
  fs.mkdirSync(path.dirname(FILE), { recursive: true });
  fs.writeFileSync(FILE, JSON.stringify(data, null, 2));
}

function slug(title) {
  return String(title)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 48);
}

function line(task) {
  return `[${task.status}] ${task.id.padEnd(28)} ${task.title}`;
}

const [cmd, ...rest] = process.argv.slice(2);
const data = load();

if (cmd === "list" || !cmd) {
  const wanted = rest[0] || "all";
  const tasks = wanted === "all" ? data.tasks : data.tasks.filter((t) => t.status === wanted);
  if (!tasks.length) console.log("No tasks.");
  else tasks.forEach((t) => console.log(line(t)));
} else if (cmd === "show") {
  const task = data.tasks.find((t) => t.id === rest[0]);
  if (!task) throw new Error(`No task with id ${rest[0]}`);
  console.log(JSON.stringify(task, null, 2));
} else if (cmd === "add") {
  const title = rest[0];
  if (!title) throw new Error("Usage: tasks.cjs add <title> [--id=slug] [--notes=text] [--priority=...]");
  const flags = {};
  for (const arg of rest.slice(1)) {
    const m = /^--([a-z]+)=(.*)$/.exec(arg);
    if (m) flags[m[1]] = m[2];
  }
  const id = flags.id || slug(title);
  if (data.tasks.some((t) => t.id === id)) throw new Error(`Task already exists: ${id}`);
  const now = new Date().toISOString();
  data.tasks.push({
    id,
    title,
    status: "planned",
    priority: flags.priority || "medium",
    createdAt: now,
    updatedAt: now,
    notes: flags.notes || "",
    acceptance: [],
  });
  save(data);
  console.log(`Added ${id}: ${title}`);
} else if (cmd === "set") {
  const task = data.tasks.find((t) => t.id === rest[0]);
  if (!task) throw new Error(`No task with id ${rest[0]}`);
  if (!rest[1]) throw new Error("Usage: tasks.cjs set <id> <status> [note]");
  task.status = rest[1];
  task.updatedAt = new Date().toISOString();
  if (rest[2]) {
    task.history = [...(task.history || []), { at: task.updatedAt, note: rest[2] }];
  }
  save(data);
  console.log(`${task.id} -> ${task.status}`);
} else if (cmd === "rm") {
  const before = data.tasks.length;
  data.tasks = data.tasks.filter((t) => t.id !== rest[0]);
  save(data);
  console.log(data.tasks.length < before ? `Removed ${rest[0]}` : `No task with id ${rest[0]}`);
} else {
  throw new Error(`Unknown command: ${cmd}`);
}
