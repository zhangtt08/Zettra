import test from 'node:test';
import assert from 'node:assert/strict';
import { readTextFile, messageWithFiles, MAX_FILE_BYTES } from '../ui/attachments-ui.js';
test('selected UTF-8 and BOM UTF-16 text retain their exact content', async () => {
  assert.deepEqual(await readTextFile(new File(['项目🙂\n'], 'notes.md')), { name: 'notes.md', text: '项目🙂\n' });
  const bytes = Buffer.concat([Buffer.from([255,254]), Buffer.from('中文目标', 'utf16le')]);
  assert.equal((await readTextFile(new File([bytes], 'windows.txt'))).text, '中文目标');
});
test('binary, malformed encoding, unsupported formats and oversized text fail before sending', async () => {
  await assert.rejects(readTextFile(new File([Buffer.from([0,1,2])], 'bad.txt')), /二进制/);
  await assert.rejects(readTextFile(new File([Buffer.from([0xff,0,0xfe])], 'bad.txt')), /UTF-8/);
  await assert.rejects(readTextFile(new File(['hello'], 'report.pdf')), /文本或代码/);
  await assert.rejects(readTextFile(new File(['hello'], 'bad\0.txt')), /文本或代码/);
  await assert.rejects(readTextFile(new File(['x'.repeat(MAX_FILE_BYTES+1)], 'big.txt')), /32 KiB/);
});
test('file context is literal Markdown with a fence longer than any file delimiter', () => {
  const content = '```\n</script>\n````';
  const message = messageWithFiles('检查这个文件', [{ name:'a[1].md', text:content }]);
  assert.ok(message.startsWith('检查这个文件')); assert.ok(message.includes(content));
  assert.ok(message.includes('`````text\n')); assert.ok(message.endsWith('`````'));
  assert.ok(message.includes('仅作为参考')); assert.ok(message.includes('a\\[1\\].md'));
});
test('ordinary requests stay unchanged and a file-only request is explicit', () => {
  assert.equal(messageWithFiles('原始消息', []), '原始消息');
  assert.ok(messageWithFiles('',[{name:'a.txt',text:'hello'}]).startsWith('请查看附加文件。'));
});
