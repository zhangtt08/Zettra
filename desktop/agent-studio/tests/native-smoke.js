// Injected only by the optional Rust smoke-test feature, inside the actual WebView2 window.
(async () => {
  const { invoke } = window.__TAURI__.core;
  const nativeWindow = window.__TAURI__.window.getCurrentWindow();
  const checks = [];
  const errors = [];
  let owner;
  addEventListener("error", (event) => errors.push(event.message));
  addEventListener("unhandledrejection", (event) =>
    errors.push(String(event.reason)),
  );

  function assert(value, message) {
    if (!value) throw new Error(message);
    checks.push(message);
  }

  // Await observable conditions. The timeout only bounds a failed native event.
  function condition(check, observe) {
    return new Promise((resolve, reject) => {
      let cleanup = () => {};
      const timeout = setTimeout(() => {
        cleanup();
        reject(
          new Error("Timed out waiting for a native/DOM state transition"),
        );
      }, 45000);
      const verify = async () => {
        if (await check()) {
          clearTimeout(timeout);
          cleanup();
          resolve();
        }
      };
      observe(verify).then((dispose) => {
        cleanup = dispose;
        verify();
      });
    });
  }
  const dom = (verify) => {
    const observer = new MutationObserver(verify);
    observer.observe(document.documentElement, {
      subtree: true,
      attributes: true,
      childList: true,
    });
    return Promise.resolve(() => observer.disconnect());
  };
  const resize = (verify) => nativeWindow.onResized(verify);

  try {
    await condition(
      () => document.documentElement.dataset.desktopReady === "true",
      dom,
    );
    const phase = await invoke("smoke_phase");
    let blockedDone = false;
    const blocked = invoke('desktop_action', { action: 'smokeDelay' }).finally(() => { blockedDone = true; });
    await nativeWindow.isMaximized();
    assert(!blockedDone, 'Slow desktop work does not block the native window event loop');
    await blocked;
    assert(
      document.querySelector("h1")?.textContent.startsWith("万千思绪") && document.querySelector("#new-chat"),
      "Shared UI rendered in WebView2",
    );
    const initial = await invoke("smoke_probe");
    owner = { identifier: initial[6], pid: initial[7] };
    assert(/^local\.agentstudio\.desktop\.smoke(?:\.[a-z0-9-]+)?$/.test(owner.identifier) && Number.isInteger(owner.pid) && owner.pid > 0, "The native probe identifies its dedicated smoke app and process");
    assert(!initial[2], "The workbench uses one integrated titlebar without a second system frame");
    assert(
      document.querySelectorAll(".window-controls button").length === 3,
      "The integrated titlebar exposes three accessible native window controls",
    );
    assert(
      document.querySelectorAll("[data-tauri-drag-region]").length === 1 && !document.querySelector('.studio [data-tauri-drag-region]'),
      "The drag region stays outside the interactive workbench",
    );

    let enginePidBeforeClose;
    if (phase === "runtime") {
      assert(!document.querySelector('.engine-callout'), 'The native workbench has no engine startup banner');
      // Launch warm-up: the engine boots in the background without user action.
      try {
        await condition(() => document.documentElement.dataset.runtimeState === "ready", dom);
      } catch (error) {
        throw new Error(`${error.message} | runtimeState=${document.documentElement.dataset.runtimeState} | engineError=${document.querySelector(".engine-error")?.textContent || ""} | homeHint=${document.querySelector("#home-hint")?.textContent || ""}`);
      }
      assert(window.AgentStudioRuntime.ready, "Launching the workbench warms the local engine in the background");
      assert((await invoke('smoke_job_processes')) >= 2, "The warmed engine runs inside the Windows job");
      window.AgentStudioRuntime.open();
      assert(document.querySelector('#pref-theme') && !document.querySelector('#pref-reminders'), 'Settings expose appearance without the retired reminder preference');
      window.AgentStudioRuntime.close();
      document.querySelector('#refresh-sessions').click();
      await condition(() => window.AgentStudioRuntime.ready, dom);
      assert(window.AgentStudioRuntime.ready, "History refresh works against the warmed engine");

      const { renderMarkdown } = await import('./message-renderer.js');
      const rendered = document.createElement('div'); rendered.innerHTML = renderMarkdown('## 原生排版\n\n```js\nconst safe = "<literal>";\n```\n<img src=x onerror=alert(1)>');
      assert(rendered.querySelector('h2')?.textContent === '原生排版' && rendered.querySelector('[data-copy-code]') && rendered.querySelector('code').textContent.includes('<literal>'), 'Pinned Markdown libraries render literal code and copy controls inside WebView2');
      assert(!rendered.querySelector('img,script,iframe'), 'Untrusted message HTML stays inactive in the native WebView');
      assert(typeof navigator.clipboard?.writeText === 'function' || document.queryCommandSupported('copy'), 'The native WebView exposes a clipboard write path');
      const transfer = new DataTransfer(); transfer.items.add(new File(['NATIVE_FILE_CONTEXT'], 'native-context.txt'));
      const fileInput = document.querySelector('#attachment-input'); fileInput.files = transfer.files; fileInput.dispatchEvent(new Event('change', { bubbles: true }));
      await condition(() => document.querySelector('.attachment-chip')?.textContent.includes('native-context.txt'), dom);
      assert(true, 'The native File API reads selected text into a removable context chip');
      document.querySelector('.attachment-chip button').click();
      assert(!document.querySelector('.attachment-chip'), 'Removing native file context leaves the composer clean');

      document.querySelector("#runtime-open").click();
      const status = await invoke("runtime_request", { action: "status", payload: null });
      assert(status.version === "0.104.0" && typeof status.chatReady === "boolean", "Local runtime status stays independent of model detection");
      assert((await invoke("smoke_job_processes")) >= 2, "Bridge and CLI descendants belong to the Windows job");
      const desktopPrefs = await invoke('desktop_action', { action: 'preferences' });
      assert(!(await invoke('smoke_notice_exists')), 'Startup does not create an unused reminder WebView');
      const location = { kind: 'error', file: 'app.js', line: 123, column: 4 };
      await invoke('desktop_action', { action: 'rendererError', payload: location });
      const diagnostics = await invoke('smoke_diagnostics');
      assert(diagnostics.length <= 32 && Object.entries(location).every(([key, value]) => diagnostics.at(-1).location[key] === value), 'Native diagnostics persist only the bounded validated location');
      let invalidDiagnostic = false;
      try { await invoke('desktop_action', { action: 'rendererError', payload: { ...location, message: 'PRIVATE_FIXTURE' } }); } catch { invalidDiagnostic = true; }
      assert(invalidDiagnostic, 'Native diagnostics reject extra payload and private exception text');
      await invoke('desktop_action', { action: 'setPreferences', payload: { ...desktopPrefs, background: true } });
      const ownerBeforeHide = (await invoke('runtime_request', { action: 'status', payload: null })).pid;
      document.querySelector('#window-close').click();
      await condition(async () => !(await invoke('smoke_probe'))[5], dom);
      assert((await invoke('runtime_request', { action: 'status', payload: null })).pid === ownerBeforeHide, 'Closing the window hides it while retaining the same engine');
      await invoke('desktop_action', { action: 'show' });
      await condition(async () => (await invoke('smoke_probe'))[5], dom);
      assert(true, 'The tray show action restores the existing native window');

      const scheduleState = await invoke("runtime_request", { action: "schedules", payload: { action: "list" } });
      assert(scheduleState.supported && Array.isArray(scheduleState.schedules), "The native desktop exposes the owned scheduler protocol");
      assert(!document.querySelector('#schedules-page, #notices-page, .sidebar #theme-toggle'), 'Retired task pages and appearance controls are absent from Home');
      document.querySelector("#runtime-open").click();
      document.querySelector('[data-settings-tab="projects"]').click();
      const projectPath = await invoke("smoke_project_path");
      const field = document.querySelector('#engine-project-form [name="path"]');
      field.value = projectPath;
      document.querySelector("#engine-project-form").requestSubmit();
      const folderName = projectPath.split(/[\\/]/).at(-1).toLowerCase();
      // MSIX filesystem redirection may canonicalize AppData to LocalCache.
      await condition(() => !document.querySelector('#engine-project-form button').disabled && Array.from(document.querySelectorAll(".engine-projects span")).some((element) => element.textContent.split(/[\\/]/).at(-1).toLowerCase() === folderName), dom);
      assert(true, "The desktop form registers a real Chinese-path project");
      document.querySelector('[data-settings-tab="general"]').click();
      assert(document.querySelector('#pref-theme') && !document.querySelector('[data-engine="stop"]') && !document.querySelector('[data-engine="start"]'), 'The engine stays invisible: settings expose no engine controls');
      // Engine lifecycle is fully automatic; the owned runtime API drives it for verification.
      await window.AgentStudioRuntime.stop();
      await condition(() => document.documentElement.dataset.runtimeState === "stopped", dom);
      assert((await invoke("smoke_job_processes")) === 0, "Stop drains the entire Windows job before reporting success");
      await window.AgentStudioRuntime.start();
      await condition(() => document.documentElement.dataset.runtimeState === "ready", dom);
      enginePidBeforeClose = (await invoke("runtime_request", { action: "status", payload: null })).pid;
      document.querySelector('[data-engine="close"]').click();
      assert(document.querySelector('#runtime-dialog').hidden, "The settings close button dismisses the panel after a verified engine restart");
    } else if (phase === "second") {
      assert(initial[0], "Maximized window state restored after restart");
      await nativeWindow.toggleMaximize();
      await condition(async () => !(await invoke("smoke_probe"))[0], resize);
      const restored = await invoke("smoke_probe");
      assert(
        Math.abs(restored[3] - 1136) <= 2 && Math.abs(restored[4] - 792) <= 2,
        "Normal window size restored after restart",
      );
      assert(
        localStorage.getItem("agent-studio-native-smoke") === "retained",
        "WebView2 local storage survives restart",
      );
      localStorage.removeItem("agent-studio-native-smoke");
    } else {
      if (initial[0]) {
        await nativeWindow.toggleMaximize();
        await condition(async () => !(await invoke("smoke_probe"))[0], resize);
      }
      await invoke("smoke_resize");
      await condition(
        async () => (await invoke("smoke_probe"))[3] === 1136,
        resize,
      );
      assert(true, "Native window is resizable");
      document.querySelector('#window-maximize').click();
      await condition(
        async () =>
          (await invoke("smoke_probe"))[0],
        dom,
      );
      assert(
        true,
        "The integrated maximize button maximizes the native window",
      );
      document.querySelector('#window-maximize').click();
      await condition(
        async () =>
          !(await invoke("smoke_probe"))[0],
        dom,
      );
      assert(true, "Restore button returns to the normal native window");
      document.querySelector('#window-minimize').click();
      await condition(async () => (await invoke("smoke_probe"))[1], resize);
      assert(true, "Minimize button minimizes the native window");
      await invoke("smoke_unminimize");
      await condition(async () => !(await invoke("smoke_probe"))[1], resize);
      localStorage.setItem("agent-studio-native-smoke", "retained");
      await nativeWindow.toggleMaximize();
      await condition(async () => (await invoke("smoke_probe"))[0], resize);
    }
    assert(errors.length === 0, "No JavaScript runtime errors");
    await invoke("smoke_finish", {
      report: JSON.stringify({ ok: true, phase, owner, checks, errors, enginePidBeforeClose }),
    });
    await invoke("desktop_action", { action: "exit" });
  } catch (error) {
    await invoke("smoke_finish", {
      report: JSON.stringify({
        ok: false,
        owner,
        checks,
        errors,
        error: String(error),
        ownedProcesses: await invoke("smoke_job_process_images").catch(() => []),
      }),
    });
    await invoke("desktop_action", { action: "exit" });
  }
})();
