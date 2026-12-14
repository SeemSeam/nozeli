// Deterministic named test suites for the Nozeli desktop app.
//
// Usage:
//   node tools/test-suites.mjs <unit|integration|smoke|live|default> [--list]
//   node tools/test-suites.mjs affected-integration --plan <plan.json>
//
// affected-integration runs a subset of the integration suite selected by a CI
// plan produced by tools/ci-test-plan.mjs. The plan is validated by
// re-deriving the expected plan from plan.base/plan.head through the same
// planner (mode/suites/integrationFiles/buildSmoke/macosNative must match
// exactly) with head equal to the checked-out git HEAD, and every listed file
// must already be registered in the integration suite above. Validation only
// covers committed history: it cannot speak for uncommitted working-tree
// edits. The subset then runs through the exact preflight, environment
// isolation and node --test runner of the full suite. CI must check out with
// enough history (fetch-depth: 0 or fetch plan.base) for the recomputation.
// - File lists are explicit. No shell globs, no directory discovery: a test joins
//   a suite only by being named here, so `npm test` can never pick up an
//   accidental probe.
// - Missing prerequisites are hard failures with actionable messages. Suites
//   never silently skip files or shrink themselves when something is absent.
// - `live` requires explicit opt-in (NOZELI_TEST_LIVE=1) and only contains
//   deterministic local flows: the bundled native runtime against loopback
//   scripted HTTP. It never loads real accounts and never contacts a paid model.
// - Child processes are spawned portably via child_process.spawn (no shell), so
//   the runner works the same under npm scripts, CI, Xvfb, or a dev shell.
// - `node --test` suites run with --test-concurrency=2 by default (override
//   with NOZELI_TEST_CONCURRENCY) to bound forking and SQLite contention in CI.
// - Real child output is preserved under .test-output/ci/: the child's actual
//   TAP stream for node-test suites ({suite}.tap), raw combined output for
//   script suites ({suite}.log). The runner never recounts or fabricates.

import { spawn, spawnSync } from 'node:child_process';
import { finished } from 'node:stream/promises';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { planForRevisions } from './ci-test-plan.mjs';

const appRoot = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const testsDir = path.join(appRoot, 'tests');

// ---------------------------------------------------------------------------
// Suite membership. Keep sorted. When adding a file, apply the boundaries from
// docs/testing.md:
//   unit         pure logic under plain Node; no real filesystem writes, no
//                child processes, no Git, no Electron, no native runtime.
//   integration  real temporary files/Git/storage under plain Node; every test
//                must create its own isolated mkdtemp root; no GUI, no model
//                provider, no prebuilt private runtime.
//   smoke        actual Electron app: startup, local file open, clean exit.
//                Headless by default; Xvfb compatible; ephemeral ports only.
//   live         actual private Pi SDK owners with deterministic loopback
//                responses; explicit opt-in; no credentials, no network model.
// ---------------------------------------------------------------------------
const SUITES = {
  'windows-managed-cold-archive': {
    description: 'Original cold inspection archives complete observed owner homes, exact native stdio and ledger snapshots with create-only intents, verified copies and UNKNOWN fences; original helpers retained',
    files: ['windows-cold-evidence-archive.test.mjs','windows-cold-settings.test.mjs','windows-cold-model-auth.test.mjs','windows-cold-journal.test.mjs','windows-managed-cold-checkpoint.test.mjs','windows-host-launch-set.test.mjs','managed-explicit-recovery.test.mjs','storage-recovery-batch.test.mjs'],
    runner: 'node-test',
    preflight: [nodeVersionCheck, windowsNativeBuildCheck, windowsProcessBuildCheck],
  },
  'windows-managed-repeat-cold': {
    description: 'Two actual host deaths, complete native generation history and retired carryover, third Controller restart and conflict/UNKNOWN boundaries',
    files: ['windows-repeat-cold.test.mjs','windows-managed-cold-checkpoint.test.mjs','windows-host-launch-set.test.mjs','managed-explicit-recovery.test.mjs','storage-recovery-batch.test.mjs'],
    runner: 'node-test',
    preflight: [nodeVersionCheck, windowsNativeBuildCheck, windowsProcessBuildCheck],
  },
  'windows-managed-cold-handoff': {
    description: 'One-shot original cold custody transfer, exact retired provider recovery and real Controller resident restart; repeated cold recovery remains unsupported',
    files: ['windows-cold-business-receipts.test.mjs','windows-managed-cold-checkpoint.test.mjs','windows-host-launch-set.test.mjs','windows-host-lease.test.mjs','managed-explicit-recovery.test.mjs','storage-recovery-batch.test.mjs'],
    runner: 'node-test',
    preflight: [nodeVersionCheck, windowsNativeBuildCheck, windowsProcessBuildCheck],
  },
  'windows-managed-cold-retirement': {
    description: 'Atomic original host/owner retirement after native cold anchor and business hold, retained generation history and UNKNOWN postchecks; no next-host activation',
    files: ['windows-cold-business-receipts.test.mjs','windows-managed-cold-checkpoint.test.mjs','storage-recovery-batch.test.mjs','managed-explicit-recovery.test.mjs','task-restart-summary.test.mjs'],
    runner: 'node-test',
  },
  'windows-managed-cold-anchor': {
    description: 'Original host native anchor arbitration, reply loss and business hold postchecks; no owner retirement or next-host activation',
    files: ['windows-managed-cold-checkpoint.test.mjs','windows-host-launch-set.test.mjs','windows-cold-business-receipts.test.mjs','windows-host-lease.test.mjs'],
    runner: 'node-test',
  },
  'windows-managed-business-hold': {
    description: 'Original native host/tool/business receipts and atomic interrupted Worker hold with explicit recovery admission gates; no owner adoption',
    files: ['windows-cold-business-receipts.test.mjs','managed-explicit-recovery.test.mjs','task-restart-summary.test.mjs','storage-recovery-batch.test.mjs'],
    runner: 'node-test',
    preflight: [nodeVersionCheck, windowsNativeBuildCheck, windowsProcessBuildCheck],
  },
  'windows-managed-cold-checkpoint': {
    description: 'Native registered-owner cold Job/stdio quiescence and local checkpoint CAS/UNKNOWN; no whole-host launch-set or business adoption',
    files: ['windows-managed-cold-checkpoint.test.mjs','windows-cold-request-reconciliation.test.mjs','windows-host-launch-set.test.mjs'],
    runner: 'node-test',
    preflight: [nodeVersionCheck, windowsNativeBuildCheck, windowsProcessBuildCheck],
  },
  'windows-desktop-managed-roots': {
    description: 'Registered desktop profile/project native managed custody, real storage/history and cross-root execution evidence with explicit cold refusal',
    files: ['windows-desktop-managed-roots.test.mjs'],
    runner: 'node-test',
    preflight: [nodeVersionCheck, windowsNativeBuildCheck, windowsProcessBuildCheck],
  },
  'windows-desktop-multi-surface': {
    description: 'Windows multi-view partial relocation acknowledgement, original reader custody and complete same-surface regression in both hosts',
    files: ['windows-desktop-multi-surface-hosts.mjs'],
    runner: 'script',
    preflight: [nodeVersionCheck, windowsNativeBuildCheck, electronInstallCheck],
  },
  'windows-desktop-same-surface': {
    description: 'Windows same-project original editor, buffer, lease, annotations and cold recovery with cross-project regressions in both hosts',
    files: ['windows-desktop-same-surface-hosts.mjs'],
    runner: 'script',
    preflight: [nodeVersionCheck, windowsNativeBuildCheck, electronInstallCheck],
  },
  'windows-desktop-same-tree-recovery': {
    description: 'Windows same-project metadata/draft/creation recovery with exact native identity, concurrent winners and partial results in both hosts',
    files: ['windows-desktop-same-tree-recovery-hosts.mjs'],
    runner: 'script',
    preflight: [nodeVersionCheck, windowsNativeBuildCheck, electronInstallCheck],
  },
  'windows-desktop-cold-office': {
    description: 'Windows cold Office/PDF/image retained source readers and Office package/snapshot integrity in both hosts',
    files: ['windows-desktop-cold-office-hosts.mjs'],
    runner: 'script',
    preflight: [nodeVersionCheck, windowsNativeBuildCheck, electronInstallCheck],
  },
  'windows-desktop-cold-source': {
    description: 'Windows original source reader protection across whole-process restart, exact identity, retained input and paired receipt recovery in both hosts',
    files: ['windows-desktop-cold-source-hosts.mjs'],
    runner: 'script',
    preflight: [nodeVersionCheck, windowsNativeBuildCheck, electronInstallCheck],
  },
  'windows-desktop-live-recovery': {
    description: 'Windows same-host live document recovery, independent operation holds, exact source restoration, explicit target opening and browser/update regressions in both hosts',
    files: ['windows-desktop-live-recovery-hosts.mjs'],
    runner: 'script',
    preflight: [nodeVersionCheck, windowsNativeBuildCheck, electronInstallCheck],
  },
  'windows-desktop-cross-recovery': {
    description: 'Windows explicit paired cross-project copy/cut recovery, native file/tree custody, joint receipt/catalog CAS, partial acknowledgement and actual cold child exit checks in both hosts',
    files: ['windows-desktop-cross-recovery-hosts.mjs'],
    runner: 'script',
    preflight: [nodeVersionCheck, windowsNativeBuildCheck, electronInstallCheck],
  },
  'windows-desktop-tree-recovery': {
    description: 'Windows explicit copy recovery with pinned observation, revision CAS, one-use confirmation, retained partial stages and real child exit/cold checks in both hosts',
    files: ['windows-desktop-tree-recovery-hosts.mjs'],
    runner: 'script',
    preflight: [nodeVersionCheck, windowsNativeBuildCheck, electronInstallCheck],
  },
  'windows-recovery-export': {
    description: 'Windows native bounded recovery streaming, exact project/offline retained-object exports and immutable explicit closure retry after maintenance meets a contender',
    files: ['windows-recovery-export.test.mjs','windows-closure-retry.test.mjs'],
    runner: 'node-test',
    preflight: [nodeVersionCheck, windowsNativeBuildCheck],
  },
  'windows-desktop-file-clipboard': {
    description: 'Windows standard native file clipboard, pinned read-only external sources, exclusive native publication, drop tickets and real child exit/cold checks in Node and Electron',
    files: ['windows-desktop-file-clipboard-hosts.mjs'],
    runner: 'script',
    preflight: [nodeVersionCheck, windowsNativeBuildCheck, electronInstallCheck],
  },
  'windows-desktop-cross-project': {
    description: 'Windows shared cross-project native file/directory copy and same-volume cut with paired recovery receipts, catalog admission, fresh logical identities and real crash/cold checks in Node and Electron',
    files: ['windows-desktop-cross-project-hosts.mjs'],
    runner: 'script',
    preflight: [nodeVersionCheck, windowsNativeBuildCheck, electronInstallCheck],
  },
  'windows-desktop-file-tree': {
    description: 'Windows public creation and regular-file rename/cut/copy with pinned native identities, metadata/draft CAS, durable uncertainty and real child exit/cold checks',
    files: ['windows-desktop-file-tree-hosts.mjs'],
    runner: 'script',
    preflight: [nodeVersionCheck, windowsNativeBuildCheck, electronInstallCheck],
  },
  'windows-desktop-office': {
    description: 'Windows Word/XLSX source CAS, immutable recovery, publication uncertainty, cold host reopen and legacy DOC native import in actual Node/Electron hosts',
    files: ['windows-desktop-office-hosts.mjs'],
    runner: 'script',
    preflight: [nodeVersionCheck, windowsNativeBuildCheck, electronInstallCheck],
  },
  'windows-desktop-singleton': {
    description: 'Windows private pinned synthetic account singleton, actual second-instance file routing and process takeover; Node/Electron unit hosts plus real main-entry GUI processes',
    files: ['windows-desktop-singleton-hosts.mjs'],
    runner: 'script',
    preflight: [nodeVersionCheck, windowsNativeBuildCheck, electronInstallCheck],
  },
  'windows-desktop-update': {
    description: 'Windows source check-only and forged-update refusal plus independent configuration native CAS in Node/Electron; full packaged update journeys have a separate driver',
    files: ['windows-desktop-update-hosts.mjs'],
    runner: 'script',
    preflight: [nodeVersionCheck, windowsNativeBuildCheck, electronInstallCheck],
  },
  'windows-provisioning': {
    description: 'explicit native public-source/private-target provisioning through shared Work preparation; cold UNKNOWN reconciliation remains unsupported',
    files: ['windows-native-provisioning.test.mjs'],
    runner: 'node-test',
    preflight: [nodeVersionCheck, windowsNativeBuildCheck],
  },
  'windows-project-terminal': {
    description: 'Real Job-bound ConPTY, native shell policy, Ctrl-C, Unicode, cold explicit start, stop/restart and exact descendant cleanup; no global ownership capability promotion',
    files: ['project-terminal-host.test.mjs','windows-project-terminal-native.test.mjs'],
    runner: 'node-test',
    preflight: [nodeVersionCheck, windowsNativeBuildCheck, windowsTerminalBuildCheck],
  },
  'windows-tool-lifecycle': {
    description: 'Original descendant HANDLE snapshots, Chromium exclusions, contained tool Jobs and bundled-or-current JS/TS language runtime; force quit does not claim whole-tree exit',
    files: ['windows-tool-lifecycle.test.mjs','host-language-service.test.mjs'],
    runner: 'node-test',
    preflight: [nodeVersionCheck, windowsNativeBuildCheck, windowsProcessBuildCheck],
  },
  'windows-manual-install': {
    description: 'Native immutable candidate and explicit isolated install/upgrade/rollback state, exact CAS winners, retained profiles and migration into the native updater',
    files: ['windows-package-install.test.mjs','windows-launcher-verification.test.mjs'],
    runner: 'node-test',
    preflight: [nodeVersionCheck, windowsNativeBuildCheck],
  },
  'windows-process-supervisor': {
    description: 'explicit Windows original Job and host/source catalog/database/manifest custody, fresh source records and cold observation; no cold business release',
    files: ['windows-process-supervisor.test.mjs', 'windows-supervisor-custody.test.mjs', 'windows-supervisor-output.test.mjs', 'windows-supervisor-input.test.mjs', 'windows-host-sources.test.mjs', 'windows-workspace-open.test.mjs'],
    runner: 'node-test',
    preflight: [nodeVersionCheck, liveOptInCheck, windowsNativeBuildCheck, windowsProcessBuildCheck],
  },
  'windows-host-lease': {
    description: 'explicit Windows native shared-project host custody and SQLite generation/launch claims; cold recovery stays refused',
    files: ['windows-host-lease.test.mjs'],
    runner: 'node-test',
    preflight: [nodeVersionCheck, liveOptInCheck, windowsNativeBuildCheck, windowsProcessBuildCheck],
  },
  'windows-pi-owner': {
    description: 'explicit Windows x64 normal PiSession and scoped Controller with actual Pi SDK, private native journal and loopback scripted provider; no full host/cold ownership claim',
    files: ['windows-pi-owner.test.mjs','windows-pi-recovery-intent.test.mjs','pi-runtime-resources.test.mjs','windows-pi-settings.test.mjs','windows-pi-model-auth.test.mjs'],
    runner: 'node-test',
    preflight: [nodeVersionCheck, liveOptInCheck, windowsNativeBuildCheck, windowsProcessBuildCheck, piRuntimeCheck],
  },
  'windows-worker-flow': {
    description: 'explicit Windows public Controller scheduler with actual isolated Pi tools, frozen candidate, exact human review/Git acceptance, native home archive recovery and original-receipt warm reopen; no cold recovery or whole-app readiness',
    files: ['windows-worker-flow.test.mjs'],
    runner: 'node-test',
    preflight: [nodeVersionCheck, liveOptInCheck, windowsNativeBuildCheck, windowsProcessBuildCheck, piRuntimeCheck],
  },
  'windows-native': {
    description: 'experimental Windows x64 HANDLE files/shared Git/snapshot/review/install, private SQLite/catalog/trees, scoped project initialization/recovery shared immutable material objects and scoped Work/index/ref recovery, WorkChanges and direct business report-decision ledger; same suite in pinned Node and Electron Node mode',
    files: ['windows-native-hosts.mjs'],
    runner: 'script',
    preflight: [nodeVersionCheck, windowsNativeBuildCheck, electronInstallCheck],
  },
  'windows-desktop-profile': {
    description: 'Windows desktop private profile CAS, corruption/conflict/ACL preservation and pre-Chromium private directories in actual Node and Electron hosts',
    files: ['windows-desktop-profile-hosts.mjs'],
    runner: 'script',
    preflight: [nodeVersionCheck, windowsNativeBuildCheck, electronInstallCheck],
  },
  'windows-desktop-project': {
    description: 'Windows scoped profile/project SQLite, retained directory lifetime, shared native Git initialization, HANDLE source reads, text digest CAS, conflicts and draft cold recovery in actual Node and Electron hosts',
    files: ['windows-desktop-project-hosts.mjs'],
    runner: 'script',
    preflight: [nodeVersionCheck, windowsNativeBuildCheck, electronInstallCheck],
  },
  unit: {
    description: 'pure logic, plain Node, no fs writes / subprocesses / GUI / credentials',
    files: [
      'annotation-navigation.test.mjs',
      'conversation-composer-history.test.mjs',
      'project-search-view-state.test.mjs',
      'reading-position.test.mjs',
      'store-imports-ui.test.mjs',
      'tex-section-diff.test.mjs',
      'app-menu.test.mjs',
      'admin-agent-ui.test.mjs',
      'admin-operations.test.mjs',
      'application-singleton.test.mjs',
      'archify-diagram.test.mjs',
      'attention-dialogue.test.mjs',
      'attention-ledger.test.mjs',
      'attention-presentation.test.mjs',
      'authorship-groups.test.mjs',
      'capture-sources.test.mjs',
      'ci-test-plan.test.mjs',
      'code-file-support.test.mjs',
      'collaboration-timing.test.mjs',
      'close-flush-retention.test.mjs',
      'complex-routing-evidence.test.mjs',
      'configuration-notice.test.mjs',
      'conversation-input-state.test.mjs',
      'desktop-quit-lifecycle.test.mjs',
      'document-collaboration.test.mjs',
      'document-context-menu.test.mjs',
      'document-export.test.mjs',
      'drawing-delivery.test.mjs',
      'editor-adapter.test.mjs',
      'frontdesk-skills.test.mjs',
      'html-report.test.mjs',
      'isolated-preview.test.mjs',
      'jsonl-reader.test.mjs',
      'lifecycle-flush-capability.test.mjs',
      'local-window.test.mjs',
      'source-page-window-environment.test.mjs',
      'management-presentation.test.mjs',
      'native-review-discussion.test.mjs',
      'native-tooltip.test.mjs',
      'review-discussion-environment.test.mjs',
      'main-startup-recovery.test.mjs',
      'managed-context-budget.test.mjs',
      'managed-context-delivery.test.mjs',
      'managed-context-reader.test.mjs',
      'managed-document-reader.test.mjs',
      'managed-explicit-recovery.test.mjs',
      'pi-activity.test.mjs',
      'pi-journal-snapshot.test.mjs',
      'pi-read-evidence-journal.test.mjs',
      'target-model-intent.test.mjs',
      'managed-deviation-surface.test.mjs',
      'managed-frontdesk-surface.test.mjs',
      'managed-memory-retrieval-layers.test.mjs',
      'managed-progress.test.mjs',
      'managed-review-availability.test.mjs',
      'result-memory.test.mjs',
      'result-memory-concurrency.test.mjs',
      'managed-review-draft.test.mjs',
      'task-restart-summary.test.mjs',
      'task-workspace-presentation.test.mjs',
      'managed-turn-metrics-streaming.test.mjs',
      'managed-turn-metrics.test.mjs',
      'managed-turn-usage-settlement-oct12.test.mjs',
      'managed-work-directory.test.mjs',
      'managed-work-records.test.mjs',
      'note-form-layout.test.mjs',
      'notification-retention.test.mjs',
      'omp-only-ipc.test.mjs',
      'pi-facts.test.mjs',
      'pi-session-admission.test.mjs',
      'pi-discovery-listing.test.mjs',
      'pi-context-budget.test.mjs',
      'pi-native-skills.test.mjs',
      'platform-capabilities.test.mjs',
      'project-attention.test.mjs',
      'project-file-refresh.test.mjs',
      'project-recovery-owner.test.mjs',
      'provider-settings-admin-ui.test.mjs',
      'project-switches.test.mjs',
      'project-terminal-host.test.mjs',
      'renderer-project-terminal.test.mjs',
      'renderer-platform-chrome.test.mjs',
      'runtime-failure-message.test.mjs',
      'session-store.test.mjs',
      'session-execution-presentation.test.mjs',
      'sheet-readiness.test.mjs',
      'session-controls.test.mjs',
      'settings-agents-ui.test.mjs',
      'sidebar-visit.test.mjs',
      'snapshot-card-view.test.mjs',
      'surface-identity-state.test.mjs',
      'tag-markdown.test.mjs',
      'tag-numbering.test.mjs',
      'terminal-input.test.mjs',
      'terminal-screen.test.mjs',
      'tex-inference.test.mjs',
      'tex-workspace-persist.test.mjs',
      'tex-workspace-manual.test.mjs',
      'search-surface.test.mjs',
      'project-search-sessions.test.mjs',
      'update-lifecycle.test.mjs',
      'web-discussion-panel.test.mjs',
      'web-window-clip.test.mjs',
      'worker-terminal-first-frame-oct12-deadline.test.mjs',
      'worker-terminal-first-frame-oct12.test.mjs',
      'worker2-long-context.test.mjs',
      'workspace-layout.test.mjs',
    ],
    runner: 'node-test',
    preflight: [nodeVersionCheck],
  },
  integration: {
    description: 'real temp files / Git / storage under plain Node; isolated mkdtemp roots; no GUI, no model provider',
    files: [
      'tex-comparison.test.mjs',
      'acceptance-request-control.test.mjs',
      'admin-agent.test.mjs',
      'admin-maintenance.test.mjs',
      'project-force-recovery.test.mjs',
      'agent-control.test.mjs',
      'agent-idle-lifecycle.test.mjs',
      'agent-legacy-quota.test.mjs',
      'agent-process-budget.test.mjs',
      'annotation-package.test.mjs',
      'attention-projection.test.mjs',
      'auto-update-installation.test.mjs',
      'auto-update-channel.test.mjs',
      'auto-update-windows-package.test.mjs',
      'auto-update-network.test.mjs',
      'auto-update.test.mjs',
      'local-release-permissions.test.mjs',
      'auto-update-macos.test.mjs',
      'c1-installed-open-entry.test.mjs',
      'ci-test-plan-cli.test.mjs',
      'collab-controller-projection.test.mjs',
      'core-file-stream.test.mjs',
      'static-assets.test.mjs',
      'curation-presentation.test.mjs',
      'darwin-procinfo-native.test.mjs',
      'discussion-thread-transcript.test.mjs',
      'document-authorship.test.mjs',
      'document-image.test.mjs',
      'document-versions.test.mjs',
      'drawing-image-delivery.test.mjs',
      'execution-copy-gitignore.test.mjs',
      'execution-workspace-dependencies.test.mjs',
      'external-open-queue.test.mjs',
      'windows-desktop-open-queue.test.mjs',
      'windows-external-open-routing.test.mjs',
      'helper-entries.test.mjs',
      'external-open-renderer-contract.test.mjs',
      'failed-surface-lifecycle.test.mjs',
      'file-attachments-host.test.mjs',
      'file-availability.test.mjs',
      'file-clipboard.test.mjs',
      'file-tree-ops.test.mjs',
      'force-quit-process.test.mjs',
      'force-quit.test.mjs',
      'frozen-change-reader.test.mjs',
      'git-runtime.test.mjs',
      'guided-demo-host-safety.test.mjs',
      'host-files.test.mjs',
      'host-formatter.test.mjs',
      'host-language-service.test.mjs',
      'host-review.test.mjs',
      'html-candidate-transaction.test.mjs',
      'html-report-lifecycle.test.mjs',
      'image-host.test.mjs',
      'legacy-resident-freeze.test.mjs',
      'legacy-word.test.mjs',
      'maintenance-runtime.test.mjs',
      'maintenance-status-page.test.mjs',
      'diagram-controller-correction.test.mjs',
      'diagram-recovery.test.mjs',
      'report-recovery.test.mjs',
      'managed-acceptance-frozen-bytes.test.mjs',
      'managed-adoption-history.test.mjs',
      'managed-cancel-command.test.mjs',
      'managed-controller.test.mjs',
      'managed-context-cutover.test.mjs',
      'managed-debug-protocol.test.mjs',
      'managed-deviation.test.mjs',
      'managed-file-refresh.test.mjs',
      'managed-frontdesk-progress.test.mjs',
      'managed-frontdesk-read.test.mjs',
      'project-search.test.mjs',
      'search-document-text.test.mjs',
      'managed-frontdesk-transfer.test.mjs',
      'managed-frontgoal-targets.test.mjs',
      'managed-input-boundaries.test.mjs',
      'managed-memory-multitask.test.mjs',
      'memory-source-manifest.test.mjs',
      'managed-local-disposition.test.mjs',
      'managed-memory-version.test.mjs',
      'managed-merge-consent.test.mjs',
      'managed-native-restart.test.mjs',
      'managed-offline-history.test.mjs',
      'managed-offline-report-export.test.mjs',
      'managed-omp-backend.test.mjs',
      'managed-post-install-recovery.test.mjs',
      'managed-post-install-usage.test.mjs',
      'managed-problem-decisions.test.mjs',
      'managed-project-resident-handoff.test.mjs',
      'managed-projects.test.mjs',
      'managed-report-export.test.mjs',
      'managed-result-memory-binding.test.mjs',
      'managed-result-memory-integration.test.mjs',
      'managed-resident-handoff.test.mjs',
      'managed-review-candidate.test.mjs',
      'managed-review-discussion.test.mjs',
      'review-conversation.test.mjs',
      'managed-review-lifecycle.test.mjs',
      'managed-review-projection.test.mjs',
      'managed-role-skills.test.mjs',
      'managed-submission.test.mjs',
      'managed-supplement-source-delivery.test.mjs',
      'managed-task-flow.test.mjs',
      'managed-taskboard.test.mjs',
      'managed-todo-ipc.test.mjs',
      'managed-todo-management.test.mjs',
      'managed-token-usage-checkpoint.test.mjs',
      'managed-work-outcomes.test.mjs',
      'managed-work-progress.test.mjs',
      'managed-work-todo-lifecycle.test.mjs',
      'managed-worker-delivery.test.mjs',
      'managed-workspace-disposition.test.mjs',
      'managed-workspace-publication-rollback.test.mjs',
      'managed-worktree-isolation.test.mjs',
      'material-store.test.mjs',
      'nozeli-config-worktree.test.mjs',
      'omp-bridge-endpoint.test.mjs',
      'omp-default-models.test.mjs',
      'omp-only-cutover.test.mjs',
      'omp-api-import.test.mjs',
      'omp-system-inheritance.test.mjs',
      'omp-terminal-bridge.test.mjs',
      'omp-tui-session.test.mjs',
      'omp-tui-tools-compat.test.mjs',
      'online-browser-clip.test.mjs',
      'online-browser.test.mjs',
      'package-node-runtime.test.mjs',
      'pi-process-ownership.test.mjs',
      'pi-dynamic-catalog.test.mjs',
      'pi-provider-runtime.test.mjs',
      'pi-questions.test.mjs',
      'provider-history.test.mjs',
      'point-anchor-guards.test.mjs',
      'post-install-worker2-presentation.test.mjs',
      'ppt-source-recovery.test.mjs',
      'privilege-broker.test.mjs',
      'process-launch-config.test.mjs',
      'package-native-runtime.test.mjs',
      'project-git-edge.test.mjs',
      'project-git.test.mjs',
      'project-lifecycle-admission.test.mjs',
      'project-lifecycle-availability.test.mjs',
      'project-attention-summary.test.mjs',
      'project-lifecycle-stale-remove-hold.test.mjs',
      'project-lifecycle-reset.test.mjs',
      'project-lifecycle.test.mjs',
      'project-navigation.test.mjs',
      'project-reload.test.mjs',
      'project-storage-initialization.test.mjs',
      'project-retired-isolation.test.mjs',
      'project-semantic-initialization.test.mjs',
      'windows-alpha6-boundaries.test.mjs',
      'project-watcher.test.mjs',
      'provider-settings.test.mjs',
      'provider-http-observer.test.mjs',
      'pi-zai-coding-plan.test.mjs',
      'platform-persistence.test.mjs',
      'platform-process-boundary.test.mjs',
      'platform-probe.test.mjs',
      'platform-runtime-assets.test.mjs',
      'platform-filesystem.test.mjs',
      'region-drawing.test.mjs',
      'release-retention.test.mjs',
      'renderer-file-tree-clipboard.test.mjs',
      'renderer-tag-draft.test.mjs',
      'report-descriptor.test.mjs',
      'review-only-inbox.test.mjs',
      'service-fault-control.test.mjs',
      'session-archives.test.mjs',
      'session-index.test.mjs',
      'shadow-versions-gc.test.mjs',
      'shadow-versions.test.mjs',
      'sheet-host.test.mjs',
      'storage-file-cutover.test.mjs',
      'storage-host-cutover.test.mjs',
      'storage-managed-cutover.test.mjs',
      'storage-recovery-bounded.test.mjs',
      'collaboration-status.test.mjs',
      'storage-stress-regression.test.mjs',
      'storage-worker-safety.test.mjs',
      'storage-database-lifetime.test.mjs',
      'windows-desktop-host-lifetime.test.mjs',
      'system-terminal-bridge.test.mjs',
      'tag-input-presentation.test.mjs',
      'tag-material-delivery.test.mjs',
      'tag-session-identity.test.mjs',
      'tag-stability.test.mjs',
      'task-permissions.test.mjs',
      'task-timeline-scope.test.mjs',
      'task-workspace-shutdown.test.mjs',
      'tex-source-watcher.test.mjs',
      'user-save-feedback.test.mjs',
      'web-discussion.test.mjs',
      'word-authorship.test.mjs',
      'word-host.test.mjs',
      'work-changes-large.test.mjs',
      'work-changes.test.mjs',
      'workspace-capture-store.test.mjs',
      'workspace-layout-store.test.mjs',
      'workspace-native.test.mjs',
      'workspace-web-layout.test.mjs',
      'yolo-backstage-failure.test.mjs',
      'yolo-external-documents.test.mjs',
      'yolo-host-execution.test.mjs',
      'yolo-worker-authorship.test.mjs',
    ],
    runner: 'node-test',
    preflight: [nodeVersionCheck, gitCheck, () => process.platform === 'linux' ? bwrapCheck() : null],
  },
  smoke: {
    description: 'lightweight CI smoke: actual Electron no-model startup, synthetic project registration, file browse, native edit, clean close, cold-restart persistence (headless by default, Xvfb compatible)',
    files: [
      'desktop-ci-smoke.mjs',
      'diff-selection-discussion.test.mjs',
      'settings-shell-interaction.test.mjs',
      'desktop-project-search-live.mjs',
      'desktop-ppt-pending-text-live.mjs',
      'renderer-projection-coalescing.test.mjs',
      'desktop-collaboration-status.test.mjs',
      'desktop-maintenance-status.test.mjs',
      'native-review-renderer.test.mjs',
    ],
    runner: 'script',
    preflight: [nodeVersionCheck, rendererBuildCheck, electronInstallCheck],
  },
  toolchain: {
    description: 'real TeX compiler, PDF text extraction and TexLab; optional external tools, never silently skipped',
    files: ['tex-build.test.mjs', 'tex-language.test.mjs', 'tex-source-link.test.mjs'],
    runner: 'node-test',
    preflight: [nodeVersionCheck, gitCheck, texToolchainCheck],
  },
  live: {
    description: 'actual Pi SDK owners with deterministic loopback HTTP, real files and private sessions; explicit opt-in, no paid model',
    files: [
      'admin-native-session-live.mjs',
      'agent-control-electron-live.mjs',
      'agent-control-pi-live.mjs',
      'desktop-maintenance-live.mjs',
      'desktop-direct-background-live.mjs',
      'desktop-force-recovery-live.mjs',
      'desktop-conversation-collapse-live.mjs',
      'desktop-image-navigation-live.mjs',
      'desktop-label-windows-live.mjs',
      'desktop-markdown-label-gestures-live.mjs',
      'desktop-word-page-tags-live.mjs',
      'desktop-platform-chrome-live.mjs',
      'desktop-workspace-drawing-background-live.mjs',
      'desktop-tag-interactions-live.mjs',
      'desktop-timeline-order-live.mjs',
      'desktop-admin-agent-live.mjs',
      'desktop-review-discussion-live.mjs',
      'frontdesk-skills-live.mjs',
      'pi-native-tools-live.mjs',
      'pi-lifecycle-live.mjs',
      'pi-recovery-live.mjs',
      'managed-production-restart-live.mjs',
      'pi-context-delivery-live.mjs',
      'pi-host-cutover-live.mjs',
      'pi-repair-lifecycle-live.mjs',
      'pi-debug-activation-live.mjs',
      'pi-recorded-bug-fixed-live.mjs',
      'pi-read-protocol-correction-live.mjs',
      'pi-decision-continuation-live.mjs',
      'pi-zai-coding-plan-live.mjs',
      'pi-tool-upgrade-continuity-live.mjs',
    ],
    runner: 'node-test',
    preflight: [nodeVersionCheck, liveOptInCheck, gitCheck, piRuntimeCheck, bwrapCheck],
  },
};

// Focused qualification reuses the same production suites and prerequisites.
// These sets overlap default/live; their counts must not be added together.
SUITES['agent-control'] = {
  ...SUITES.integration,
  description: 'deep task control, lifecycle, process capacity and exact host maintenance regressions',
  files: ['agent-control.test.mjs', 'service-fault-control.test.mjs', 'pi-session-admission.test.mjs', 'provider-http-observer.test.mjs', 'agent-idle-lifecycle.test.mjs', 'agent-process-budget.test.mjs', 'maintenance-runtime.test.mjs', 'maintenance-status-page.test.mjs', 'collaboration-status.test.mjs'],
};
SUITES['agent-control-live'] = {
  ...SUITES.live,
  description: 'real Pi and Electron task control plus dynamic lifecycle and maintenance qualification; loopback only',
  files: ['agent-control-pi-live.mjs', 'agent-control-electron-live.mjs', 'pi-repair-lifecycle-live.mjs', 'desktop-maintenance-live.mjs', 'pi-lifecycle-live.mjs'],
};

const COMPOSITE = {
  // Safe coherent default: everything that needs only Node + npm deps.
  default: ['unit', 'integration'],
};

// ---------------------------------------------------------------------------
// Preflight checks. Each returns null when satisfied or a string describing the
// missing prerequisite. Failures abort the run; nothing is skipped silently.
// ---------------------------------------------------------------------------
function nodeVersionCheck() {
  const major = Number(process.versions.node.split('.')[0]);
  if (!Number.isInteger(major) || major < 22) {
    return `Node >= 22 is required (tests use node:test and node:sqlite); current: ${process.versions.node}`;
  }
  return null;
}

function windowsNativeBuildCheck() {
  if (process.platform !== 'win32' || process.arch !== 'x64') return 'windows-native requires a real Windows x64 host';
  const binary = path.join(appRoot, 'native/windows/build/Release/nozeli_windows_read.node');
  return fs.existsSync(binary) ? null : 'Windows read bridge missing: run npm run build:windows-native with pinned Node 22.23.4 first';
}
function windowsProcessBuildCheck(){
  return fs.existsSync(path.join(appRoot,'native/windows-process/build/Release/nozeli_windows_process.node'))?null:'Windows process bridge missing: run node tools/build-windows-process.mjs first';
}
function windowsTerminalBuildCheck(){
  const missing=windowsProcessBuildCheck();if(missing)return missing;
  return fs.existsSync(path.join(appRoot,'native/windows-process/build/Release/nozeli_windows_terminal.exe'))?null:'Windows terminal companion missing: rebuild native/windows-process with pinned Node and Spectre libraries';
}

function commandAvailable(command, args) {
  const probe = spawnSync(command, args, { stdio: 'ignore', timeout: 15000, cwd: appRoot });
  return probe.error === undefined && probe.status === 0;
}

function gitCheck() {
  if (!commandAvailable('git', ['--version'])) {
    return 'system `git` is required on PATH (several integration tests drive a real repository; dugite covers the rest)';
  }
  return null;
}

function rendererBuildCheck() {
  const app = path.join(appRoot, 'dist', 'renderer', 'app.js');
  if (!fs.existsSync(app)) {
    return 'dist/renderer/app.js is missing: run `npm run build:renderer` before the smoke suite';
  }
  return null;
}

function electronInstallCheck() {
  const electronEntry = path.join(appRoot, 'node_modules', 'electron', 'index.js');
  if (!fs.existsSync(electronEntry)) {
    return 'Electron is not installed: run `npm ci` in apps/desktop first (postinstall also rebuilds node-pty)';
  }
  return null;
}

function liveOptInCheck() {
  if (process.env.NOZELI_TEST_LIVE !== '1') {
    return [
      'live suite not enabled: this suite drives actual private Pi SDK owner processes.',
      'It is deterministic (loopback scripted HTTP only, no credentials, no paid model),',
      'but it must never run unattended. Re-run with NOZELI_TEST_LIVE=1 to opt in.',
    ].join(' ');
  }
  return null;
}

function piRuntimeCheck(){
  const integration=path.resolve(appRoot,'../../integrations/pi');
  for(const name of ['runtime-manifest.json','src/owner.mjs','dist/vendor/pi-gui/packages/pi-sdk-driver/index.js','node_modules/@earendil-works/pi-coding-agent/package.json'])if(!fs.existsSync(path.join(integration,name)))return 'Private Pi runtime is not prepared: run npm run build:pi';
  return null;
}

function texToolchainCheck() {
  const probes = [['latexmk', '-v'], ['xelatex', '--version'], ['pdftotext', '-v'], ['synctex', '--version'], ['texlab', '--version']];
  const missing = probes.filter(([command, ...args]) => !commandAvailable(command, args)).map(([command]) => command);
  return missing.length ? 'Optional TeX suite requires actual tools on PATH: ' + missing.join(', ') : null;
}

function bwrapCheck() {
  if (!commandAvailable('bwrap', ['--version'])) {
    return 'bubblewrap (`bwrap`) is required on PATH: the native agent sandbox launches through it (e.g. apt install bubblewrap)';
  }
  return null;
}


// ---------------------------------------------------------------------------
// Runner
// ---------------------------------------------------------------------------
function fail(message) {
  console.error(`[test-suites] PREREQUISITE MISSING: ${message}`);
  process.exit(2);
}

function resolveSuite(name) {
  if (SUITES[name]) return [name];
  if (COMPOSITE[name]) return COMPOSITE[name];
  return null;
}

// Read and strictly validate a CI plan for the affected-integration subset.
// A plan is only usable when it is the exact schema produced by
// tools/ci-test-plan.mjs, it is a targeted plan (the only mode with a subset),
// its head is the checked-out HEAD (a stale plan can never run here), the
// planner independently recomputes the expected plan from plan.base/plan.head
// and mode/suites/integrationFiles/buildSmoke/macosNative match exactly (a
// forged subset swapped for different registered tests cannot run), and every
// listed file is already a registered integration test that exists on disk.
// Validation covers committed history only; it does not inspect the
// working tree.
function readAffectedIntegrationPlan(planPath) {
  let raw;
  try {
    raw = fs.readFileSync(planPath, 'utf8');
  } catch (error) {
    fail(`cannot read plan file ${planPath}: ${error.message}`);
  }
  let plan;
  try {
    plan = JSON.parse(raw);
  } catch {
    fail(`plan file ${planPath} is not valid JSON`);
  }
  if (!plan || plan.schema !== 1) fail(`plan file ${planPath} must carry {"schema":1}`);
  if (plan.mode !== 'targeted') {
    fail(`plan mode must be "targeted" to run an integration subset (got ${JSON.stringify(plan.mode)}); full plans run the whole integration suite, docs plans run none`);
  }
  const head = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: appRoot, encoding: 'utf8' });
  if (head.status !== 0) fail(`cannot resolve git HEAD in ${appRoot}: ${head.stderr?.trim()}`);
  if (plan.head !== head.stdout.trim()) {
    fail(`plan head ${JSON.stringify(plan.head)} does not match checked-out HEAD ${head.stdout.trim()}; regenerate the plan for this commit`);
  }
  if (!Array.isArray(plan.suites) || plan.suites.length !== 2 || plan.suites[0] !== 'unit' || plan.suites[1] !== 'integration') {
    fail('targeted plan must request suites ["unit","integration"]');
  }
  if (!Array.isArray(plan.integrationFiles) || plan.integrationFiles.length === 0) {
    fail('targeted plan must list a non-empty integrationFiles subset');
  }
  let expected;
  try {
    expected = planForRevisions(plan.base, plan.head);
  } catch (error) {
    fail(`cannot recompute the expected plan from ${JSON.stringify(plan.base)}..${JSON.stringify(plan.head)}: ${error.message} (CI must check out with fetch-depth 0 or fetch the base commit)`);
  }
  for (const field of ['mode', 'suites', 'integrationFiles', 'buildSmoke', 'macosNative']) {
    if (JSON.stringify(plan[field]) !== JSON.stringify(expected[field])) {
      fail(`plan ${field}=${JSON.stringify(plan[field])} does not match the recomputed planner output ${JSON.stringify(expected[field])}; regenerate the plan`);
    }
  }
  const registered = new Set(SUITES.integration.files);
  const files = [...new Set(plan.integrationFiles)].sort();
  for (const file of files) {
    if (typeof file !== 'string' || path.basename(file) !== file || !registered.has(file)) {
      fail(`plan integrationFiles entry ${JSON.stringify(file)} is not a registered integration test in tools/test-suites.mjs`);
    }
    if (!fs.existsSync(path.join(testsDir, file))) {
      fail(`plan integrationFiles entry tests/${file} does not exist on disk`);
    }
  }
  return files;
}

// spawn + wait without a shell; keeps output streaming to the parent terminal.
function awaitExit(child) {
  return new Promise((resolve) => {
    child.on('error', (error) => {
      console.error(`[test-suites] failed to start child process: ${error.message}`);
      process.exit(2);
    });
    child.once('exit', (code, signal) => {
      if (signal) {
        console.error(`[test-suites] child terminated by ${signal}`);
        process.exit(1);
      }
      resolve(code);
    });
  });
}

function artifactPath(name, extension) {
  const dir = path.join(appRoot, '.test-output', 'ci');
  fs.mkdirSync(dir, { recursive: true });
  return path.join(dir, `${name}.${extension}`);
}

function testConcurrency() {
  const raw = process.env.NOZELI_TEST_CONCURRENCY ?? '2';
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 1) {
    fail(`NOZELI_TEST_CONCURRENCY must be a positive integer, got: ${raw}`);
  }
  return value;
}

function suiteEnvironment(name) {
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (key === 'XAUTHORITY') continue; // Xvfb display cookie, not a provider credential
    if (/AUTH|TOKEN|SECRET|PASSWORD|CREDENTIAL|API_?KEY|ASKPASS/i.test(key) || /^(?:GH_|GITHUB_|GIT_CONFIG_|CCB_|CODEX_|OMP_|PI_)/.test(key) || ['NODE_OPTIONS', 'ELECTRON_RUN_AS_NODE', 'NOZELI_CONFIG_ROOT', 'NOZELI_USER_DATA'].includes(key)) delete env[key];
  }
  const home = fs.mkdtempSync(path.join(path.dirname(artifactPath(name, 'tap')), `env-${name}-`));
  Object.assign(env, { HOME: home, USERPROFILE: home, XDG_CONFIG_HOME: path.join(home, 'config'), XDG_DATA_HOME: path.join(home, 'data'), XDG_CACHE_HOME: path.join(home, 'cache'), XDG_STATE_HOME: path.join(home, 'state'), GIT_CONFIG_GLOBAL: path.join(home, '.gitconfig'), GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0' });
  return env;
}

async function runNodeTest(suite, name) {
  const args = [
    '--test',
    `--test-concurrency=${testConcurrency()}`,
    ...suite.files.map((file) => path.join(testsDir, file)),
  ];
  const tap = artifactPath(name, 'tap');
  console.error(`[test-suites] suite=${name} runner="node --test" files=${suite.files.length} concurrency=${testConcurrency()}`);
  console.error(`[test-suites] tap=${path.relative(process.cwd(), tap)}`);
  const child = spawn(process.execPath, args, { cwd: appRoot, env: suiteEnvironment(name) });
  const stream = fs.createWriteStream(tap, { flags: 'w' });
  // Tee the real child TAP stream to the terminal and the artifact verbatim.
  child.stdout.on('data', (chunk) => {
    stream.write(chunk);
    process.stdout.write(chunk);
  });
  child.stderr.on('data', (chunk) => process.stderr.write(chunk));
  child.once('exit', () => stream.end());
  const code = await awaitExit(child);
  await finished(stream); // a failed evidence write is a real runner failure
  return code;
}


async function main() {
  const args = process.argv.slice(2);
  const KNOWN_FLAGS = new Set(['--list']);
  const VALUE_FLAGS = new Set(['--plan']);
  const unknown = [];
  const names = [];
  let planPath = null;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (!arg.startsWith('--')) {
      names.push(arg);
      continue;
    }
    if (VALUE_FLAGS.has(arg)) {
      const value = args[i + 1];
      if (!value || value.startsWith('--')) fail('--plan requires a path to a CI plan JSON file');
      planPath = value;
      i++;
      continue;
    }
    if (!KNOWN_FLAGS.has(arg)) unknown.push(arg);
  }
  if (unknown.length) {
    console.error(`[test-suites] unknown option(s): ${unknown.join(', ')}. Known: --list, --plan <path>`);
    process.exit(2);
  }
  const listOnly = args.includes('--list');
  if (planPath !== null && !(names.length === 1 && names[0] === 'affected-integration')) {
    fail('--plan is only valid together with the affected-integration suite');
  }
  if (planPath === null && names.includes('affected-integration')) {
    fail('affected-integration requires --plan <path> pointing at a CI plan from tools/ci-test-plan.mjs');
  }
  if (planPath !== null) {
    SUITES['affected-integration'] = {
      ...SUITES.integration,
      description: 'integration subset selected by a validated targeted CI plan; same preflight, isolation and runner as the full integration suite',
      files: readAffectedIntegrationPlan(planPath),
    };
  }
  const requested = names.length ? names : ['default'];
  const expanded = [];
  for (const name of requested) {
    const suites = resolveSuite(name);
    if (!suites) {
      console.error(`[test-suites] unknown suite "${name}". Known: ${[...Object.keys(SUITES), ...Object.keys(COMPOSITE)].join(', ')}`);
      process.exit(2);
    }
    expanded.push(...suites);
  }

  if (listOnly) {
    for (const name of expanded) {
      console.log(`# ${name}: ${SUITES[name].description}`);
      for (const file of SUITES[name].files) console.log(`${file}`);
    }
    return;
  }

  for (const name of expanded) {
    const suite = SUITES[name];
    // Existence guard: a stale entry in a list is a hard error, never a skip.
    for (const file of suite.files) {
      const abs = path.join(testsDir, file);
      if (!fs.existsSync(abs)) {
        fail(`suite "${name}" lists tests/${file} but that file does not exist — update tools/test-suites.mjs`);
      }
    }
    for (const check of suite.preflight) {
      const problem = check();
      if (problem) fail(problem);
    }

    if (suite.runner === 'node-test') {
      const code = await runNodeTest(suite, name);
      if (code !== 0) {
        console.error(`[test-suites] suite=${name} FAILED (exit ${code})`);
        process.exit(code);
      }
      console.error(`[test-suites] suite=${name} PASSED (${suite.files.length} files)`);
    } else {
      // Sequential standalone scripts (smoke): each script owns its own
      // Electron lifecycle and asserts its own exit code.
      for (const [index, file] of suite.files.entries()) {
        const abs = path.join(testsDir, file);
        console.error(`[test-suites] suite=${name} script=${file}`);
        const log = artifactPath(name, 'log');
        console.error(`[test-suites] log=${path.relative(process.cwd(), log)}`);
        const child = spawn(process.execPath, [abs], { cwd: appRoot, env: suiteEnvironment(name) });
        const stream = fs.createWriteStream(log, { flags: index === 0 ? 'w' : 'a' });
        // Preserve each script's real combined output under a header line so a
        // multi-file suite keeps one honest artifact.
        stream.write(`# script: ${file}\n`);
        child.stdout.on('data', (chunk) => { stream.write(chunk); process.stdout.write(chunk); });
        child.stderr.on('data', (chunk) => { stream.write(chunk); process.stderr.write(chunk); });
        child.once('exit', () => stream.end());
        const code = await awaitExit(child);
        await finished(stream); // a failed evidence write is a real runner failure
        if (code !== 0) {
          console.error(`[test-suites] suite=${name} FAILED at ${file} (exit ${code})`);
          process.exit(code);
        }
        console.error(`[test-suites] suite=${name} ${file} PASSED`);
      }
      console.error(`[test-suites] suite=${name} PASSED (${suite.files.length} scripts)`);
    }
  }
}


main().catch((error) => {
  console.error(`[test-suites] runner error: ${error?.stack || error}`);
  process.exit(2);
});
