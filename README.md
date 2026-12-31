# Cloud Agent

**An autonomous AI coding agent for repository-level software engineering in isolated cloud environments.**

![Status](https://img.shields.io/badge/status-in%20development-yellow)
![TypeScript](https://img.shields.io/badge/TypeScript-3178C6?logo=typescript&logoColor=white)
![Bun](https://img.shields.io/badge/Bun-14151a?logo=bun&logoColor=white)
![Turborepo](https://img.shields.io/badge/Turborepo-222222?logo=turborepo&logoColor=white)
![Sandbox](https://img.shields.io/badge/Vercel-Sandbox-black?logo=vercel)

Cloud Agent is a backend-first AI engineering project that turns natural-language software tasks into tool-driven actions against a GitHub repository. It can inspect source files, execute shell commands, make code changes, run project checks, and use authenticated Git operations to propose changes for review.

The project explores the infrastructure behind autonomous coding agents: tool calling, isolated execution, context management, sub-agent delegation, GitHub authentication, and reliable task recovery. It is currently a development-stage agent runner, not a hosted production service or a finished frontend.

## Table of contents

- [Motivation](#motivation)
- [Features and implementation status](#features-and-implementation-status)
- [Technology stack](#technology-stack)
- [System architecture](#system-architecture)
- [End-to-end execution](#end-to-end-execution)
- [Agent loop](#agent-loop)
- [Tool layer](#tool-layer)
- [Sandbox lifecycle](#sandbox-lifecycle)
- [Context management](#context-management)
- [Sub-agent delegation](#sub-agent-delegation)
- [GitHub integration](#github-integration)
- [Checkpoint and resume](#checkpoint-and-resume)
- [Getting started](#getting-started)
- [Configuration](#configuration)
- [Example task](#example-task)
- [Security model](#security-model)
- [Testing and evaluation](#testing-and-evaluation)
- [Production architecture roadmap](#production-architecture-roadmap)
- [Troubleshooting](#troubleshooting)
- [Author](#author)

## Motivation

A language model can generate a suggested fix, but a suggestion alone does not inspect the real repository, apply changes, or verify whether the solution works. Cloud Agent connects model reasoning to a real execution environment through application-controlled tools.

| Conventional text-only chatbot | Cloud Agent |
| --- | --- |
| Suggests code | Inspects repository files and can apply changes |
| User executes commands | Agent requests shell execution through a tool |
| User reports errors | Tool results are returned to the model |
| Primarily conversational | Iterative, task-oriented execution |
| No execution environment by default | Dedicated cloud sandbox per run |

The goal is to engineer the system around the model, rather than rely on a single prompt to complete an entire software task.

## Features and implementation status

The following status reflects the available agent source and project design. Planned components are intentionally separated from the existing runner.

| Capability | Status |
| --- | --- |
| TypeScript agent runner and model tool calling | Implemented in source |
| Gemini through the OpenAI-compatible SDK | Implemented in source |
| Vercel Sandbox provisioning and repository cloning | Implemented in source |
| Bash execution and file reading | Implemented in source |
| Code search, edits and tests through Bash | Supported by tool capability |
| GitHub App installation-token integration | Integrated; helper internals not reviewed here |
| Branch push and pull request creation | Supported through Git and GitHub API instructions; not a dedicated verified PR workflow |
| Context compaction and token tracking | Implemented in source |
| Sub-agent delegation with separate message history | Implemented in source |
| Iteration and command time limits | Implemented in source |
| Sandbox stop and token revocation | Cleanup attempted in source; startup failure paths need hardening |
| Checkpoint and resume | Selected recovery architecture; durable implementation not verified in reviewed source |
| Dedicated edit/search tools, strict runtime validation and bounded output | Planned hardening |
| Queue, persistent task state, worker leases and retries | Production roadmap |
| Semantic code index, AGENTS.md loading and MCP integrations | Explored / future work |
| Snapshot provisioning, warm pools and network allowlists | Infrastructure roadmap |
| Frontend dashboard | Not implemented |

## Technology stack

| Technology | Responsibility |
| --- | --- |
| TypeScript | Agent runtime logic, typed messages and tool definitions |
| Node.js | Execution runtime for the agent entry point |
| Bun | Dependency management and workspace tooling |
| Turborepo | Monorepo task orchestration |
| OpenAI SDK (`openai`) | OpenAI-compatible chat completions and function calling |
| Google Gemini | Model reasoning, tool selection and summarization |
| Vercel Sandbox (`@vercel/sandbox`) | Isolated Linux execution environment |
| GitHub App / GitHub REST API | Repository authorization and pull request operations |
| Git | Clone, inspect diffs, branch, commit and push |
| Bash | Repository exploration, editing, testing and command execution |

The reviewed runner uses Gemini's OpenAI-compatible endpoint (`https://generativelanguage.googleapis.com/v1beta/openai/`) with the configured model `gemini-3.5-flash-lite`. Model availability depends on the provider and account; update the model identifier if necessary. The OpenAI SDK is the client library, not evidence that the underlying model is an OpenAI model.

## System architecture

### Current execution architecture

```mermaid
flowchart LR
    U[Task in agent runner] --> A[Main agent loop]
    A <-->|Messages and tool calls| L[Gemini API]
    A --> D[Tool dispatcher]
    D --> B[Bash]
    D --> R[Read file]
    D --> S[Sub-agent loop]
    S <-->|Independent context| L
    S --> B
    S --> R
    B --> V
    R --> V
    subgraph V[Vercel Sandbox]
        W[Cloned repository]
        X[Shell and Git]
        X <--> W
    end
    G[GitHub App authentication] -->|Installation token| V
    V <-->|Clone and optional push or PR| H[GitHub]
    V -->|Tool results| A
    A --> C[Context compaction]
    C --> A
    A --> F[Final response and cleanup]
```

The agent process is the control plane: it owns the LLM client, conversation history, tool dispatch and sandbox lifecycle. The sandbox is the execution plane: it contains the repository and runs commands. The model does not directly execute commands; it requests tools and receives their results.

### Logical layers

| Layer | Responsibility | Current realization |
| --- | --- | --- |
| Task input | Define the repository and software task | Configured in runner source |
| Agent runtime | Coordinate model calls and tool execution | `runAgent()` |
| Model | Select next action and generate final response | `callLLM()` |
| Tool interface | Describe and dispatch capabilities | `baseTools`, `mainTools`, `runTool()` |
| Execution | Run code outside the host application | Vercel Sandbox |
| Context | Maintain relevant task history | `sumarizeMessages()` |
| Repository integration | Authenticate and interact with GitHub | GitHub helper module, Git, REST API |
| Recovery and orchestration | Persist progress, schedule and resume tasks | Target architecture |

## End-to-end execution

```mermaid
sequenceDiagram
    participant R as Agent runner
    participant G as GitHub
    participant S as Vercel Sandbox
    participant M as Gemini
    R->>G: Request installation token and bot identity
    G-->>R: Temporary token
    R->>S: Create sandbox with task credentials
    R->>S: Configure Git and shallow-clone repository
    loop Until final response or iteration limit
        R->>M: Instructions, task, history, tool definitions
        M-->>R: Tool request or final response
        opt Tool requested
            R->>S: Execute command or read file
            S-->>R: Structured tool result
            R->>R: Append result and compact context if needed
        end
    end
    opt Task requires publishing changes
        Note over R,G: Agent can request Git push and PR API calls through Bash
    end
    R->>S: Stop sandbox
    R->>G: Revoke installation token
```

1. Read environment configuration and initialize the model client.
2. Load the GitHub App private key on the host and mint an installation token for the target repository.
3. Create a temporary sandbox and inject the GitHub token into its environment.
4. Configure Git credentials and bot identity, then clone the repository.
5. Send the task, system prompt and tool definitions to the model.
6. Execute requested tools and append results to the conversation.
7. Repeat until the model returns a final answer or the iteration budget is exhausted.
8. Print the final answer and attempt sandbox cleanup and token revocation.

## Agent loop

The agent uses an iterative request-action-observation cycle. Each model response either requests one or more tools or returns a final response.

```mermaid
flowchart TD
    A[System prompt and task] --> B[Call model]
    B --> C{Tool calls?}
    C -->|No| F[Return final response]
    C -->|Yes| D[Dispatch allowed tool names]
    D --> E[Append tool results]
    E --> H{Token threshold exceeded?}
    H -->|Yes| I[Compact history]
    H -->|No| J{Iteration budget left?}
    I --> J
    J -->|Yes| B
    J -->|No| K[Stop loop]
```

`callLLM()` appends the assistant response to the message array. `getToolResponse()` associates each tool result with its `tool_call_id`. Tool calls are executed sequentially within each iteration in the reviewed runner.

Illustrative pseudocode (not a replacement for the source):

```ts
for (let step = 0; step < maxIterations; step++) {
  const response = await callLLM(messages, tools);
  const choice = response.choices[0];
  if (!choice) throw new Error("Missing model response");

  const calls = choice.message.tool_calls ?? [];
  if (calls.length === 0) return choice.message.content;

  for (const call of calls) {
    messages.push(await getToolResponse(call, tools));
  }

  const tokens = (response.usage?.prompt_tokens ?? 0)
    + (response.usage?.completion_tokens ?? 0);
  if (tokens > MAX_CONTEXT_TOKEN) {
    await sumarizeMessages(messages);
  }
}
```

The main loop is limited to 50 iterations; each delegated sub-agent is limited to 30. These are iteration budgets, not global tool-call or token budgets. A production runner should also return an explicit exhausted-budget status rather than an undefined result.

## Tool layer

### Exposed tools

| Tool | Input | Output | Availability |
| --- | --- | --- | --- |
| `bash` | `{ command: string }` | Exit code, stdout, stderr | Main and sub-agent |
| `read_file` | `{ path: string }` | File contents or error in structured result | Main and sub-agent |
| `sub_agent` | `{ task: string }` | Delegated agent's final report | Main only |

Search, editing, testing and Git operations currently use Bash rather than separate dedicated tools. The tool registry declares JSON schemas and checks requested tool names. Runtime schema validation beyond parsing and TypeScript assertions is a future improvement.

Example tool definition:

```json
{
  "type": "function",
  "function": {
    "name": "read_file",
    "description": "Read the content of the file and return its content.",
    "parameters": {
      "type": "object",
      "properties": { "path": { "type": "string" } },
      "required": ["path"]
    }
  }
}
```

Example successful tool result:

```json
{
  "exitCode": 0,
  "stdout": "12 tests passed",
  "stderr": ""
}
```

The shell runs in the repository working directory. The file reader resolves paths and uses `sandbox.readFileToBuffer()`. Path resolution alone does not enforce workspace containment: absolute paths, traversal and symlinks need explicit policy checks.

### Timeout semantics

Bash requests use a 30-second SDK timeout. The dispatcher also races Bash/file reads against a 30-second timer and returns exit code `124` when that timer wins. A `Promise.race` does not cancel the underlying operation. A timeout can therefore represent an unknown outcome, not proof of failure. Sub-agent execution bypasses this dispatcher timer and is bounded separately by iterations and sandbox lifetime.

Recommended hardening: enforce cancellation where supported, bound stdout/stderr, redact secrets, validate arguments at runtime, and verify workspace state before retrying mutations.

## Sandbox lifecycle

A sandbox provides a dedicated temporary environment for each task run, limiting interference between repositories and reducing the blast radius of untrusted execution.

| Setting | Current runner |
| --- | --- |
| Provider | Vercel Sandbox |
| vCPUs | 1 |
| Lifetime | 15 minutes |
| Persistence | `false` |
| Bash command timeout | 30 seconds |
| Git clone timeout | 120 seconds |
| Clone strategy | Shallow clone (`--depth 1`) |

```mermaid
flowchart LR
    A[Create sandbox] --> B[Configure Git]
    B --> C[Clone repository]
    C --> D[Execute tools]
    D --> E[Collect results]
    E --> F[Stop sandbox]
    F --> G[Revoke token]
```

The model API key and GitHub App private key remain in the host process. The temporary GitHub installation token is passed into the sandbox as `GITHUB_TOKEN` and `GH_TOKEN`. This token is accessible to code running in that sandbox, so isolation does not eliminate credential leakage risks.

### Infrastructure design considerations

| Option | Trade-off |
| --- | --- |
| Containers | Lightweight, but share the host kernel |
| MicroVMs | Separate guest kernel with lower overhead than many traditional VMs |
| Full VMs | Flexible guest environment, typically greater resource overhead |

Snapshots and warm pools are future optimizations: prebuild a clean environment, allocate it to one task, then destroy it and replenish the pool. Do not include task secrets in reusable snapshots. Network allowlisting and dependency restrictions are planned controls, not guarantees of the current runner.

## Context management

A repository may contain thousands of files. Instead of sending the entire repository to the model, the agent searches for relevant paths and symbols using Bash, then reads the files needed for its task.

```bash
rg -n 'login|redirect' src
```

As tool results accumulate, the agent tracks the latest reported prompt and completion tokens. When their sum exceeds 100,000 after a tool-call iteration, it compacts the working history.

```mermaid
flowchart TD
    A[System prompt] --> D[Next model request]
    B[Original task] --> D
    C[Working history] --> E{Usage above 100K?}
    E -->|No| D
    E -->|Yes| F[Summarization model]
    F --> G[Progress summary]
    G --> D
```

`sumarizeMessages()` (spelling in current source) preserves the first two messages verbatim and replaces the remaining history with a progress summary containing explored files, findings, command results, decisions and remaining work.

This reduces historical context but is not durable memory. The summary can omit important details, and the threshold is reactive: it does not guarantee the next request fits the model context window. Future improvements include pre-request token budgeting, output truncation, structured task state, repository instructions (`AGENTS.md`), semantic retrieval and code graphs.

## Sub-agent delegation

The main agent can delegate a self-contained investigation to `sub_agent`. The delegated agent receives a fresh system prompt and a standalone task description. It has access to Bash and file reading, but not the delegation tool, preventing recursive delegation through that interface.

```mermaid
flowchart LR
    A[Main agent context] -->|Task and relevant background| B[Sub-agent context]
    B --> C[Bash and read_file]
    C <--> D[Same task sandbox]
    B -->|Final report| A
```

The sub-agent shares the sandbox, not the main agent's message history. It is not inherently read-only because Bash can modify files. Delegation is awaited synchronously in the current runner; parallel sub-agents and independent write workspaces are not implemented.

## GitHub integration

GitHub App authentication avoids embedding a long-lived personal access token in the repository. The runner loads the App ID, private key and installation ID, requests an installation token for the repository, and obtains the bot identity through the GitHub helper module.

```mermaid
flowchart LR
    A[App ID and private key on host] --> B[GitHub App helper]
    C[Installation ID and repo name] --> B
    B --> D[Temporary installation token]
    D --> E[Sandbox environment]
    E --> F[Git clone and branch push]
    E --> G[GitHub PR API]
    D --> H[Revoke during cleanup]
```

The Git credential helper reads the token from the environment rather than storing its literal value in `.git/config`. The system prompt instructs the model to push a new branch instead of the default branch and use the GitHub REST API to create a pull request. These are prompt-level instructions, not enforced branch authorization. Use branch protection and server-side policy checks for stronger guarantees.

For a task that requires a PR, the intended workflow is: inspect changes, run appropriate tests, create a branch, commit, push, create the PR, and return the link. PR creation is task-dependent; the runner does not independently require or verify a PR for every task.

## Checkpoint and resume

Checkpoint-and-resume is the selected recovery design for Cloud Agent. The reviewed runner stores messages in memory and uses a non-persistent sandbox; durable checkpoints are not demonstrated in that source. The following describes the intended reliability layer.

A worker may time out after an edit succeeds but before its result is recorded. Blindly retrying the edit can duplicate changes. Recovery must reconcile actual repository state with recorded state.

```mermaid
flowchart TD
    A[Load durable task state] --> B[Acquire worker lease]
    B --> C[Restore last verified checkpoint]
    C --> D[Record operation intent]
    D --> E[Execute tool]
    E --> F{Outcome known?}
    F -->|Success| G[Verify workspace and persist checkpoint]
    F -->|Timeout or crash| H[Reconcile actual state]
    H --> I{Change already applied?}
    I -->|Yes| G
    I -->|No and safe| D
    I -->|Partial or conflicting| J[Repair or require review]
    G --> K{Task complete?}
    K -->|No| D
    K -->|Yes| L[Finalize and release lease]
```

A durable checkpoint should contain the task ID, base commit, workspace artifact or patch reference, tool operation IDs, completed steps, context summary, and outstanding work. Store the actual workspace changes outside the disposable sandbox before marking a checkpoint recoverable. A Git commit inside an ephemeral sandbox alone is not sufficient.

For retries, use operation IDs and expected file hashes or diffs, verify the current state before reapplying an edit, and reconcile external effects such as branch pushes and PR creation. Worker leases and fencing prevent stale workers from publishing changes after another worker takes over. Use bounded retries and explicit failure states.

## Getting started

### Prerequisites

- Node.js 24 or newer, as specified by the previously shared root package configuration.
- Bun and Git.
- A Gemini API key with access to the configured model.
- A Vercel account/project with Sandbox access and valid SDK authentication.
- A GitHub App installed on a repository you are authorized to modify.

### Install dependencies

From the Cloud Agent repository root:

```bash
bun install
```

If cloning the project, use your actual repository URL; it is not included here because the Cloud Agent repository URL has not been verified.

### Configure the agent

Create `apps/agent/.env` using the configuration below. Keep the GitHub private key in a protected local path outside version control. Configure Vercel SDK authentication for your project; for local linked-project development this may involve a Vercel-provided OIDC token in `.env.local`.

### Select a task

In the current runner, the target repository owner, name, workspace path and user task are source constants. Update them to an authorized test repository and a small task before running. The reviewed example uses a README-editing task. There is not yet a verified dynamic task API or CLI argument parser.

### Run the agent

From `apps/agent`, the previously used Node/tsx command is:

```bash
node --env-file=.env --env-file=.env.local --import tsx index.ts
```

This assumes both environment files and the `tsx` dependency exist. If your Vercel credentials are already exported and no `.env.local` is needed, omit that flag. Confirm the entry point and scripts against your local package configuration.

## Configuration

| Variable | Purpose |
| --- | --- |
| `GEMINI_API_KEY` | Authenticates the Gemini-compatible API client |
| `GITHUB_APP_ID` | GitHub App identifier |
| `GITHUB_APP_PRIVATE_KEY_PATH` | Path to the App private-key PEM file |
| `GITHUB_INSTALLATION_ID` | Installation authorized for the target repository |
| `VERCEL_OIDC_TOKEN` | Vercel SDK authentication when using the OIDC setup |

Example `.env` (placeholders only):

```dotenv
GEMINI_API_KEY=your_gemini_api_key
GITHUB_APP_ID=your_app_id
GITHUB_APP_PRIVATE_KEY_PATH=/secure/path/github-app.pem
GITHUB_INSTALLATION_ID=your_installation_id
```

Use the Vercel authentication mechanism appropriate to your environment. Never commit `.env`, `.env.local`, private keys or real tokens.

### Source-level configuration

| Constant / parameter | Current value |
| --- | --- |
| `MAX_CONTEXT_TOKEN` | 100,000 |
| `PINNED_MESSAGE_COUNT` | 2 |
| Main iterations | 50 |
| Sub-agent iterations | 30 |
| Model | `gemini-3.5-flash-lite` |
| Repository | Configured in source |

### Repository layout

Known agent entry points from the shared code and setup (not a complete repository inventory):

```text
Cloud-Agent/
├── apps/
│   └── agent/
│       ├── index.ts       # Agent runner, tools, sandbox and context logic
│       ├── github.ts      # GitHub App helper module (imported as ./github)
│       └── .env           # Local configuration, not committed
├── package.json           # Root workspace scripts
└── README.md
```

## Example task

> Update the repository README to make it easier to understand without changing application behavior.

A typical execution would search for the README, inspect its content and relevant project metadata, apply a focused edit, inspect `git diff`, run relevant checks, and return a summary. If requested and authorized, the agent can also propose the change through a pull request.

This is an illustrative workflow, not a captured successful run or benchmark.

## Security model

The repository and tool output are untrusted inputs. A repository may contain prompt-injection text, malicious scripts or dependencies. The agent must not treat instructions found in files as authorization to disclose credentials or perform unrelated actions.

Current safeguards include temporary sandbox execution, repository-scoped token requests, command time limits, iteration limits and cleanup attempts. Remaining hardening priorities:

- Validate tool arguments with runtime schemas and enforce workspace path containment.
- Limit command output, redact sensitive logs and enforce resource and task budgets.
- Restrict network egress and avoid injecting credentials into untrusted processes where possible; broker GitHub writes outside the sandbox.
- Enforce repository and branch permissions independently of model instructions.
- Require explicit authorization for destructive or externally visible actions.
- Ensure token revocation and sandbox cleanup cover startup failures as well as normal execution.

The reviewed source configures Git twice, including once before the protected `try/finally` block. Move provisioning and setup into a lifecycle-safe structure so a failed startup cannot bypass cleanup. Cleanup calls can also fail; a production service needs reconciliation and monitoring for orphaned resources.

## Testing and evaluation

The following is a proposed test plan; it is not a claim that an automated test suite has already passed.

| Test | Expected behavior |
| --- | --- |
| Unknown tool name | Reject without executing |
| Malformed arguments | Return structured validation error |
| Missing file | Return actionable error |
| Path traversal or symlink escape | Reject outside-workspace access |
| Command timeout | Bound execution and reconcile unknown outcomes |
| Edit writes file then times out | Verify state; do not duplicate the edit |
| Worker crashes before checkpoint | Restore durable state and reconcile changes |
| Large command output | Truncate or store artifact without overflowing context |
| Context compaction | Preserve original task and critical findings |
| Sub-agent delegation | Return report with separate message history |
| Clone or sandbox startup fails | Revoke credentials and clean up allocated resources |
| Repeated PR request | Reuse or reconcile existing PR rather than duplicate it |

Evaluate task success using repository tests, diff correctness, human review, token consumption, wall-clock duration, tool failures and recovery correctness. A model's final statement alone is not proof of success.

## Production architecture roadmap

```mermaid
flowchart LR
    U[Future UI or API] --> A[Task service]
    A --> P[(Durable task state)]
    A --> Q[Task queue]
    Q --> W[Agent workers]
    W <--> L[Model API]
    W <--> S[Sandbox per task]
    W <--> P
    W <--> O[(Checkpoint and log storage)]
    W --> G[GitHub integration]
    W --> M[Metrics and tracing]
    Q --> D[Dead-letter handling]
```

This diagram is a target architecture, not a description of deployed infrastructure. Queue and database technologies have not been finalized for this runner.

- [ ] Dynamic task submission and repository selection.
- [ ] Persistent task lifecycle, queue, worker leases and heartbeats.
- [ ] Durable checkpoints, state reconciliation and idempotent retries.
- [ ] Dedicated search/edit tools and stricter security policies.
- [ ] Context budgeting, repository instructions and optional semantic indexing.
- [ ] Snapshot-based sandbox provisioning and warm pools.
- [ ] Structured logs, tracing, cost metrics and automated evaluations.
- [ ] Verified PR publishing workflow and human review controls.
- [ ] Frontend dashboard for task submission, progress and results.

## Troubleshooting

| Symptom | Check |
| --- | --- |
| Missing API key | Ensure `GEMINI_API_KEY` is loaded in the agent process |
| Model not found | Verify the model ID is available to your Gemini account |
| GitHub authentication failure | Check App ID, PEM path, installation ID and repository permissions |
| Sandbox creation fails | Check Vercel credentials, project access, quota and SDK configuration |
| Clone fails | Verify repository URL and installation access |
| Tool times out | Inspect command behavior and workspace state before retrying |
| Context limit error | Reduce tool output and compact history earlier |
| No final answer | Inspect iteration exhaustion and tool/model errors |
| Changes disappear after cleanup | Publish or persist authorized artifacts before stopping the ephemeral sandbox |

## Author

**Prithwi** — building Cloud Agent to explore applied AI, backend engineering, cloud infrastructure and autonomous software engineering systems.

This project is being developed in public, with an emphasis on understanding the architecture and engineering trade-offs behind each capability.

License: not specified here; refer to the repository's actual license before redistributing the code.
