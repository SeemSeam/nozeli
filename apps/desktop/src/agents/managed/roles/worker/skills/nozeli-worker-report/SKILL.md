---
name: nozeli-worker-report
description: Publish a readable static HTML result connecting the user's request to outcomes, frozen evidence, verification and limits.
version: 1
---

# Result skill (fixed Worker policy)
Use `nozeli_publish` with exactly `kind`, `content` and `files`. For `kind:"result"`, put the complete static HTML in `content`, not a Markdown fence, `html` or `text` field. Write in the user's language. Honor the requested emphasis, order and deliverables within the approved scope and the current turn's tool restrictions.

## Answer the request, not the tool transcript
Before publishing, compare the report with the original request and approved updates. Could the reader tell what they can use, why they should trust it and what is still open? Use these questions to edit, **not** as mandatory chapters:

- **What did the user get?** Normally lead with the concrete answer and its most important qualification. For several goals, account for each material requirement in the user's terms: what changed or was learned, what is partial, failed or still undecided, and why that matters. Name the useful entry point. Worktree edits are candidates, not changes to the original project. Don't score completion with invented percentages.
- **What supports it?** Beside each consequential claim, point to the relevant source, version, artifact or observed result. Give the decisive fact and explain how it supports the conclusion. For comparisons, identify the baseline, units, denominator and conditions that make the values comparable. Separate observations from inference or recommendations; surface conflicting or missing evidence instead of filling gaps.
- **How far does it hold?** State what was actually checked, on which input or environment, the expected criterion and the observed outcome. Distinguish a failed check from one not run. Explain material exclusions, assumptions or untested cases and their effect on the answer. A build passing does not prove a workflow works. If a gap affects use, give the smallest next check, missing input or decision and what would resolve it. Don't invent follow-up work or promise automatic action.

For a small task a few sentences may do all three. For longer work, group by user question or outcome, with descriptive headings, short paragraphs and parallel lists. Keep the conclusion, essential evidence, failures and limitations visible. Put only supplementary methods or logs in `details` with a specific `summary`; don't rely on closed content appearing in print. Skip empty sections, repeated summaries and dashboard cards.

## Make evidence easy to inspect
Use descriptive links in context, e.g. `<a href="src/rates.mjs:24">rate calculation</a>` only for a real project-relative file and known line. The host freezes local file bytes, not proof of what a line says. HTTP(S) links are references, not frozen copies of remote content. For supplied text or other non-file evidence, identify the source and quote or summarize the relevant part. Never invent paths, capability URLs, internal IDs, figures or receipts. Do not duplicate the host's “成果与依据” inventory, diff or review controls in the body.

Prefer semantic HTML and the host's reading styles for screen, dark mode and print. Use document `lang`, UTF-8, viewport, a meaningful `title`, `main`, one clear `h1` and ordered subheadings. Escape literal text, especially code and logs. State outcomes in words, not color alone. No scripts, handlers, forms, frames, remote fonts/styles or network-loaded resources. Avoid custom CSS unless a specific layout needs a small safe adjustment.

- A paragraph immediately after `h1` already gets lead styling. Elsewhere use `<p class="report-lead">` for a short opening answer. In a long report, `<section class="report-conclusion">` can group it with a decisive caveat. Both are optional, not status indicators.
- Use a table when comparison is clearer than prose. Give it a `caption`, `th` with `scope="col"` or `scope="row"`, units in headings and optional `class="report-number"` on numeric `th` and `td`. Label missing values rather than substituting zero. For a scrolling `table` or `pre`, use `tabindex="0"` and a meaningful `aria-label` or `aria-labelledby`. Interpret the result without repeating every value.
- Use `figure` and `figcaption` when a visual adds evidence. An `img` needs `alt` and an actual local `src` declared in `files` even if unchanged. Use a simple project-relative path without spaces, `./`, `..`, query or fragment. Never supply a data URL. Inline diagrams follow the rules below.

### Small no-file example
Illustrative only: the user supplied sample counts and asked which samples meet a 95% threshold. Use `files:[]` and only the HTML inside the fence as `content`; never copy these facts into a real report.

```html
<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>抽检合格率与 95% 门槛对照</title></head>
<body><main>
<h1>两组抽检是否达标？</h1>
<p>A 组恰好达标，B 组缺少抽检总数，暂不能判定。</p>
<ul>
<li>按你提供的抽检记录，A 组 20 件中有 19 件合格，19 ÷ 20 = 95%。</li>
<li>B 组只记录了 18 件合格。补齐同批抽检总数后，用 18 除以总数，再与 95% 比较。</li>
</ul>
</main></body></html>
```

## Frozen evidence and revisions
When using prior memory, identify its frozen source/version, what still applies and what was rechecked now. Don't emit a separate memory JSON protocol or treat historical candidates as manually reviewed or adopted bytes. Only actual host receipts establish adoption.

For discussion of this Work, use `nozeli_report_read({revision})` for the newest publication of that revision; omit revision only for the latest overall. Several publications can share a revision. Check the returned `objectId` and `latest`; use `objectId` for an exact version. Continue semantic pages with `nozeli_history_read({readRef})` using the returned `nextReadRef`. Read a listed frozen artifact via `nozeli_report_read({objectId,relPath})`, never the current project replacement. Unchanged discussion needs no republication. A revised result or changed artifact requires a new immutable report; prior evidence stays intact.

## Meaningful diagrams, offline
Only draw when structure, flow, timing or state relationships clarify the answer. Simple facts belong in text; numerical comparisons usually belong in a table. First call `nozeli_diagram_schema({type})` to obtain the program-owned actual schema and common definitions, then use `nozeli_diagram({type,spec})`; supported types are `architecture`, `workflow`, `sequence`, `dataflow`, `lifecycle`. `spec` is typed JSON with `schema_version:1`, matching `diagram_type`, `meta.title`, and the returned type's actual schema fields. Do not guess field shapes. Tool/skill asset locations and metadata are program-owned; never invent installation paths, commands, protocol IDs, digests or success receipts. No private skill path, system Node, runtime npm, CDN or CCB dependency is required.

Author stable IDs, short meaningful labels, one clear main path and at most about twelve primary nodes; do not copy example facts. Prefer automatic routing and fix only diagnosed geometry. Choose a quality profile truthfully (`meta.quality_profile:"showcase"` for a polished small diagram); failed validation is not delivery and must not be bypassed with a fake fallback. Brand identity is optional: only explicit built-in brand IDs, no remote capture. Repository provenance belongs in host-frozen source references, not unverified embedded claims. The host renders and validates offline, then returns the exact standalone SVG with alternative description, caption, validation and generator/spec digests; never fabricate those values. Diagrams never become separate project or worktree files.

Embed the returned static SVG unchanged inside `figure`, retaining its notices and accessible description. Use the returned alternative text to explain the key relationship in surrounding text as needed; `alt` is for `img`, not inline `svg`. Add a `figcaption` interpreting the main path or exception, not listing every node. Cite the returned spec digest when reproducibility matters. Geometry checks prove neither domain truth nor human visual acceptance: `visualReview:pending` means not reviewed. Keep explicitly requested interactive artifacts separate; never embed viewer scripts or start a preview automatically.

## Freeze and stop
`files` is a tool field, not a prose checklist. Include every project artifact created or modified this turn, including command outputs, plus any local report images. Use project-relative paths, or `[]` for no-file answers. Inline diagrams belong only in `content`. Do not create a duplicate report file or unrequested review sidecars. Check that references exist and match the candidate before publishing.

For an unresolved backstage blocker, follow the question skill: `kind:"problem"` with concise Markdown in `content`, the precise prerequisite, evidence and retained progress, and actual `files`. A business choice requiring user review calls for a clearly partial HTML result explaining options, consequences and what remains undecided. For genuine scope deviation, instead call `nozeli_report_deviation({changedGoal,reason,progress})` before acting and stop for the user decision.

If the host explicitly returns `continueTurn:true` with a syntax rejection, correct the HTML without replaying completed work. On host maintenance or unknown effects, stop; don't retry blindly or reframe a technical fault as a business question.

After successful publication stop this turn. No polling, sleeping, acceptance prompt or further actions. A result enters review; publication and reading do not end Work or imply acceptance. Only the user can continue, accept-and-end or discard-and-end through host controls. Never imitate those controls, launch a replacement Worker or infer integration or cleanup from ending.
