// Keep transport details out of product messages. Only bounded diagnostic
// metadata is retained, never raw paths, provider output or user inputs.
let lastDiagnostic;
let sequence = 0;
const diagnosticIds = new Map();

export function runtimeDiagnostic() { return lastDiagnostic; }

const engineMarker = /\blody(?:ai)?\b|\bLODY_[A-Z_]+\b/i;
const technical = /\broost\b|\bflock-wasm\b|\bIPC\b|\b(?:auth_required|unauthorized|model_request_failed)\b|\bauthentication required\b|node:internal|ERR_[A-Z_]+|\\pipe\\|\b(?:ENOENT|ECONNREFUSED|ECONNRESET|EPIPE|ETIMEDOUT|EACCES|EPERM|ENOTFOUND|EAI_AGAIN)\b/i;

// 引擎对未接入独立对话目录的 Agent 统一返回同一句长解释；界面上重复整句
// 只会刷屏，统一折叠为短徽标文案（完整语义保留在悬浮提示与文档）。
export const RESTRICTED_HISTORY = '这个 Agent 尚未验证独立对话目录，暂不启动以保护原生客户端历史';
export function shortReason(value) {
  if (typeof value !== 'string') return value;
  return value.includes('独立对话目录') ? '历史保护受限' : value;
}

export function runtimeMessage(value, action = 'runtime') {
  if (value == null || value === '') return '';
  let raw = typeof value === 'string' ? value : value.message ?? String(value);
  if (raw.includes('独立对话目录')) return '历史保护受限';
  if (/Cannot launch DeepSeek Harness.*npx|npx-cli\.js is missing beside/i.test(raw)) {
    return 'DeepSeek Harness 需要 npm。安装含 npm 的 Node.js 后可重试。自定义安装请确认 PATH。';
  }
  if (action === 'chatRefresh' && /会话请求超时|ETIMEDOUT|timed out/i.test(raw)) {
    return '模型目录读取超时。首次连接可能还在准备组件，可稍后再次检测。';
  }
  const engineError = engineMarker.test(raw);
  if (!engineError && !technical.test(raw)) {
    // Preserve actionable product errors and older persisted workflow states.
    return raw.replace(/本地引擎|后台引擎|引擎/g, '后台服务');
  }
  let code = 'SERVICE_FAILURE';
  let message = '操作未完成，请核对当前状态。';
  if (/\b(?:401|auth_required|unauthorized)\b|\bauthentication required\b|未登录|登录过期/i.test(raw)) {
    code = 'SIGN_IN_REQUIRED';
    message = '请在该 Agent 的客户端完成登录，再检测连接。';
  } else if (/\bmodel_request_failed\b/i.test(raw)) {
    code = 'MODEL_REQUEST_FAILED';
    message = 'Agent 未能完成模型请求。请在原客户端核对所选模型和服务状态后重试。';
  } else if (/\b(?:ETIMEDOUT|timeout)\b|超时/i.test(raw)) {
    code = 'TIMEOUT';
    message = '响应超时，请先核对操作结果。';
  } else if (/\b(?:EPERM|EACCES)\b/i.test(raw)) {
    code = 'ACCESS_DENIED';
    message = '访问受限，请检查所选目录或程序的权限。';
  } else if (/\b(?:ECONNREFUSED|ECONNRESET|EPIPE|ENOTFOUND|EAI_AGAIN)\b|\\pipe\\/i.test(raw)) {
    code = 'CONNECTION_LOST';
    message = '连接中断，请检查连接后重试。';
  } else if (/\bENOENT\b/i.test(raw)) {
    code = 'PROGRAM_MISSING';
    message = '找不到所需程序，请检查安装或设置中的程序路径。';
  }
  const component = engineError ? '后台服务' : 'Zettra';
  const key = [code, action, component].join(':');
  if (!diagnosticIds.has(key)) diagnosticIds.set(key, 'ZT-' + String(++sequence).padStart(3, '0'));
  lastDiagnostic = { id: diagnosticIds.get(key), code, action, component };
  return message + '（' + lastDiagnostic.id + '）';
}

function projectStatus(result, action) {
  if (!result || typeof result !== 'object') return result;
  if (Array.isArray(result)) return result.map((row) => projectStatus(row, action));
  let copy = result;
  for (const field of ['error', 'warning', 'idleBlocked', 'unavailableReason']) {
    if (typeof result[field] !== 'string') continue;
    const message = runtimeMessage(result[field], action);
    if (message !== result[field]) copy = { ...copy, [field]: message };
  }
  if ((action === 'collaboration' || action === 'parallel') && result.run) {
    const run = projectStatus(result.run, action);
    if (run !== result.run) copy = { ...copy, run };
  }
  return copy;
}

export function collaborationStatus(result) { return projectStatus(result, 'collaboration'); }

async function invokeRuntime(command, args, action) {
  try {
    return projectStatus(await window.__TAURI__.core.invoke(command, args), action);
  } catch (failure) {
    throw runtimeMessage(failure, action) || '操作未完成，请核对当前状态。';
  }
}

export function runtimeRequest(action, payload) {
  return invokeRuntime('runtime_request', { action, payload: payload ?? null }, action);
}

export function profileRequest(request) {
  return invokeRuntime('profile_backup', { request }, 'profileBackup');
}
