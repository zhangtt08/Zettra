# Zettra signed updates and Windows job recovery

Status: implemented
Translation: current

[中文](2026-11-11-zettra-updates-and-windows-job-recovery.zh.md)

## Abstract

Zettra checks a publisher-supplied HTTPS release manifest. Installation starts after the user requests it and the native host confirms the local engine can stop cleanly. On Windows, a successor can also recover a blocked Inbox after confirming that the earlier Zettra job has exited.

## Behavior and verification

- Tauri validates the installer signature and its signed version. The release script records the signature hash and can write the matching manifest. An isolated WebView2 run rejected changed bytes, a mismatched signed version, and an inert payload with a valid signature. An independent NSIS install upgraded in place, restarted, kept preferences and local data, and uninstalled successfully on the existing Windows host.
- The process tree runs in a named kill-on-close Windows job with a same-machine identity. The successor verifies membership in its own job and checks whether the exact earlier job still exists. An Inbox transaction checks the stored snapshot, retires the interrupted input without replay, and leaves unrelated queued work intact. Existing rows without a job identity retain the previous recovery path.
- The native hard-exit test verified process exit, preserved input identity and accepted one new request in the recovered conversation. The result does not cover operating-system sleep or power loss. See [checkpoint 128](../../../../_handoff/Agent-Studio/128-2026-11-11-签名更新与强退恢复.md).
