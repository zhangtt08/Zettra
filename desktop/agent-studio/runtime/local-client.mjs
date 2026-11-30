import http from "node:http";
import { createHash } from "node:crypto";
import os from "node:os";
import path from "node:path";

export function runtimeId(dataDir = process.env.LODY_DATA_DIR) {
  if (!dataDir || !path.win32.isAbsolute(dataDir)) throw new Error('引擎需要独立的绝对目录');
  return createHash('sha256').update(path.win32.normalize(dataDir).replace(/[\\/]+$/, '').toLowerCase()).digest('hex').slice(0, 32);
}

export function socketPaths(dataDir = process.env.LODY_DATA_DIR) {
  const user = os.userInfo();
  const suffix = createHash("sha256").update(`${user.uid}:${user.username}:${os.homedir()}`).digest("hex").slice(0, 16);
  const isolated = `${suffix}-${runtimeId(dataDir)}`;
  return {
    probe: `\\\\.\\pipe\\lody-oss-probe-${isolated}`,
    control: `\\\\.\\pipe\\lody-oss-control-${isolated}`,
  };
}

// The bridge accepts no URL, endpoint, shell command or arbitrary RPC from WebView.
export function request(socketPath, requestPath, body, timeout = 8000) {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? undefined : JSON.stringify(body);
    const req = http.request({
      agent: false,
      socketPath, path: requestPath, method: data ? "POST" : "GET",
      headers: { "x-lody-local-control": "1", ...(data ? { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(data) } : {}) },
    }, (res) => {
      const chunks = [];
      let size = 0;
      res.on("data", (chunk) => {
        size += chunk.length;
        if (size > 2 * 1024 * 1024) req.destroy(new Error("本地引擎返回的数据超过限制"));
        else chunks.push(chunk);
      });
      res.on("error", reject);
      res.on("end", () => {
        try {
          const result = JSON.parse(Buffer.concat(chunks).toString("utf8"));
          if (res.statusCode !== 200 || result.ok === false) throw Object.assign(new Error(result.message || result.error || `IPC ${res.statusCode}`), { remoteCode: result.error, remoteType: result.type });
          resolve(result);
        } catch (error) { reject(error); }
      });
    });
    const timer = setTimeout(() => req.destroy(new Error("本地引擎响应超时")), timeout);
    req.on("close", () => clearTimeout(timer));
    req.on("error", reject);
    req.end(data);
  });
}

export function projectRows(response) {
  if (response.type !== "local-project/list" || !Array.isArray(response.result?.workspaces)) throw new Error("无效的项目目录响应");
  return response.result.workspaces.flatMap((workspace) => workspace.projects.map((project) => ({
    id: project.localProjectId ?? project.id,
    name: project.name,
    path: project.rootPath,
    workspaceId: workspace.workspaceId,
  })));
}
