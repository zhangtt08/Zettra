import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { homedir } from 'node:os';
import { parse as parseToml } from 'smol-toml';
import { z } from 'zod';
import { MAGPIE_TOKEN, normalizeMagpieGateway } from '@lody/shared';
import { mergeLoopbackNoProxy } from '@lody/shared/proxy-env';
import { getLodyDataDir } from '@lody/shared/node/installation-profile';

const modelSchema = z.object({
  id: z
    .string()
    .min(1)
    .max(256)
    .regex(/^[^\s\p{Cc}]+$/u),
  display_name: z.string().max(256).optional(),
  reasoning: z.boolean().optional(),
  supported_reasoning_levels: z
    .array(
      z.object({
        effort: z.enum(['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra']),
      })
    )
    .max(8)
    .optional(),
  context_window: z.number().int().positive().max(100_000_000).optional(),
  max_output_tokens: z.number().int().positive().max(100_000_000).optional(),
  modalities: z.object({ input: z.array(z.string().max(32)).max(8).default(['text']) }).optional(),
});
const catalogSchema = z.object({ data: z.array(modelSchema).min(1).max(2048) });
export type MagpieModel = z.infer<typeof modelSchema>;

// These public caller tokens select Magpie's own per-client catalog and routing.
export function magpieCallerToken(agentType?: string): string {
  return agentType === 'codex' ? 'magpie-codex' : agentType === 'deepseek' ? 'magpie-dsh' : MAGPIE_TOKEN;
}

const clientLists = z.record(z.string(), z.array(z.string().max(256)).max(4096));
const desktopSettingsSchema = z.object({
  pickedModels: clientLists.optional(), hiddenModels: clientLists.optional(),
  orderedModels: clientLists.optional(), visible: clientLists.optional(),
});
async function readOptionalConfiguration(file: string): Promise<string> {
  try {
    const content = await readFile(file, 'utf8');
    if (Buffer.byteLength(content) > 2 * 1024 * 1024) throw new Error('本机配置文件过大');
    return content;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return '';
    throw error;
  }
}

export async function assertDesktopMagpieAvailable(gateway: string, agentType: string, fetcher: typeof fetch = fetch): Promise<void> {
  const base = normalizeMagpieGateway(gateway);
  try { await readMagpieModels(base, undefined, fetcher, agentType); }
  catch {
    throw new Error(`本地 Magpie 网关不可用（${new URL(base).host}），提交前检测未通过，未派发模型请求。请启动已配置的网关或更换可用模型后重试。`);
  }
}

export async function assertZcodeMagpieAvailable(model: string | undefined, file: string, fetcher: typeof fetch = fetch): Promise<void> {
  if (!model?.startsWith('magpie\\')) return;
  const schema = z.object({ provider: z.object({ magpie: z.object({ options: z.object({ baseURL: z.string().max(256) }) }) }) });
  let endpoint: string;
  try { endpoint = schema.parse(JSON.parse(await readOptionalConfiguration(file))).provider.magpie.options.baseURL; }
  catch { throw new Error('无法核对 ZCode 的 Magpie 配置，未派发请求；请检查本机配置后重试'); }
  let gateway: string;
  try {
    const url = new URL(endpoint);
    if (url.username || url.password || url.search || url.hash || !['', '/', '/v1', '/v1/'].includes(url.pathname)) return;
    gateway = normalizeMagpieGateway(url.origin);
  }
  catch { return; } // Native remote/custom endpoints keep their existing adapter behavior.
  await assertDesktopMagpieAvailable(gateway, 'zcode', fetcher);
}

/** Project routing/list preferences only; credentials and native profiles stay in place. */
export async function readDesktopMagpieBindings(gateway: string, paths: { settings?: string; codex?: string } = {}) {
  const base = new URL(normalizeMagpieGateway(gateway));
  const configRoot = process.env.XDG_CONFIG_HOME && isAbsolute(process.env.XDG_CONFIG_HOME)
    ? process.env.XDG_CONFIG_HOME : join(homedir(), '.config');
  const settingsText = await readOptionalConfiguration(paths.settings ?? join(configRoot, 'magpie', 'settings.json'));
  let settings: z.infer<typeof desktopSettingsSchema>;
  try { settings = desktopSettingsSchema.parse(settingsText ? JSON.parse(settingsText) : {}); }
  catch { throw new Error('Magpie 配置格式无效，请在 Magpie 中检查设置'); }
  let native: Record<string, unknown> = {};
  let nativeInvalid = false;
  try {
    const nativeText = await readOptionalConfiguration(paths.codex ?? join(process.env.CODEX_HOME || join(homedir(), '.codex'), 'config.toml'));
    native = nativeText ? parseToml(nativeText) : {};
  } catch { nativeInvalid = true; }
  const provider = typeof native.model_provider === 'string' ? native.model_provider : 'openai';
  const providers = z.record(z.string(), z.unknown()).safeParse(native.model_providers);
  const selectedProvider = z.object({ base_url: z.string().optional() }).safeParse(providers.success ? providers.data[provider] : undefined);
  const endpoint = provider === 'openai' ? native.openai_base_url : selectedProvider.success ? selectedProvider.data.base_url : undefined;
  let codexConnected = false;
  if (typeof endpoint === 'string') {
    try {
      const url = new URL(endpoint);
      codexConnected = url.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)
        && (url.port || '80') === (base.port || '80') && !url.username && !url.password;
    } catch { /* A different or invalid native endpoint is not this gateway. */ }
  }
  return Object.fromEntries(['codex', 'deepseek'].map((agentType) => {
    const id = agentType === 'deepseek' ? 'dsh' : 'codex';
    const lists = [settings.pickedModels, settings.hiddenModels, settings.orderedModels, settings.visible]
      .map((list) => list?.[id]);
    const configured = lists.some((list) => list !== undefined) || (agentType === 'codex' && codexConnected);
    const fingerprint = createHash('sha256').update(JSON.stringify({ lists, connected: agentType === 'codex' && codexConnected })).digest('hex');
    return [agentType, { configured, fingerprint, error: agentType === 'codex' && nativeInvalid && !configured ? '无法读取 Codex 原生配置' : undefined }];
  }));
}

/** Bound bytes before decoding; never follow a gateway redirect to a different service. */
async function readJson(url: string, signal: AbortSignal, fetcher: typeof fetch, token = MAGPIE_TOKEN): Promise<unknown> {
  const response = await fetcher(url, {
    headers: { Authorization: `Bearer ${token}` },
    redirect: 'error',
    signal,
  });
  if (!response.ok || !response.body) throw new Error('Magpie gateway is unavailable');
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > 2 * 1024 * 1024) throw new Error('Magpie catalog is too large');
      chunks.push(value);
    }
  } finally {
    await reader.cancel();
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

export async function readMagpieModels(
  gateway: string,
  signal?: AbortSignal,
  fetcher: typeof fetch = fetch,
  agentType?: string
): Promise<MagpieModel[]> {
  const base = normalizeMagpieGateway(gateway);
  const bounded = AbortSignal.any([AbortSignal.timeout(15_000), ...(signal ? [signal] : [])]);
  const hello = z
    .object({ name: z.literal('magpie') })
    .safeParse(await readJson(`${base}/api/hello`, bounded, fetcher, magpieCallerToken(agentType)));
  if (!hello.success) throw new Error('The local endpoint is not Magpie');
  const parsed = catalogSchema.safeParse(await readJson(`${base}/v1/models`, bounded, fetcher, magpieCallerToken(agentType)));
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw new Error(`Magpie returned an invalid or empty model catalog (${issue?.path.join('.')}: ${issue?.code})`);
  }
  if (new Set(parsed.data.data.map((m) => m.id)).size !== parsed.data.data.length)
    throw new Error('Magpie returned duplicate models');
  return parsed.data.data;
}

export function buildMagpieCodexCatalog(models: readonly MagpieModel[]) {
  return {
    models: models.map((m, i) => ({
      slug: m.id,
      display_name: m.display_name ?? m.id,
      description: `${m.display_name ?? m.id} via Magpie`,
      base_instructions:
        'You are a coding assistant. Help the user complete their software development tasks accurately and safely.',
      default_reasoning_level:
        m.supported_reasoning_levels?.find((l) => l.effort === 'medium')?.effort ??
        m.supported_reasoning_levels?.[0]?.effort ??
        null,
      supported_reasoning_levels: (m.supported_reasoning_levels ?? []).map((l) => ({
        ...l,
        description: l.effort,
      })),
      shell_type: 'unified_exec',
      visibility: 'list',
      supported_in_api: true,
      priority: i,
      support_verbosity: false,
      default_verbosity: null,
      apply_patch_tool_type: 'freeform',
      truncation_policy: { mode: 'tokens', limit: 10000 },
      experimental_supported_tools: [],
      input_modalities: m.modalities?.input.includes('image') ? ['text', 'image'] : ['text'],
      context_window: m.context_window ?? 128000,
      supports_parallel_tool_calls: true,
    })),
  };
}

export function buildMagpiePiCatalog(gateway: string, models: readonly MagpieModel[]) {
  return {
    providers: {
      magpie: {
        baseUrl: `${gateway}/v1`,
        api: 'openai-completions',
        apiKey: MAGPIE_TOKEN,
        models: models.map((m) => ({
          id: m.id,
          name: m.display_name ?? m.id,
          reasoning: m.reasoning ?? false,
          input: m.modalities?.input.includes('image') ? ['text', 'image'] : ['text'],
          contextWindow: m.context_window ?? 128000,
          maxTokens: m.max_output_tokens ?? 8192,
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
        })),
      },
    },
  };
}

// JSON string escaping is also valid for TOML basic strings. Catalog text is
// always quoted, including table keys, so model IDs cannot inject configuration.
const quoted = (value: string) => JSON.stringify(value).replace(/\u007f/g, '\\u007f');
const stringArray = (values: readonly string[]) => `[${values.map(quoted).join(', ')}]`;

export function buildMagpieKimiConfig(gateway: string, models: readonly MagpieModel[]): string {
  return [
    `default_model = ${quoted(`magpie/${models[0]!.id}`)}`,
    '[providers.magpie]',
    'type = "kimi"',
    `base_url = ${quoted(`${gateway}/v1`)}`,
    `api_key = ${quoted(MAGPIE_TOKEN)}`,
    ...models.flatMap((m) => {
      const efforts = (m.supported_reasoning_levels ?? [])
        .map((l) => l.effort)
        .filter((e) => e !== 'none');
      return [
        `[models.${quoted(`magpie/${m.id}`)}]`,
        'provider = "magpie"',
        `model = ${quoted(m.id)}`,
        `display_name = ${quoted(m.display_name ?? m.id)}`,
        `max_context_size = ${m.context_window ?? 128000}`,
        `max_output_size = ${m.max_output_tokens ?? 8192}`,
        `capabilities = ${stringArray(['tool_use', ...(m.modalities?.input.includes('image') ? ['image_in'] : []), ...(m.reasoning || efforts.length ? ['thinking'] : [])])}`,
        ...(efforts.length
          ? [
              `support_efforts = ${stringArray(efforts)}`,
              `default_effort = ${quoted(efforts.includes('medium') ? 'medium' : efforts[0]!)}`,
            ]
          : []),
      ];
    }),
    '',
  ].join('\n');
}

export function buildMagpieGrokConfig(gateway: string, models: readonly MagpieModel[]): string {
  return [
    '[models]',
    `default = ${quoted(`magpie/${models[0]!.id}`)}`,
    `allowed_models = ${stringArray(models.map((m) => `magpie/${m.id}`))}`,
    `session_summary = ${quoted(`magpie/${models[0]!.id}`)}`,
    `prompt_suggestion = ${quoted(`magpie/${models[0]!.id}`)}`,
    `web_search = ${quoted(`magpie/${models[0]!.id}`)}`,
    `image_description = ${quoted(`magpie/${models.find((m) => m.modalities?.input.includes('image'))?.id ?? models[0]!.id}`)}`,
    '[features]',
    'campaigns = false',
    ...models.flatMap((m) => [
      `[model.${quoted(`magpie/${m.id}`)}]`,
      `model = ${quoted(m.id)}`,
      `name = ${quoted(m.display_name ?? m.id)}`,
      `base_url = ${quoted(`${gateway}/v1`)}`,
      `api_key = ${quoted(MAGPIE_TOKEN)}`,
      'api_backend = "chat_completions"',
      `context_window = ${m.context_window ?? 128000}`,
      `max_completion_tokens = ${m.max_output_tokens ?? 8192}`,
      ...(m.supported_reasoning_levels?.length
        ? [
            `reasoning_efforts = ${stringArray(m.supported_reasoning_levels.map((l) => l.effort).filter((e) => e !== 'ultra'))}`,
          ]
        : []),
    ]),
    '',
  ].join('\n');
}

async function writeAtomic(path: string, value: unknown): Promise<void> {
  const temporary = `${path}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, typeof value === 'string' ? value : JSON.stringify(value), {
      mode: 0o600,
    });
    await rename(temporary, path);
  } finally {
    await rm(temporary, { force: true });
  }
}

/** Local generated catalogs live outside the user's native profiles. */
export async function prepareMagpieRuntime(
  agentType: string,
  gateway: string,
  signal?: AbortSignal,
  root = join(getLodyDataDir(), 'magpie'),
  fetcher: typeof fetch = fetch,
  inheritNativeSettings = false
): Promise<{ env: Record<string, string>; args: string[] }> {
  const base = normalizeMagpieGateway(gateway);
  if (!['claude', 'codex', 'pi', 'deepseek', 'kimi', 'grok', 'bub'].includes(agentType))
    throw new Error('Unsupported Magpie runtime');
  const models = await readMagpieModels(base, signal, fetcher, agentType);
  const token = magpieCallerToken(agentType);
  signal?.throwIfAborted();
  const first = models[0];
  if (!first) throw new Error('Magpie has no enabled models');
  if (agentType === 'claude')
    return {
      args: [],
      env: {
        ANTHROPIC_BASE_URL: base,
        ANTHROPIC_AUTH_TOKEN: MAGPIE_TOKEN,
        ANTHROPIC_MODEL: first.id,
        CLAUDE_MODEL_CONFIG: JSON.stringify({ availableModels: models.map((m) => m.id) }),
      },
    };
  if (agentType === 'deepseek')
    return { args: [], env: { DEEPSEEK_BASE_URL: `${base}/v1`, DEEPSEEK_API_KEY: token } };
  if (agentType === 'bub') {
    // Python HTTP clients can inherit macOS system proxies even without HTTP_PROXY.
    const bypass = mergeLoopbackNoProxy(process.env.NO_PROXY, process.env.no_proxy);
    return {
      args: [],
      env: {
        BUB_MODEL: `openai:${first.id}`,
        BUB_MAX_TOKENS: String(first.max_output_tokens ?? 8192),
        BUB_API_BASE: `${base}/v1`,
        BUB_API_KEY: MAGPIE_TOKEN,
        BUB_PROVIDERS: '{}',
        BUB_FALLBACK_MODELS: '[]',
        NO_PROXY: bypass,
        no_proxy: bypass,
      },
    };
  }
  const directory = join(
    root,
    createHash('sha256').update(base).digest('hex').slice(0, 24),
    agentType
  );
  await mkdir(directory, { recursive: true, mode: 0o700 });
  if (agentType === 'kimi' || agentType === 'grok') {
    const config =
      agentType === 'kimi'
        ? buildMagpieKimiConfig(base, models)
        : buildMagpieGrokConfig(base, models);
    await writeAtomic(join(directory, 'config.toml'), config);
    return {
      args: [],
      env:
        agentType === 'kimi'
          ? { KIMI_CODE_HOME: directory, KIMI_MODEL_NAME: '' }
          : {
              GROK_HOME: directory,
              GROK_CONFIG: '{}',
              GROK_DEFAULT_MODEL: `magpie/${first.id}`,
              GROK_WEB_SEARCH_MODEL: `magpie/${first.id}`,
            },
    };
  }
  if (agentType === 'pi') {
    await writeAtomic(join(directory, 'models.json'), buildMagpiePiCatalog(base, models));
    return {
      args: ['--provider', 'magpie', '--model', first.id],
      env: { PI_CODING_AGENT_DIR: directory },
    };
  }
  // Content-addressed catalogs keep concurrent launches on their exact snapshot.
  const catalog = buildMagpieCodexCatalog(models);
  const catalogPath = join(
    directory,
    `models-${createHash('sha256').update(JSON.stringify(catalog)).digest('hex').slice(0, 24)}.json`
  );
  await writeAtomic(catalogPath, catalog);
  const config = JSON.stringify({
    // Keep the existing thread/history store while loading native skills and MCP.
    ...(inheritNativeSettings ? { sqlite_home: directory } : {}),
    model_provider: 'magpie',
    model: first.id,
    model_catalog_json: catalogPath,
    model_providers: {
      magpie: {
        name: 'Magpie',
        base_url: `${base}/v1`,
        env_key: 'OPENAI_API_KEY',
        wire_api: 'responses',
        requires_openai_auth: false,
      },
    },
  });
  return {
    args: [],
    env: {
      // Desktop native settings stay live; the provider overlay never copies auth.
      ...(inheritNativeSettings ? {} : { CODEX_HOME: directory }),
      OPENAI_API_KEY: token,
      MODEL_PROVIDER: 'magpie',
      CODEX_CONFIG: config,
      // The adapter applies this overlay before native model/list and auth checks.
      LODY_CODEX_PROFILE_CONFIG: config,
    },
  };
}
