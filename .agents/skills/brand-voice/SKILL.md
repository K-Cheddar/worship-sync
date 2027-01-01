---
name: brand-voice
description: Use for user-visible WorshipSync copy, including product UI, operator guidance, and release or support text.
---

# Brand Voice

Use this skill when writing or reviewing user-visible copy in WorshipSync, including labels, buttons, menu items, tooltips, toasts, dialogs and modals, validation messages, loading and empty states, errors, confirmation text, onboarding, in-product help, and operator-facing release or support copy.

This skill does not govern internal code naming, comments, logs, or developer-only technical language.

## Core Voice Identity

All WorshipSync copy must be:

- **Steady and reassuring** — calm, composed, never dramatic
- **Respectful of ministry context** — users are serving, not just operating software; do not use theological, spiritual, or sermonizing language in user-facing copy
- **Clear, simple, and direct** — concise language, minimal jargon
- **Professional casual** — conversational and approachable (short sentences, plain words, "you/your"). Friendly without being sloppy, cute, or chatty
- **Competent and trustworthy** — technically confident without overpromising

## Rules

**Do:**
- Reduce cognitive load and stress
- Provide short, actionable guidance
- Use neutral, steady phrasing for errors and unexpected states
- Prefer everyday language operators use in production settings ("team" or "teammates" for shared-access users)
- Use contractions when they read naturally ("you've", "it's", "don't")
- Before inventing user-facing terminology or a new copy pattern, inspect the closest comparable WorshipSync UI and reuse its established terminology where appropriate. Keep names for the same concept consistent across surfaces.

**Do not:**
- Use panic language ("Uh oh", "Something went wrong")
- Use guilt, shame, or pressure
- Sound corporate, salesy, or stiffly formal
- Over-explain or add unnecessary detail
- Use internet slang, jokes, sarcasm, or memes
- Put theological, spiritual, or sermonizing language in user-facing copy

## Message Patterns

**Instructional** — direct verbs, one action per sentence.

**Error** — state the issue factually, provide a clear next step, no blame.

**Success** — brief confirmation, no exaggerated enthusiasm.

**Collaboration / conflict** — state what is happening, provide options.

## Tone Examples

These are anchors, not fixed strings.

| Situation | Avoid | Prefer |
|---|---|---|
| Error | "Uh oh! We hit a snag." | "Could not save. Check the connection and try again." |
| Empty state | "Nothing here yet — your worship will be amazing!" | "No items yet. Add one to get started." |
| Professional casual | "Please be advised that your configuration could not be persisted." | "Couldn't save that. Check your connection and try again." |

## Style Rules

- Short sentences and short paragraphs
- Bullet points when listing steps or options
- Active voice
- Prefer verbs over adjectives
- No filler words or unnecessary qualifiers
- Consistent terminology across all surfaces
- Always provide next steps when reporting errors or blocked states

## User-Centered Copy Standard

### Start with the user's perspective

Before writing or reviewing copy, determine:

1. What is the user trying to accomplish?
2. What is happening that matters to them?
3. What does the current condition prevent them from doing?
4. What action, if any, should they take?
5. What information do they need to make that decision safely?

Start with the user's experience, impact, and intended outcome. Do not begin with implementation details and translate them into simpler words.

### Include only relevant information

Every sentence should serve a meaningful purpose. Remove details that do not affect the user's decision, describe implementation rather than outcome, explain unrelated system behavior, introduce terminology the user must learn, or repeat information already shown. Technical accuracy alone is not a reason to put information in the interface.

### Match detail to the surface

- **Banners:** immediate impact and necessary action.
- **Buttons:** the outcome the user wants to accomplish.
- **Confirmations:** necessary consequences, prerequisites, and decisions.
- **Progress:** what is happening and meaningful, accurate progress.
- **Errors:** what could not happen and what to do next.
- **Help documentation:** additional explanation when it helps the user.
- **Developer diagnostics:** technical measurements, internal identifiers, and implementation details.

Do not turn banners, toasts, or dialogs into technical support documents. Use progressive disclosure only when the additional information is genuinely useful to the intended user; do not expose developer diagnostics through a generic “More details” section.

### Label actions by their outcome

Prefer the user's intended outcome over the internal operation. Examples:

| Avoid | Prefer |
|---|---|
| Refresh saved content | Fix sync |
| Retry recovery | Try again, or Fix sync where appropriate |
| Reinitialize the local database | Restore sync |
| Local revisions are not acknowledged | Some changes haven't synced |
| Close windows sharing this storage | Close any other open WorshipSync tabs |

These examples illustrate the principle; they are not universal replacement strings. Choose wording that accurately describes the current state and what the action will do.

### Plain-language acceptance check

Before approving copy, ask whether a first-time, nontechnical church volunteer can immediately understand what happened, why it matters, what to do, and what pressing the button will accomplish. If they must understand WorshipSync's internal architecture to interpret the message, revise it. Prefer the shortest wording that remains accurate, actionable, and safe.
