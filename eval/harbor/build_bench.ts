import fs from "node:fs";
import path from "node:path";
import { EVAL_TASKS } from "../tasks.js";

const OUT_ROOT = path.resolve(process.cwd(), "eval/harbor/prism-bench");
fs.rmSync(OUT_ROOT, { recursive: true, force: true });
fs.mkdirSync(OUT_ROOT, { recursive: true });

for (const task of EVAL_TASKS) {
  const slug = task.id.toLowerCase();
  const taskDir = path.join(OUT_ROOT, slug);
  const envDir = path.join(taskDir, "environment");
  const wsDir = path.join(envDir, "workspace");
  const testsDir = path.join(taskDir, "tests");

  fs.mkdirSync(wsDir, { recursive: true });
  fs.mkdirSync(testsDir, { recursive: true });

  // Write starter workspace files
  for (const [rel, content] of Object.entries(task.setupFiles)) {
    const abs = path.join(wsDir, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content, "utf8");
  }

  // Harbor task.toml (shared verifier mode, local cached Node 22 image -> 0s Docker Hub pull)
  const taskToml = `schema_version = "1.4"
artifacts = []

[task]
name = "prism/${slug}"
version = "1.0.0"
description = "${task.title}"
keywords = ["coding-agent", "prism-bench"]

[[task.authors]]
name = "jasoncai0"
email = "8760914+jasoncai0@users.noreply.github.com"

[metadata]

[verifier]
timeout_sec = 120.0
environment_mode = "shared"
collect = []

[verifier.env]

[agent]
timeout_sec = 300.0

[environment]
network_mode = "public"
build_timeout_sec = 180.0
os = "linux"
mcp_servers = []

[environment.env]

[solution.env]
`;
  fs.writeFileSync(path.join(taskDir, "task.toml"), taskToml, "utf8");

  // instruction.md
  const instruction = `${task.prompt}\n\nHard constraints:\n${task.hardConstraints.map((c) => `- ${c}`).join("\n")}\n`;
  fs.writeFileSync(path.join(taskDir, "instruction.md"), instruction, "utf8");

  // Dockerfile using locally cached Node 22 image (ghcr.io/librespark/libretv:latest has Node v22.24.0)
  const dockerfile = `FROM ghcr.io/librespark/libretv:latest
USER root
WORKDIR /workspace
RUN mkdir -p /logs/agent /logs/verifier && ([ -x /bin/bash ] || (printf '#!/bin/sh\\nexec /bin/sh "$@"\\n' > /bin/bash && chmod +x /bin/bash))
COPY workspace/ /workspace/
ENTRYPOINT []
CMD ["sleep", "infinity"]
`;
  fs.writeFileSync(path.join(envDir, "Dockerfile"), dockerfile, "utf8");

  // Hidden verifier test file + Harbor test.sh
  fs.writeFileSync(path.join(testsDir, "hidden.verify.mjs"), task.hiddenVerifierContent, "utf8");
  const testSh = `#!/bin/sh
set -u
mkdir -p /logs/verifier
cp /tests/hidden.verify.mjs /workspace/${task.hiddenVerifierFile}
cd /workspace
if ${task.verifyCommand}; then
  echo "1" > /logs/verifier/reward.txt
else
  echo "0" > /logs/verifier/reward.txt
fi
`;
  fs.writeFileSync(path.join(testsDir, "test.sh"), testSh, { mode: 0o755 });
}

console.log(`Generated ${EVAL_TASKS.length} Harbor containerized tasks in ${OUT_ROOT}`);
