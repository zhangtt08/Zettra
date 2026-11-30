# Keep the desktop responsive during engine shutdown

Status: implemented
Translation: current
[中文](2026-11-27-zettra-responsive-exit.zh.md)

## Abstract

The native close callback stops admission and schedules quit away from the window event loop. The owner still asks the private bridge to flush on stdin EOF. The GUI exits after cleanup completes or the 25-second terminal budget expires. The owned Windows job remains the final process boundary. Closing to the tray still follows the existing preference. A hidden window becomes eligible for the existing safe-release proof after 30 seconds and retries a deferred check at the next eligible native tick.

Windows visibility gates automatic model checks and conversation polling, including when WebView reports a hidden window as visible. Unchanged conversation reads skip rendering and back off from 700 to 1,400 milliseconds. Changed replies restore the normal interval. Previously loaded turn objects can reuse their render cache. Leaving a conversation releases its message DOM.
