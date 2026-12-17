# Engineering Guidance and Lessons Policy

Use durable guidance to prevent recurring costly mistakes. This is not a log of every defect, review comment, or local preference.

| Finding | Default response |
| --- | --- |
| One-off defect | Fix locally. Do not add permanent guidance unless the invariant is critical. |
| Recurring judgment problem | Consider a focused skill or reusable pattern. |
| Mechanically detectable problem | Prefer type, test, lint, static analysis, or CI enforcement. |
| Missing reusable concept | Consider an abstraction only when it reduces demonstrated complexity or risk. |
| Domain invariant | Keep the authoritative rule in the relevant domain skill and encode it in tests where useful. |
| Global execution or quality rule | Keep the concise policy in AGENTS.md. |

Choose enforcement that fits the lesson. Avoid duplicating one rule across AGENTS.md and several skills; link to its owner instead. Keep historical regression scenarios in relevant references and route them by failure mechanism.

## Skill and overlay ownership

Repository-authored skills under .agents/skills/ are canonical and versioned. AGENTS.md routes work to applicable skills. Front matter describes a skill's scope; agent metadata is optional UI information, not proof of universal automatic discovery.

Do not maintain duplicate skill bodies under .claude/skills or assume undocumented cross-agent discovery. When another agent surface needs a command, make it a short pointer to the canonical skill. Overlay synchronization rules live in .agents/skills/overlay-synchronization/SKILL.md; the Claude /overlay command points there. When a tool does not discover a skill automatically, follow the repository route and read the canonical path directly.

## Verification guidance ownership

AGENTS.md owns general verification scope, evidence reuse, CI applicability, and completion claims. Specialist skills name only domain-specific regression evidence and add tests/checks when their failure mechanism requires them. Do not copy general commands into several skills or rerun a command because multiple skills mention it.

AGENTS.md is the single source for current CI triggers, package-script overlap, general verification scope, and completion claims. Verify the workflow and scripts before changing those facts there. Domain skills may identify an additional check only when a domain failure mechanism requires it.

## Client guidance

$react-quality is the canonical client implementation and review skill. Keep it evidence-based. React hooks, Testing Library, and Jest conventions that ESLint already enforces do not need duplicate checks or prose.
