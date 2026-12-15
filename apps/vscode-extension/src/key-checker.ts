import * as cp from "child_process";
import * as fs from "fs/promises";
import * as os from "os";
import * as path from "path";
import type { KeyCheckRequest, ProbeRunRequest, ProbeRunResult } from "@codedrona/agent-runtime";

export type KeyCheckResult = { ok: true; value: string } | { ok: false; reason: string };

/** Per-run limit; a run is a few expressions, not a test suite. */
export const KEY_CHECK_TIMEOUT_MS = 10_000;
const JS_EXTENSIONS = [".js", ".mjs", ".cjs", ".ts", ".mts", ".cts"];
const RESULT_MARKER = "__COACHELA_RESULT__";

/**
 * Evaluates expressions against `module` in a new temporary folder outside
 * the workspace, then deletes the folder, so code never touches the
 * workspace or an editor (06 §7.3, 07 §7.2). JavaScript and TypeScript run
 * with `node` (TypeScript via type stripping, Node 22.6+); Python with
 * `python`. Each expression is caught on its own: a value prints as code
 * prints it, an exception as `throws <ErrorName>` (the message is ignored,
 * so any wording of the same failure matches). A module that cannot load,
 * or an unsupported language, fails the whole run.
 */
export async function runProbes(request: ProbeRunRequest, timeoutMs = KEY_CHECK_TIMEOUT_MS): Promise<ProbeRunResult> {
  const ext = path.extname(request.module).toLowerCase();
  const isJs = JS_EXTENSIONS.includes(ext);
  if (!isJs && ext !== ".py") return { ok: false, reason: `No runner for ${ext || "this file type"}.` };
  if (request.expressions.length === 0) return { ok: true, results: [] };

  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "coachela-run-"));
  try {
    for (const [relative, content] of request.files) {
      const target = path.resolve(dir, relative);
      // Only paths inside the temp folder; a "../" path from a model is refused.
      if (!target.startsWith(dir + path.sep)) continue;
      await fs.mkdir(path.dirname(target), { recursive: true });
      await fs.writeFile(target, content, "utf8");
    }
    const run = isJs
      ? await runNode(dir, request.module, request.expressions, ext, timeoutMs)
      : await runPython(dir, request.module, request.expressions, timeoutMs);
    if (!run.ok) return run;
    const results: string[] = [];
    for (let i = 0; i < request.expressions.length; i++) {
      const line = run.lines.find((l) => l.startsWith(`${RESULT_MARKER}${i}:`));
      if (line === undefined) return { ok: false, reason: "The run ended before every expression finished." };
      results.push(line.slice(`${RESULT_MARKER}${i}:`.length));
    }
    return { ok: true, results };
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}

/**
 * R4 answer-key check: one expression. An exception leaves the key
 * unverified rather than contradicting it, since value questions ask for
 * values.
 */
export async function runKeyCheck(request: KeyCheckRequest, timeoutMs = KEY_CHECK_TIMEOUT_MS): Promise<KeyCheckResult> {
  const run = await runProbes({ files: request.files, module: request.module, expressions: [request.expression] }, timeoutMs);
  if (!run.ok) return run;
  const value = run.results[0];
  return value.startsWith("throws ") ? { ok: false, reason: `The expression ${value}.` } : { ok: true, value };
}

async function runNode(dir: string, module: string, expressions: readonly string[], ext: string, timeoutMs: number) {
  const runner = path.join(dir, "__coachela_run.mjs");
  const specifier = "./" + module.replace(/\\/g, "/");
  await fs.writeFile(runner, [
    `const m = await import(${JSON.stringify(specifier)});`,
    `const names = Object.keys(m).filter((k) => /^[A-Za-z_$][\\w$]*$/.test(k));`,
    `const show = (v) => typeof v === "string" ? JSON.stringify(v) : typeof v === "bigint" ? v + "n" : typeof v === "number" || typeof v === "boolean" || v === undefined || v === null ? String(v) : (JSON.stringify(v) ?? String(v));`,
    `const expressions = ${JSON.stringify(expressions)};`,
    `for (let i = 0; i < expressions.length; i++) {`,
    `  let out;`,
    `  try { out = show(await new Function(...names, "return (" + expressions[i] + ");")(...names.map((k) => m[k]))); }`,
    `  catch (e) { out = "throws " + ((e && e.constructor && e.constructor.name) || "Error"); }`,
    `  console.log(${JSON.stringify(RESULT_MARKER)} + i + ":" + out);`,
    `}`,
  ].join("\n"), "utf8");
  const args = [".ts", ".mts", ".cts"].includes(ext) ? ["--experimental-strip-types", "--no-warnings", runner] : [runner];
  return spawnRun("node", args, dir, timeoutMs);
}

async function runPython(dir: string, module: string, expressions: readonly string[], timeoutMs: number) {
  const moduleName = module.replace(/\.py$/i, "").split(/[\\/]/).join(".");
  const runner = path.join(dir, "__coachela_run.py");
  await fs.writeFile(runner, [
    "import importlib, json, sys",
    `sys.path.insert(0, ${JSON.stringify(dir)})`,
    `m = importlib.import_module(${JSON.stringify(moduleName)})`,
    `for i, expression in enumerate(json.loads(${JSON.stringify(JSON.stringify(expressions))})):`,
    "    try:",
    "        out = repr(eval(expression, dict(vars(m))))",
    "    except Exception as e:",
    "        out = 'throws ' + type(e).__name__",
    `    print(${JSON.stringify(RESULT_MARKER)} + str(i) + ':' + out)`,
  ].join("\n"), "utf8");
  return spawnRun(process.platform === "win32" ? "python" : "python3", ["-I", runner], dir, timeoutMs);
}

function spawnRun(command: string, args: string[], cwd: string, timeoutMs: number): Promise<{ ok: true; lines: string[] } | { ok: false; reason: string }> {
  return new Promise((resolve) => {
    const child = cp.spawn(command, args, { cwd, shell: false });
    let out = "";
    let err = "";
    child.stdout.on("data", (d: Buffer) => (out += d.toString()));
    child.stderr.on("data", (d: Buffer) => (err += d.toString()));
    const timer = setTimeout(() => {
      child.kill();
      resolve({ ok: false, reason: "The run timed out." });
    }, timeoutMs);
    child.on("error", (e) => {
      clearTimeout(timer);
      resolve({ ok: false, reason: `Could not start ${command}: ${e.message}` });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (code === 0) {
        resolve({ ok: true, lines: out.split(/\r?\n/) });
        return;
      }
      const lines = (err || out).trim().split(/\r?\n/);
      resolve({ ok: false, reason: lines.find((l) => /^\w*(Error|Exception)\b/.test(l.trim())) ?? lines.at(-1) ?? `Exited with code ${code}.` });
    });
  });
}
