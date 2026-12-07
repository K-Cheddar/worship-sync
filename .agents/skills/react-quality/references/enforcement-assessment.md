# Client Quality Enforcement

Use this reference to distinguish existing enforced checks from contextual review judgment. Verify the scripts and workflow if their configuration changes.

| Check | Current enforcement | How to use it |
| --- | --- | --- |
| React hooks, Testing Library, and Jest lint rules | Enforced by the client ESLint configuration. | Let one applicable lint run validate changes; do not add duplicate manual rules or repeat the same command through multiple skills. |
| Client TypeScript | An explicit check is exposed by the client package and run by the main Checks workflow. | Treat its CI result as a gate when that workflow runs. A Vite build alone does not establish type correctness. Use AGENTS.md for general check selection. |
| Type-aware ESLint rules and broad no-any enforcement | Not currently described as required gates here. | Add only after checking repository evidence, configuration noise, and the boundary it would protect. |
| Ownership, synchronization, async lifetime, and persisted-write rules | Contextual and data-store-specific. | Keep their failure mechanisms in the relevant skills and regression tests; generic lint cannot establish these contracts. |

General test, verification, CI, and package-script policy belongs to AGENTS.md. This reference documents client-specific quality gates, not a command sequence required for every React task.
