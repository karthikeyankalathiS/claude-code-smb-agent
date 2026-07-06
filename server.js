/**
 * Thin HTTP API around the Claude Code CLI, authenticated with your Claude
 * Pro/subscription account — NOT the Anthropic API/Console. No ANTHROPIC_API_KEY
 * anywhere in this process; no per-token billing.
 *
 * Every request spawns `claude -p ...` as a child process, scoped read-only
 * (Read/Glob/Grep) to the SMB-mounted NAS folder, and streams its final text
 * output back as the HTTP response. This is intentionally the entire
 * implementation — there is no SMB client, no file index, no Anthropic SDK
 * call anywhere in this file.
 */
const express = require("express");
const cors = require("cors");
const { spawn } = require("child_process");

const PORT = process.env.PORT || 3200;
const MOUNT_POINT = process.env.WORKDIR || "/Users/karthi/smb-poc/mnt";
const MODEL = process.env.CLAUDE_MODEL || "claude-opus-4-8";
const TIMEOUT_MS = Number(process.env.CLAUDE_TIMEOUT_MS || 120_000);

// Fewer files in scope = fewer candidates to Glob/Grep/Read = fewer tokens and
// less wall-clock time. Passing `folder` narrows the search to one top-level
// folder (e.g. "RFIs") instead of the entire ~500-file archive.
function buildPrompt(question, folder) {
  const scopePath = folder ? `${MOUNT_POINT}/${folder}` : MOUNT_POINT;
  return `You are analyzing a construction project's document archive mounted at ${scopePath} over a real SMB network share.` +
    (folder ? "" : " Folders include Bidding, Billings, Change Orders, Closeouts, Contract, Correspondence, Daily Reports, Inspection Requests, Meetings, Plans and Specs, Proposals, Purchase Orders, RFIs, Safety, Schedule, Subcontractors, Submittals, and Testing & Reports.") +
    ` Prefer matching by filename via Glob first — filenames are descriptive (e.g. contain RFI numbers, subjects, building names). Only Read a file's content if the filename alone doesn't answer the question, and only Read the specific files you actually need, not every candidate. Cite the file path(s) you used. Question: ${question}`;
}

function askClaudeCode(question, folder) {
  return new Promise((resolve, reject) => {
    // stdin defaults to an open, never-closed pipe under spawn(); if the CLI
    // ever probes stdin for piped input it can block waiting for EOF that
    // never arrives. "ignore" closes that door entirely — this process never
    // sends the child anything on stdin.
    const child = spawn(
      "claude",
      [
        "--model", MODEL,
        "--add-dir", MOUNT_POINT,
        "--allowedTools", "Read,Glob,Grep",
        "-p", buildPrompt(question, folder),
      ],
      { stdio: ["ignore", "pipe", "pipe"] }
    );

    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => (stdout += chunk));
    child.stderr.on("data", (chunk) => (stderr += chunk));

    const timer = setTimeout(() => {
      child.kill("SIGTERM");
      reject(new Error(`claude CLI timed out after ${TIMEOUT_MS}ms`));
    }, TIMEOUT_MS);

    child.on("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });

    child.on("close", (code) => {
      clearTimeout(timer);
      if (code !== 0) {
        reject(new Error(stderr.trim() || `claude CLI exited with code ${code}`));
      } else {
        resolve(stdout.trim());
      }
    });
  });
}

const app = express();
app.use(cors());
app.use(express.json({ limit: "1mb" }));

app.get("/health", (_req, res) => {
  res.json({ status: "ok", backend: "claude-code-cli", model: MODEL, mount: MOUNT_POINT });
});

app.post("/query", async (req, res) => {
  const question = req.body?.question;
  const folder = req.body?.folder;
  if (typeof question !== "string" || !question.trim()) {
    res.status(400).json({ error: "Request body must include a non-empty 'question' string" });
    return;
  }
  if (folder !== undefined && typeof folder !== "string") {
    res.status(400).json({ error: "'folder' must be a string if provided, e.g. \"RFIs\"" });
    return;
  }
  try {
    const answer = await askClaudeCode(question, folder);
    res.json({ answer });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.listen(PORT, () => {
  console.log(`file-analysis-claude-code API listening on port ${PORT}`);
  console.log(`Backend: Claude Code CLI (Pro/subscription account) — no Anthropic API key, no API credits used.`);
  console.log(`Mount: ${MOUNT_POINT}`);
});
