// esbuild.js — bundles the VS Code extension into a single CJS file.
//
// Why: The extension host uses CommonJS require(), but the monorepo packages
// are pure ESM. esbuild resolves all workspace imports at build time and
// outputs one CommonJS bundle that VS Code can load without any module issues.

import esbuild from "esbuild";

const isDev = process.argv.includes("--dev");

/** @type {import("esbuild").BuildOptions} */
const options = {
  entryPoints: ["./src/extension.ts"],
  bundle: true,
  outfile: "./dist/extension.js",
  // VS Code extension host is Node.js CommonJS
  platform: "node",
  format: "cjs",
  target: "node20",
  // Mark vscode as external — it is provided by the host at runtime
  external: ["vscode"],
  // Minify in production for a smaller VSIX
  minify: !isDev,
  sourcemap: isDev ? "inline" : false,
  // Silence "use client" / "use server" directives from any dependency
  logOverride: { "ignored-bare-specifier": "silent" },
};

esbuild.build(options).then(() => {
  console.log(`[esbuild] bundled → dist/extension.js (${isDev ? "dev" : "prod"})`);
}).catch((err) => {
  console.error("[esbuild] build failed:", err.message);
  process.exit(1);
});
