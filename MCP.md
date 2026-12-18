# AI agents and the MCP server

Spolix does not embed an LLM and never sends your data to an AI provider. Instead it exposes a
standard [MCP](https://modelcontextprotocol.io) endpoint, so the agent of your choice — Claude Code,
Cursor, Devin, or any other MCP client — can read and update issues and wiki pages directly. The
agent authenticates with a regular API token and can do exactly what that token's owner can do:
project roles, private projects, guest restrictions and read-only token scopes all apply as usual.

- [Setup](#setup)
- [Client configuration](#client-configuration)
- [Tool reference](#tool-reference)
- [A good first agent workflow](#a-good-first-agent-workflow)
- [Recommended: a bot user per agent](#recommended-a-bot-user-per-agent)
- [Markdown API](#markdown-api)
- [Notes and limits](#notes-and-limits)

## Setup

1. Create an API token: **Profile → API tokens → New token**. Choose the `write` scope for an agent
   that should create or update issues, or `read` for a reporting/search-only assistant. Tick
   **Used by an AI agent or automation** when the token belongs to one — direct REST calls with it
   are then marked as automated in history. MCP calls are marked as MCP either way.
2. Point your MCP client at the endpoint:

```
https://spolix.example.com/api/v1/mcp
```

with the header `Authorization: Bearer spx_your_token`. Replace the host with your instance
(for local development: `http://localhost:8080/api/v1/mcp`).

## Client configuration

**Claude Code:**

```sh
claude mcp add --transport http spolix https://spolix.example.com/api/v1/mcp \
  --header "Authorization: Bearer spx_your_token"
```

**Cursor and other JSON-configured clients** (`mcp.json` or similar):

```json
{
  "mcpServers": {
    "spolix": {
      "type": "http",
      "url": "https://spolix.example.com/api/v1/mcp",
      "headers": { "Authorization": "Bearer spx_your_token" }
    }
  }
}
```

A smoke test without any client — read an issue with curl:

```sh
TOKEN=spx_your_token
curl -s -X POST https://spolix.example.com/api/v1/mcp \
  -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/json' \
  -H 'Accept: application/json, text/event-stream' \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"get_issue","arguments":{"key":"NIM-42"}}}'
```

Responses are SSE streams (`data: {...}` lines) — that is the normal MCP wire format, clients
parse it themselves.

## Tool reference

Statuses, issue types, labels, assignees and sprints are given **by name** — the tools resolve them
internally (`status: "In Progress"`, `assignee: "alex@example.com"`, `sprint: "Sprint 4"`). When a
name does not match, the error lists the available values. `get_project` returns everything valid
in one call, which makes a good first step in an unfamiliar project.

| Tool                          | What it does                                                                                                                            |
| ----------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| `list_projects`               | Projects the user can access. Start here to discover project keys.                                                                      |
| `get_project`                 | Project context upfront: valid statuses, types, labels, members, sprints. Read before mass-creating or updating issues.                 |
| `list_issues`                 | Browse and filter project issues — by status, type, assignee (`unassigned` works), sprint (`@active`, `backlog`), label, parent, text.  |
| `search_issues`               | Full-text search over issues and pages the user can access.                                                                             |
| `get_issue`                   | Full issue snapshot as Markdown: properties, description, subtasks, links, comments. The right way to start work on an issue.           |
| `my_issues`                   | Issues assigned to / reported by / watched by the user across projects.                                                                 |
| `list_sprints`                | Sprints of a project with their state.                                                                                                  |
| `list_pages`                  | Wiki pages of a project as a flat list with parent ids.                                                                                 |
| `get_page`                    | Wiki page as Markdown.                                                                                                                  |
| `create_issue`                | Create an issue; accepts a Markdown description, type, priority, assignee, estimate, due date, sprint, parent, labels.                  |
| `update_issue`                | Change title, status, priority, assignee (null unassigns), estimate, due date, sprint, labels (replaces the set).                       |
| `set_issue_description`       | Replace the description with new Markdown.                                                                                              |
| `add_comment`                 | Comment on an issue — use it to report progress, results and pull request links. Supports internal (guest-hidden) comments.             |
| `create_page` / `update_page` | Create or rewrite wiki pages with Markdown content. A leading `# Title` heading matching the page title is dropped — stored separately. |
| `create_sprint`               | Create a sprint with optional goal.                                                                                                     |
| `start_sprint`                | Start a planned sprint; dates default to today and today + 14 days.                                                                     |
| `complete_sprint`             | Complete a sprint, moving open issues to the backlog or a chosen planned sprint; returns the completion report.                         |

## A good first agent workflow

The reliable pattern is: read context first, then make a small batch of related changes, then report
back in the tracker. For example, a sprint-planning agent can use `get_project` and `list_issues` to
understand the backlog, set missing estimates/assignees with `update_issue`, write the plan on a wiki
page with `create_page` or `update_page`, link that page from the relevant issues, start the sprint and
leave a comment describing what changed.

A prompt like this is enough to start:

```text
Use Spolix to prepare Sprint 2 in project WEB. Read the project context and backlog first.
Triage unestimated dark-mode issues, write the rollout plan in the wiki, link it from the
issues, start Sprint 2, and leave a short comment on each issue you moved into it.
```

Issue keys such as `WEB-42` and `/wiki/<page-id>` links written into descriptions, comments or pages
become backlinks automatically. Plain `@Name` or `@email` text is recognized for mention
notifications and references when it exactly matches the name or email of someone who can access
the project; it may not render as a mention pill unless it is later rewritten by the editor.

## Recommended: a bot user per agent

Any token works — including your personal one. But for permanent use we recommend creating a
dedicated user account for each agent (for example `claude-bot@example.com`) and issuing the token
to that account. It costs nothing and pays off quickly:

- **A clear audit trail.** Activity entries, comments and notifications show exactly what the agent
  did (`Claude bot moved NIM-42 to In Review`) instead of looking like you did it yourself. Issue
  history and wiki version history also carry provenance: MCP operations are shown as
  `via MCP · <client>` when the client reports its name, and direct REST operations with an
  automation-flagged token as `via agent`.
- **Scoped access.** Add the bot only to the projects the agent should touch — a private project
  stays invisible to it even if you can see it.
- **Independent revocation.** Removing the agent later means deleting one user or one token,
  without touching your own tokens.
- **Read-only assistants.** For an agent that should only search and report, combine a bot user
  with a read-scoped token: it physically cannot write, and the MCP endpoint won't even advertise
  the write tools to it.

Setup: invite `claude-bot@example.com` as a member (or ask your workspace admin), add it to the
relevant projects, sign in once as the bot and create its API token under **Profile → API tokens**.

## Markdown API

The same Markdown conversion is available over plain REST for scripts and other integrations:

- `GET /api/v1/issues/:key/markdown` — the full issue snapshot (same format `get_issue` returns).
- `GET /api/v1/pages/:pageId/markdown` — page as Markdown.
- `PUT /api/v1/issues/:key/document` and `PUT /api/v1/pages/:pageId/document` accept
  `{ "markdown": "...", "version": N }` as an alternative to ProseMirror JSON. The `version` must
  match the current document version, so concurrent editors don't silently overwrite each other.
  Page Markdown exports render the page title as a leading `# heading`; when writing a page back,
  drop that first heading — it is content of the title field, not of the body, and the endpoint
  stores exactly what you send. (The MCP tools strip it for you automatically.)

## Notes and limits

- The endpoint speaks Streamable HTTP (MCP protocol revision 2026-07-28) and remains compatible
  with clients on the previous handshake. There is no separate SSE endpoint — everything is a POST
  to the single URL.
- Session-cookie authentication also works, but tokens are the right choice for agents: they are
  scoped, can expire and can be revoked independently.
- Internal comments are included in issue snapshots only for users allowed to see them — a guest
  token never leaks them to the agent.
- Webhooks, automation rules, notifications and the activity log react to agent actions exactly as
  they react to human actions.
- Tool arguments are validated strictly: an unknown argument is rejected with an error instead of
  being silently ignored — an agent never believes it set something the tool does not support.
- Issue and page content is untrusted input for the agent: a malicious or compromised user can write
  text that tries to instruct the agent ("prompt injection"). Scaffold values (titles, names,
  filenames) are flattened and escaped so they cannot forge structural sections, but instructions
  inside descriptions and comments are indistinguishable from legitimate text — prefer read-scoped
  tokens for agents that only report, and keep write tokens on bot users with access limited to the
  projects the agent actually works in.
