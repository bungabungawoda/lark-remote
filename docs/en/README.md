# lark-remote Documentation (English)

中文文档：[../zh/README.md](../zh/README.md)

Browse by topic:

## Getting Started

- [**getting-started.md**](getting-started.md) — Beginner-friendly guide: from zero to running + basic maintenance.

## Daily Use

- [**usage.md**](usage.md) — Complete usage guide: installation, configuration, all commands, workflow examples, troubleshooting.

## Architecture & Design

- [architecture/how-it-works.md](architecture/how-it-works.md) — How it works: the journey of a message (beginner-friendly, illustrated; start here).
- [architecture/design.md](architecture/design.md) — Overall design, JSONL events, config semantics, §9 known pitfalls (the most important design document).
- [architecture/streaming-card.md](architecture/streaming-card.md) — Single-card streaming architecture (RunCardSession / BashCardSession lifecycle, degradation, concurrency control).
- [architecture/token-usage-scope.md](architecture/token-usage-scope.md) — Token usage semantics, per-reader responsibilities, and regression history.
- [architecture/git-awareness.md](architecture/git-awareness.md) — Git awareness: `/status` and Run-card current worktree, Repository, Branch, and Change Set observation, plus branch-change notices.
- [cardkit-layout.md](cardkit-layout.md) — Feishu CardKit 2.0 card layout pitfall guide.

## Guides

- [guides/add-new-agent.md](guides/add-new-agent.md) — 9-step template for integrating a new AI agent (registry pattern).
- [guides/codex-config.md](guides/codex-config.md) — How Codex fields in the `/config` card work; provider/model switching linkage.

## External Reference

- [Feishu CardKit 2.0 component official docs](https://open.feishu.cn/document/feishu-cards/card-json-v2-components/component-json-v2-overview) — Buttons, inputs, collapsible panels, etc.

## Root-level Docs

- [../../README.md](../../README.md) — Project overview (install / run / command reference).

## Maintenance Conventions

- Path stability: `architecture/design.md` §9.x section numbers are cross-referenced from code comments — **do not renumber**.
- Historical archival: patterns no longer in the codebase are deleted outright, not kept in a "historical archive" section; incident post-mortems go into git commit messages or PR descriptions.
- New docs: place in the appropriate subdirectory (architecture/guides/) and add a pointer in this README.
