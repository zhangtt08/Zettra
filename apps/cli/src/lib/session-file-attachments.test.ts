import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  ATTACHMENTS_EXCLUDE_ENTRY,
  buildAttachmentFileName,
  buildAttachmentPromptText,
  buildUnavailableAttachmentPromptText,
  computeExcludeFileContent,
  ensureAttachmentsGitExcluded,
  openSessionAttachmentForRead,
  resolveContainedUploadPath,
  sanitizeAttachmentFileName,
} from './session-file-attachments';
import { SessionAttachmentTransfer } from './session-attachment-transfer';

describe('sanitizeAttachmentFileName', () => {
  it('strips directory traversal to the final component', () => {
    expect(sanitizeAttachmentFileName('../../etc/passwd')).toBe('passwd');
    expect(sanitizeAttachmentFileName('a/b/c/report.log')).toBe('report.log');
    expect(sanitizeAttachmentFileName('C:\\Windows\\evil.txt')).toBe('evil.txt');
  });

  it('replaces control chars and separators', () => {
    expect(sanitizeAttachmentFileName('na\u0000me\tfoo.txt')).toBe('na_me_foo.txt');
    expect(sanitizeAttachmentFileName('a:b.txt')).toBe('a_b.txt');
  });

  it('never produces dot-only or hidden dotfiles', () => {
    expect(sanitizeAttachmentFileName('.')).toBe('file');
    expect(sanitizeAttachmentFileName('..')).toBe('file');
    expect(sanitizeAttachmentFileName('.gitignore')).toBe('gitignore');
    expect(sanitizeAttachmentFileName('   ')).toBe('file');
  });

  it('bounds length', () => {
    const long = `${'a'.repeat(500)}.txt`;
    expect(sanitizeAttachmentFileName(long).length).toBeLessThanOrEqual(200);
  });
});

describe('buildAttachmentFileName', () => {
  it('prefixes with the first 8 chars of the fileId', () => {
    expect(buildAttachmentFileName('a1b2c3d4e5f6', 'build.log')).toBe('a1b2c3d4-build.log');
  });

  it('sanitizes the fileId prefix', () => {
    expect(buildAttachmentFileName('../weird/id', 'x.txt')).toBe('weirdid-x.txt');
  });

  it('adds a numeric suffix before the extension on collision', () => {
    const existing = new Set(['a1b2c3d4-build.log']);
    expect(buildAttachmentFileName('a1b2c3d4', 'build.log', existing)).toBe('a1b2c3d4-build-1.log');
  });

  it('keeps incrementing past multiple collisions', () => {
    const existing = new Set(['a1b2c3d4-build.log', 'a1b2c3d4-build-1.log']);
    expect(buildAttachmentFileName('a1b2c3d4', 'build.log', existing)).toBe('a1b2c3d4-build-2.log');
  });

  it('handles extensionless names', () => {
    const existing = new Set(['a1b2c3d4-LICENSE']);
    expect(buildAttachmentFileName('a1b2c3d4', 'LICENSE', existing)).toBe('a1b2c3d4-LICENSE-1');
  });
});

describe('computeExcludeFileContent', () => {
  it('appends the entry with a header comment to empty content', () => {
    const result = computeExcludeFileContent('');
    expect(result).not.toBeNull();
    expect(result).toContain(ATTACHMENTS_EXCLUDE_ENTRY);
    expect(result).toContain('# Added by Lody');
  });

  it('is idempotent when the entry is already present', () => {
    const existing = `# existing\nnode_modules/\n${ATTACHMENTS_EXCLUDE_ENTRY}\n`;
    expect(computeExcludeFileContent(existing)).toBeNull();
  });

  it('preserves existing content and appends after a blank line', () => {
    const result = computeExcludeFileContent('node_modules/\ndist/\n');
    expect(result).not.toBeNull();
    expect(result?.startsWith('node_modules/\ndist/\n\n')).toBe(true);
    expect(result?.trimEnd().endsWith(ATTACHMENTS_EXCLUDE_ENTRY)).toBe(true);
  });

  it('does not match a substring or commented occurrence', () => {
    const existing = '# .lody/ is intentionally commented\nsomething.lody/foo\n';
    expect(computeExcludeFileContent(existing)).not.toBeNull();
  });
});

describe('buildAttachmentPromptText', () => {
  it('formats name, size, type, and relative path without inlining content', () => {
    const text = buildAttachmentPromptText({
      fileName: 'build.log',
      sizeBytes: 2_411_724,
      mimeType: 'text/plain',
      relativePath: '.lody/attachments/a1b2c3d4-build.log',
    });
    expect(text).toContain('[User sent a file: build.log (2.3 MB, text/plain)]');
    expect(text).toContain('Saved to: .lody/attachments/a1b2c3d4-build.log');
  });

  it('falls back to octet-stream for an empty mime type', () => {
    const text = buildAttachmentPromptText({
      fileName: 'x',
      sizeBytes: 10,
      mimeType: '',
      relativePath: '.lody/attachments/x',
    });
    expect(text).toContain('application/octet-stream');
    expect(text).toContain('10 B');
  });
});

describe('buildUnavailableAttachmentPromptText', () => {
  it('explains the file is not available without a path', () => {
    const text = buildUnavailableAttachmentPromptText({
      fileName: 'big.bin',
      sizeBytes: 1024,
      mimeType: 'application/octet-stream',
    });
    expect(text).toContain('[User sent a file: big.bin (1 KB, application/octet-stream)]');
    expect(text).toContain('not available yet');
  });
});

describe('ensureAttachmentsGitExcluded', () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lody-attach-'));
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('is a no-op for a non-git directory', async () => {
    await ensureAttachmentsGitExcluded(tmpDir);
    expect(fs.existsSync(path.join(tmpDir, '.git'))).toBe(false);
  });

  it('appends the entry once and is idempotent in a git repo', async () => {
    execFileSync('git', ['init', '-q'], { cwd: tmpDir });

    await ensureAttachmentsGitExcluded(tmpDir);
    const excludePath = path.join(tmpDir, '.git', 'info', 'exclude');
    const first = fs.readFileSync(excludePath, 'utf8');
    expect(first).toContain(ATTACHMENTS_EXCLUDE_ENTRY);

    // Second call must not duplicate the entry.
    await ensureAttachmentsGitExcluded(tmpDir);
    const second = fs.readFileSync(excludePath, 'utf8');
    expect(second).toBe(first);
    const occurrences = second
      .split('\n')
      .filter((line) => line.trim() === ATTACHMENTS_EXCLUDE_ENTRY).length;
    expect(occurrences).toBe(1);
  });
});

describe('resolveContainedUploadPath', () => {
  let root: string;
  let outside: string;

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'lody-contain-root-'));
    outside = fs.mkdtempSync(path.join(os.tmpdir(), 'lody-contain-outside-'));
  });

  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(outside, { recursive: true, force: true });
  });

  it('accepts absolute and relative paths inside the workspace', async () => {
    const nested = path.join(root, 'sub');
    fs.mkdirSync(nested);
    const inside = path.join(nested, 'a.txt');
    fs.writeFileSync(inside, 'x');
    await expect(resolveContainedUploadPath(inside, root)).resolves.toBe(
      path.join(fs.realpathSync.native(nested), 'a.txt')
    );
    await expect(resolveContainedUploadPath(path.join('sub', 'a.txt'), root)).resolves.toBe(
      path.join(fs.realpathSync.native(nested), 'a.txt')
    );
  });

  it('rejects paths outside the workspace', async () => {
    const secret = path.join(outside, 'secret.txt');
    fs.writeFileSync(secret, 'x');
    await expect(resolveContainedUploadPath(secret, root)).rejects.toThrow(
      /outside the session workspace/
    );
    await expect(
      resolveContainedUploadPath(path.join('..', path.basename(outside), 'secret.txt'), root)
    ).rejects.toThrow(/outside the session workspace|File not found/);
  });

  it('rejects parent-symlink escapes', async () => {
    const escapeDir = path.join(root, 'escape');
    fs.symlinkSync(outside, escapeDir, 'dir');
    const secret = path.join(outside, 'leak.txt');
    fs.writeFileSync(secret, 'x');
    // Path LOOKS inside the workspace but its parent realpath is outside.
    await expect(
      resolveContainedUploadPath(path.join(escapeDir, 'leak.txt'), root)
    ).rejects.toThrow(/outside the session workspace/);
  });
});

describe('openSessionAttachmentForRead', () => {
  let root: string;

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'lody-attachment-open-'));
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    expect(path.dirname(root)).toBe(fs.realpathSync.native(os.tmpdir()));
    expect(fs.realpathSync.native(root)).toBe(root);
    fs.rmSync(root, { recursive: true, force: true });
  });

  it('reads a regular file through the returned descriptor', async () => {
    const file = path.join(root, 'source.txt');
    fs.writeFileSync(file, 'original');
    const handle = await openSessionAttachmentForRead(file);
    try {
      expect(await handle.readFile('utf8')).toBe('original');
    } finally {
      await handle.close();
    }
  });

  it('rejects a final symlink before exposing any target bytes', async () => {
    const target = path.join(root, 'private.txt'),
      link = path.join(root, 'visible.txt');
    fs.writeFileSync(target, 'private');
    fs.symlinkSync(target, link);
    await expect(openSessionAttachmentForRead(link)).rejects.toMatchObject({ code: 'ELOOP' });
  });

  it('rejects replacement during open and closes the acquired descriptor', async () => {
    const file = path.join(root, 'source.txt');
    fs.writeFileSync(file, 'original');
    const open = fs.promises.open.bind(fs.promises);
    let acquired: fs.promises.FileHandle | undefined;
    vi.spyOn(fs.promises, 'open').mockImplementationOnce(async (...args) => {
      fs.renameSync(file, path.join(root, 'original.txt'));
      fs.writeFileSync(file, 'replacement');
      acquired = await open(...args);
      return acquired;
    });
    await expect(openSessionAttachmentForRead(file)).rejects.toMatchObject({ code: 'ESTALE' });
    expect(acquired).toBeDefined();
    await expect(acquired?.readFile()).rejects.toMatchObject({ code: 'EBADF' });
    expect(fs.readFileSync(path.join(root, 'original.txt'), 'utf8')).toBe('original');
    expect(fs.readFileSync(file, 'utf8')).toBe('replacement');
  });

  it('preserves a permission failure without opening a replacement', async () => {
    const failure = Object.assign(new Error('permission denied'), { code: 'EACCES' });
    vi.spyOn(fs.promises, 'lstat').mockRejectedValueOnce(failure);
    await expect(openSessionAttachmentForRead(path.join(root, 'source.txt'))).rejects.toBe(failure);
  });

  it('refuses an opened file without a usable identity', async () => {
    const file = path.join(root, 'source.txt');
    fs.writeFileSync(file, 'original');
    const handle = await fs.promises.open(file, 'r');
    const stat = await handle.stat({ bigint: true });
    vi.spyOn(handle, 'stat').mockResolvedValueOnce(Object.assign(stat, { ino: 0n }));
    vi.spyOn(fs.promises, 'open').mockResolvedValueOnce(handle);
    await expect(openSessionAttachmentForRead(file)).rejects.toMatchObject({ code: 'ESTALE' });
    await expect(handle.readFile()).rejects.toMatchObject({ code: 'EBADF' });
  });

  it('retains validation and close failures together', async () => {
    const file = path.join(root, 'source.txt');
    fs.writeFileSync(file, 'original');
    const handle = await fs.promises.open(file, 'r');
    const failure = Object.assign(new Error('stat denied'), { code: 'EACCES' });
    const closeFailure = new Error('close acknowledgement failed');
    const close = handle.close.bind(handle);
    vi.spyOn(handle, 'stat').mockRejectedValueOnce(failure);
    vi.spyOn(handle, 'close').mockImplementationOnce(async () => {
      await close();
      throw closeFailure;
    });
    vi.spyOn(fs.promises, 'open').mockResolvedValueOnce(handle);
    await expect(openSessionAttachmentForRead(file)).rejects.toMatchObject({
      errors: [failure, closeFailure],
      cause: failure,
    });
    await expect(handle.readFile()).rejects.toMatchObject({ code: 'EBADF' });
  });

  it('rejects a file link introduced between validation and relay upload', async () => {
    const file = path.join(root, 'source.txt'),
      target = path.join(root, 'private.txt');
    fs.writeFileSync(file, 'original');
    fs.writeFileSync(target, 'private');
    const transfer = new SessionAttachmentTransfer('synthetic', 'https://relay.invalid');
    const validated = await transfer.validateSessionFileUploadPath(file);
    fs.renameSync(file, path.join(root, 'original.txt'));
    fs.symlinkSync(target, file);
    await expect(transfer.validateSessionFileUploadPath(file)).rejects.toThrow('symlink');
    vi.stubGlobal('fetch', () => {
      throw new Error('Unexpected upload');
    });
    await expect(
      transfer.uploadValidatedSessionFile({
        workspaceId: 'workspace' as import('@lody/shared').WorkspaceId,
        sessionId: 'session' as import('@lody/shared').SessionId,
        file: validated,
      })
    ).rejects.toMatchObject({ code: 'ELOOP' });
    expect(fs.readFileSync(target, 'utf8')).toBe('private');
  });
});
