#!/usr/bin/env python3
"""Read-only mechanical Nozeli release audit; no publishing or workflow polling."""
import argparse
import base64
import hashlib
import json
from pathlib import Path
import re
import subprocess
import sys
import tarfile
import zipfile
from urllib.parse import quote


class Failure(Exception):
    pass


def run(args, root, binary=False):
    try:
        result = subprocess.run(args, cwd=root, stdout=subprocess.PIPE,
                                stderr=subprocess.PIPE, timeout=90, check=False)
    except (OSError, subprocess.TimeoutExpired) as exc:
        raise Failure(f'{args[0]} unavailable or timed out: {exc}') from exc
    if result.returncode:
        # Never print command output that might contain authentication details.
        raise Failure(f'{args[0]} {args[1]} failed (exit {result.returncode}); inspect locally')
    return result.stdout if binary else result.stdout.decode('utf-8').strip()


class Audit:
    def __init__(self, args, root):
        self.args, self.root = args, root
        self.failures = 0
        self.repo = args.repo

    def check(self, condition, message):
        print(('PASS ' if condition else 'FAIL ') + message)
        self.failures += not condition

    def section(self, name, action):
        try:
            return action()
        except (Failure, OSError, ValueError, KeyError, TypeError, tarfile.TarError, zipfile.BadZipFile) as exc:
            self.check(False, f'{name}: {exc}')
            return None

    def git(self, *args):
        return run(['git', *args], self.root)

    def api(self, endpoint, raw=False):
        data = run(['gh', 'api', endpoint], self.root, binary=raw)
        return data if raw else json.loads(data)

    def text(self, name):
        return (self.root / name).read_text(encoding='utf-8')

    def metadata(self):
        package = json.loads(self.text('apps/desktop/package.json'))
        version = self.args.version or package['version']
        if not re.fullmatch(r'\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?', version):
            raise Failure('invalid version (use version without leading v)')
        self.version, self.tag = version, 'v' + version
        self.prerelease = '-' in version
        self.check(package['version'] == version, f'package version = {version}')
        self.check(package.get('private') is True, 'desktop package remains private (npm publish forbidden)')
        lock = json.loads(self.text('apps/desktop/package-lock.json'))
        self.check(lock.get('version') == version and lock.get('packages', {}).get('', {}).get('version') == version,
                   'lockfile top-level and root package versions match')
        changelog = self.text('CHANGELOG.md')
        heading = re.search(r'^##\s+(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)\s*$', changelog, re.M)
        self.check(bool(heading and heading[1] == version), 'newest changelog version matches')
        if heading:
            entry = re.split(r'^##\s', changelog[heading.end():], maxsplit=1, flags=re.M)[0]
            self.check(bool(re.search(r'^[-*]\s+\S', entry, re.M)), 'current changelog contains concrete bullets (review semantics manually)')
        for name in ['docs/status.md', 'docs/release.md']:
            baseline = re.search(r'基线[^\n]*?`([^`]+)`', self.text(name))
            self.check(bool(baseline and baseline[1] == version), f'{name} current baseline matches')
        inventory = json.loads(self.text('apps/desktop/compliance-inventory.json'))
        self.inventory = inventory
        # Linux assets stay mandatory for every release; the macOS arm64 zip and
        # its ASCII usage note become required as soon as the inventory declares
        # a mac platform — either exercised (recorded validation evidence) or
        # targeted by this release (a declared distribution must not skip the
        # mac asset checks). Linux-only alpha history keeps its previous set.
        declared = list(inventory.get('release', {}).get('platformsExercised') or [])
        declared += inventory.get('release', {}).get('platformsTargeted') or []
        self.names = [f'Nozeli-{version}-linux-x64.tar.gz',
                      f'Nozeli-{version}-source.tar.gz', 'USAGE.zh-CN.md']
        if any(str(item).startswith('macos') for item in declared):
            self.names += [f'Nozeli-{version}-macos-arm64.zip', 'USAGE-macos.zh-CN.md']
        self.windows = any(str(item) in ('windows-x64', 'win32-x64') for item in declared)
        if self.windows:
            self.names += [f'Nozeli-{version}-windows-x64.zip', 'USAGE-windows.zh-CN.md', 'WINDOWS-SMOKE.json']
        release = inventory.get('release', {})
        url = f'https://github.com/{self.repo}/releases/tag/{self.tag}'
        self.check(inventory.get('productVersion') == version and release.get('tag') == self.tag
                   and release.get('url') == url, 'inventory version, tag and URL match')
        readme = self.text('README.md')
        self.check(url in readme, 'README links current release')
        self.audit_pending = inventory.get('publicRedistributionAudit') == 'pending'
        self.check(inventory.get('publicRedistributionAudit') in ('pending', 'complete'), 'inventory audit status is explicit')
        pending = [item for item in inventory.get('obligations', []) if item.get('status') != 'signed-off']
        if self.audit_pending:
            self.check(bool(pending), 'pending audit retains open obligations')
            self.check('审计未完成' in readme and '分发审计状态：未完成' in self.text('docs/release.md'),
                       'README and release docs disclose pending audit')
            for item in pending:
                print(f"WARN AUDIT {item.get('id', 'unknown')}: {item.get('obligation', 'pending review')}")
            print('WARN AUDIT Public gate remains blocked; current explicit Alpha authorization must be reviewed manually.')
        else:
            self.check(not pending, 'complete audit has no unsigned obligations')
            for item in inventory.get('obligations', []):
                record = item.get('signoff') or {}
                self.check(bool(record.get('reviewer') and record.get('date') and record.get('summary') and record.get('evidence')),
                           f"signoff fields exist for {item.get('id')} (human authenticity requires review)")
        print('INFO Run node tools/check-repository.mjs --verify-hashes for evidence validation; --public is a separate honest gate.')
        return version

    def pushed(self):
        self.check(not self.git('status', '--porcelain', '--untracked-files=normal'), 'worktree clean, including untracked files')
        self.head = self.git('rev-parse', 'HEAD')
        upstream = self.git('rev-parse', '--symbolic-full-name', '@{upstream}')
        remote = self.git('config', '--get', 'branch.' + self.git('branch', '--show-current') + '.remote')
        merge = self.git('config', '--get', 'branch.' + self.git('branch', '--show-current') + '.merge')
        advertised = self.git('ls-remote', remote, merge).splitlines()
        self.check(bool(advertised and advertised[0].split()[0] == self.head),
                   f'HEAD matches live pushed upstream {upstream}')
        return self.head

    def ci(self, sha):
        endpoint = f'repos/{self.repo}/actions/workflows/ci.yml/runs?head_sha={sha}&per_page=100'
        runs = self.api(endpoint)['workflow_runs']
        matching = [r for r in runs if r.get('head_sha') == sha]
        if not matching:
            self.check(False, f'CI missing for intended SHA {sha}; no unrelated run accepted')
            return
        order = lambda r: (r.get('run_number', 0), r.get('run_attempt', 0))
        latest = max(matching, key=order)
        selected = latest
        if self.args.ci_run_id is not None:
            selected = next((r for r in matching if r.get('id') == self.args.ci_run_id), None)
            if selected is None:
                raise Failure('selected CI run is not in ci.yml runs for the exact intended SHA')
            # Never hide a newer failed/cancelled/re-run attempt behind old green.
            if any(order(r) >= order(selected) and r.get('status') == 'completed'
                   and r.get('conclusion') != 'success' for r in matching):
                raise Failure('newer completed CI failure/cancellation blocks reuse; inspect the failing run')
        detail = self.api(f"repos/{self.repo}/actions/runs/{selected['id']}")
        valid = (detail.get('id') == selected['id'] and detail.get('head_sha') == sha
                 and detail.get('path') == '.github/workflows/ci.yml'
                 and isinstance(detail.get('workflow_id'), int)
                 and detail.get('head_repository', {}).get('full_name', '').lower() == self.repo.lower()
                 and detail.get('event') in ('push', 'workflow_dispatch')
                 and detail.get('run_attempt') == selected.get('run_attempt')
                 and detail.get('workflow_id') == selected.get('workflow_id'))
        self.check(valid, 'CI run identity binds repository, workflow, SHA, event and current attempt')
        if not valid:
            return
        ok = detail.get('status') == 'completed' and detail.get('conclusion') == 'success'
        self.check(ok, f"CI at {sha}: {detail.get('status')}/{detail.get('conclusion')} {detail.get('html_url')}")
        if not ok:
            return
        jobs = self.api(f"repos/{self.repo}/actions/runs/{selected['id']}/attempts/{detail['run_attempt']}/jobs?per_page=100")
        if jobs.get('total_count', len(jobs['jobs'])) > 100:
            raise Failure('CI job list exceeds bounded response; cannot verify complete gate')
        required = {'Linux unit', 'Linux integration', 'Linux clean build and smoke', 'macOS native safety', 'CI gate'}
        if self.windows:
            required.add('Windows native safety')
        rows = jobs['jobs']
        complete = all(len([j for j in rows if j.get('name') == name and j.get('conclusion') == 'success']) == 1 for name in required)
        self.check(complete, 'intended SHA has successful CI gate and all required qualification jobs')
        if complete and selected['id'] != latest['id']:
            print(f"INFO Reusing verified CI run {selected['id']}; duplicate run {latest['id']} is {latest.get('status')}. No cancellation, status write or branch-protection bypass performed.")

    def remote_file(self, name, ref):
        obj = self.api(f'repos/{self.repo}/contents/{name}?ref={quote(ref, safe="")}')
        return base64.b64decode(obj['content']).decode('utf-8')

    def checksum_map(self, text):
        entries = {}
        for line in text.splitlines():
            if not line.strip():
                continue
            match = re.fullmatch(r'([0-9a-fA-F]{64})[ \t]+\*?(.+)', line)
            if not match or match[2] in entries:
                raise Failure('malformed or duplicate checksum entry')
            name = match[2]
            if Path(name).name != name or name in ('.', '..'):
                raise Failure('checksum filenames must be plain asset names')
            entries[name] = match[1].lower()
        for name in self.names:
            self.check(name in entries, f'checksum coverage: {name}')
        return entries

    def tag_commit(self):
        self.tag_sha = self.git('rev-parse', '--verify', f'refs/tags/{self.tag}^{{commit}}')
        ref = self.api(f'repos/{self.repo}/git/ref/tags/{quote(self.tag, safe="")}')['object']
        for _ in range(8):
            if ref['type'] != 'tag':
                break
            ref = self.api(f"repos/{self.repo}/git/tags/{ref['sha']}")['object']
        self.check(ref.get('type') == 'commit' and ref.get('sha') == self.tag_sha,
                   'local and GitHub remote tag commit SHA match')
        self.git('merge-base', '--is-ancestor', self.tag_sha, self.head)
        self.check(True, 'clean pushed checkout contains release tag (later maintainer commits need not retag product)')
        commit = self.inventory.get('release', {}).get('commit')
        self.check(commit in (None, self.tag_sha), 'inventory commit is unset or matches tag (archive binding checked separately)')

    def release_assets(self, release):
        assets = release.get('assets', [])
        by_name = {asset['name']: asset for asset in assets}
        self.check(len(by_name) == len(assets), 'remote asset names are unique')
        for name in self.names + ['SHA256SUMS.txt']:
            self.check(name in by_name and by_name[name].get('size', 0) > 0, f'remote asset exists and is nonempty: {name}')
        manifest = by_name.get('SHA256SUMS.txt')
        self.remote_sums = None
        if manifest:
            if manifest.get('size', 0) > 65536:
                raise Failure('remote checksum manifest unexpectedly exceeds 64 KiB')
            data = run(['gh', 'api', '-H', 'Accept: application/octet-stream',
                        f"repos/{self.repo}/releases/assets/{manifest['id']}"], self.root, binary=True)
            self.remote_sums = self.checksum_map(data.decode('utf-8'))

    def drafted(self):
        self.tag_commit()
        releases = self.api(f'repos/{self.repo}/releases?per_page=100')
        selected = [release for release in releases if release.get('tag_name') == self.tag]
        self.check(len(selected) == 1, f'exactly one release entry carries tag {self.tag}')
        release = selected[0] if len(selected) == 1 else {}
        self.check(release.get('draft') is True, 'selected release is still a draft (publication happens only by explicit maintainer action)')
        if self.prerelease:
            self.check(release.get('prerelease') is True, 'prerelease version is marked prerelease')
        if self.audit_pending:
            self.check(self.prerelease, 'pending-audit exception is not used for stable release')
            self.check(bool(re.search(r'audit|审计', release.get('body') or '', re.I)), 'release notes disclose audit status (review wording/authorization manually)')
        self.release_assets(release)
        self.section('release commit CI', lambda: self.ci(self.tag_sha))
        print('INFO Draft assets are upload-only evidence; draft state authorizes no publication and no audit signoff.')

    def published(self):
        self.tag_commit()
        repo = self.api(f'repos/{self.repo}')
        default = repo['default_branch']
        self.check(default == 'main', 'default branch is expected protected main')
        comparison = self.api(f'repos/{self.repo}/compare/{self.tag_sha}...{quote(default, safe="")}')
        self.check(comparison.get('status') in ('ahead', 'identical'), 'remote default branch contains tag commit')
        readme = self.remote_file('README.md', default)
        self.check(f'https://github.com/{self.repo}/releases/tag/{self.tag}' in readme, 'homepage default-branch README links current release')
        if self.audit_pending:
            self.check('审计未完成' in readme, 'remote homepage discloses pending audit')
        release = self.api(f'repos/{self.repo}/releases/tags/{quote(self.tag, safe="")}')
        self.check(release.get('tag_name') == self.tag and not release.get('draft'), 'selected release is published (not latest-stable lookup)')
        if self.prerelease:
            self.check(release.get('prerelease') is True, 'prerelease version is marked prerelease')
        if self.audit_pending:
            self.check(self.prerelease, 'pending-audit exception is not used for stable release')
            self.check(bool(re.search(r'audit|审计', release.get('body') or '', re.I)), 'release notes disclose audit status (review wording/authorization manually)')
        self.release_assets(release)
        self.section('release commit CI', lambda: self.ci(self.tag_sha))
        print('INFO Release candidate check is separate: its public-audit failure is not CI success; inspect exact tag-ref run and logs manually.')

    def local_assets(self):
        directory = self.args.assets_dir.expanduser().resolve()
        sums = self.checksum_map((directory / 'SHA256SUMS.txt').read_text(encoding='utf-8'))
        if getattr(self, 'remote_sums', None) is not None:
            self.check(sums == self.remote_sums, 'local and remote checksum manifests agree')
        for name in self.names:
            digest = hashlib.sha256()
            local = directory / name
            if name == 'USAGE.zh-CN.md' and not local.exists():
                local = directory / '使用说明.md'
            with local.open('rb') as stream:
                for block in iter(lambda: stream.read(1024 * 1024), b''):
                    digest.update(block)
            self.check(digest.hexdigest() == sums.get(name), f'local SHA-256: {name}')
        expected = f'Nozeli-{self.version}-linux-x64/RELEASE.json'
        found = 0
        with tarfile.open(directory / self.names[0], mode='r|gz') as archive:
            for member in archive:
                if member.name != expected:
                    continue
                found += 1
                if not member.isfile() or member.size > 65536:
                    raise Failure('RELEASE.json must be a small regular file')
                with archive.extractfile(member) as stream:
                    record = json.load(stream)
                commit = getattr(self, 'tag_sha', None) or self.git('rev-parse', 'HEAD')
                self.check(record.get('application') == 'Nozeli' and record.get('version') == self.version
                           and record.get('commit') == commit, 'portable RELEASE.json binds Nozeli version and intended commit')
        self.check(found == 1, 'portable archive contains exactly one expected RELEASE.json (streamed, not extracted)')
        mac_zip = f'Nozeli-{self.version}-macos-arm64.zip'
        if mac_zip in self.names:
            # The mac bundle keeps its RELEASE.json inside the app (sealed under
            # the ad-hoc signature), read straight from the zip without extraction.
            with zipfile.ZipFile(directory / mac_zip) as archive:
                executable = [info for info in archive.infolist()
                              if info.filename == 'Nozeli.app/Contents/MacOS/Nozeli']
                self.check(len(executable) == 1, 'mac zip contains the Nozeli executable entry')
                record = json.loads(archive.read('Nozeli.app/Contents/Resources/RELEASE.json'))
            commit = getattr(self, 'tag_sha', None) or self.git('rev-parse', 'HEAD')
            self.check(record.get('application') == 'Nozeli' and record.get('version') == self.version
                       and record.get('commit') == commit, 'mac zip RELEASE.json binds Nozeli version and intended commit')
            self.check(record.get('platform') == 'darwin' and record.get('arch') == 'arm64',
                       'mac zip RELEASE.json declares darwin arm64')
            self.check(record.get('codesign') == 'ad-hoc' and record.get('notarized') is False
                       and record.get('developerId') is False,
                       'mac zip RELEASE.json records ad-hoc signing without notarization')
        windows_zip = f'Nozeli-{self.version}-windows-x64.zip'
        if windows_zip in self.names:
            prefix = f'Nozeli-{self.version}-windows-x64/'
            with zipfile.ZipFile(directory / windows_zip) as archive:
                names = archive.namelist()
                self.check(len(names) == len(set(names)), 'Windows ZIP has no duplicate entries')
                for name in ['Nozeli.exe', 'RELEASE.json', 'WINDOWS-CANDIDATE.json']:
                    self.check(names.count(prefix + name) == 1, f'Windows ZIP contains exactly one {name}')
                record = json.loads(archive.read(prefix + 'RELEASE.json'))
                candidate = json.loads(archive.read(prefix + 'WINDOWS-CANDIDATE.json'))
                release_entry = [e for e in candidate.get('entries', []) if e.get('path') == 'RELEASE.json']
                self.check(len(release_entry) == 1 and release_entry[0].get('sha256') == hashlib.sha256(archive.read(prefix + 'RELEASE.json')).hexdigest(),
                           'Windows candidate manifest binds RELEASE.json bytes')
            commit = getattr(self, 'tag_sha', None) or self.git('rev-parse', 'HEAD')
            self.check(record.get('application') == 'Nozeli' and record.get('version') == self.version and record.get('commit') == commit,
                       'Windows ZIP RELEASE.json binds Nozeli version and intended commit')
            self.check(record.get('platform') == 'win32' and record.get('arch') == 'x64' and candidate.get('platform') == 'win32' and candidate.get('arch') == 'x64' and candidate.get('version') == self.version,
                       'Windows ZIP and candidate declare win32 x64 and current version')
            legacy = re.fullmatch(r'0\.1\.0-beta\.(?:[1-9]|10)', self.version)
            protocol = 'unsupported' if legacy else 'native-windows-health-v1'
            self.check(record.get('codesign') == 'unsigned' and record.get('authenticode') is False
                       and record.get('autoUpdate') == candidate.get('automaticUpdater') == protocol,
                       f'Windows metadata discloses unsigned and requires updater {protocol}')
            if not legacy:
                helpers = ['auto-update-windows.mjs', 'auto-update-windows-helper.mjs',
                           'auto-update-windows-package.mjs', 'auto-update-files.mjs']
                self.check(candidate.get('commit') == commit and all(
                    prefix + 'resources/app/src/main/' + helper in names for helper in helpers),
                    'Windows updater components and candidate commit match the release')
            provenance = candidate.get('nativeProvenance') or {}
            self.check(provenance.get('schema') == 1 and bool(provenance.get('files')) and bool(provenance.get('buildInputs')) and provenance.get('commit') == commit,
                       'Windows native provenance binds build inputs, binaries and commit')
            smoke = json.loads((directory / 'WINDOWS-SMOKE.json').read_text(encoding='utf-8'))
            hosts = smoke.get('smoke') or {}
            self.check(smoke.get('commit') == commit and smoke.get('version') == self.version and smoke.get('archive') == windows_zip and smoke.get('archiveSha256') == sums.get(windows_zip)
                       and hosts.get('node', {}).get('node') == '22.23.4' and hosts.get('node', {}).get('electron') is None
                       and hosts.get('electron', {}).get('electron') == '44.9.1' and str(hosts.get('git', '')).startswith('git version '),
                       'Windows native smoke binds exact archive, commit and pinned hosts')
        print('INFO Local hashes do not prove remote tar bytes; download published assets separately and verify before reporting release complete.')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--phase', choices=['prepare', 'dev', 'draft', 'published'], default='prepare')
    parser.add_argument('--repo', default='SeemSeam/nozeli')
    parser.add_argument('--version', help='version without leading v; defaults to desktop package')
    parser.add_argument('--assets-dir', type=Path)
    parser.add_argument('--root', type=Path, help='git checkout; otherwise discover from current working directory')
    parser.add_argument('--ci-run-id', type=int, help='bind an existing successful exact-SHA CI run; never mask a newer completed failure')
    args = parser.parse_args()
    if not re.fullmatch(r'[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+', args.repo):
        parser.error('--repo must be OWNER/REPO')
    if args.ci_run_id is not None and (args.ci_run_id <= 0 or args.phase == 'prepare'):
        parser.error('--ci-run-id requires a positive run ID and phase dev/draft/published')
    try:
        root = Path(run(['git', 'rev-parse', '--show-toplevel'], args.root or Path.cwd()))
    except Failure as exc:
        print(f'FAIL repository discovery: {exc}')
        return 1
    audit = Audit(args, root)
    version = audit.section('metadata', audit.metadata)
    head = None
    if args.phase != 'prepare':
        head = audit.section('clean/pushed state', audit.pushed)
    if args.phase == 'dev' and head:
        audit.section('development CI', lambda: audit.ci(head))
    if args.phase == 'draft' and version:
        audit.section('draft release state', audit.drafted)
    if args.phase == 'published' and version:
        audit.section('published state', audit.published)
    if args.assets_dir and version:
        audit.section('local assets', audit.local_assets)
    print(f'RESULT {audit.failures} technical failure(s); audit warnings are independent and do not authorize publication.')
    return int(bool(audit.failures))


if __name__ == '__main__':
    sys.exit(main())
