import { mkdtemp, readFile, rm, readdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { parse as parseToml } from 'smol-toml';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { prepareMagpieRuntime, readMagpieModels, readDesktopMagpieBindings, assertDesktopMagpieAvailable, assertZcodeMagpieAvailable } from './magpie-runtime';
const gateway = 'http://127.0.0.1:3425';
const models = [
  {
    id: 'vendor/model',
    display_name: 'Test model',
    reasoning: true,
    supported_reasoning_levels: [{ effort: 'medium' }],
    context_window: 64000,
    max_output_tokens: 4096,
    modalities: { input: ['text', 'image'] },
  },
];
const directories: string[] = [];
afterEach(async () => {
  vi.unstubAllEnvs();
  await Promise.all(directories.splice(0).map((d) => rm(d, { recursive: true, force: true })));
});
const fetcher: typeof fetch = async (input, init) => {
  expect(init?.redirect).toBe('error');
  expect(['Bearer magpie-lody', 'Bearer magpie-codex', 'Bearer magpie-dsh']).toContain(new Headers(init?.headers).get('Authorization'));
  if (String(input) === `${gateway}/api/hello`) return Response.json({ name: 'magpie' });
  if (String(input) === `${gateway}/v1/models`) return Response.json({ data: models });
  throw new Error('Unexpected destination');
};
async function root() {
  const d = await mkdtemp(join(tmpdir(), 'lody-magpie-test-'));
  directories.push(d);
  return d;
}

it('desktop preflight rejects an offline or wrong local gateway without leaking its response, and recovers on the next attempt', async () => {
  await expect(assertDesktopMagpieAvailable(gateway, 'zcode', async () => { throw Error('private transport detail'); })).rejects.toThrow('网关不可用');
  await expect(assertDesktopMagpieAvailable(gateway, 'zcode', async () => Response.json({ name: 'other', secret: 'private' }))).rejects.toThrow('网关不可用');
  await expect(assertDesktopMagpieAvailable(gateway, 'zcode', fetcher)).resolves.toBeUndefined();
});

it('ZCode preflight reads only its selected local Magpie endpoint, leaves the profile untouched, and skips unrelated models', async () => {
  const directory = await root(), file = join(directory, 'config.json');
  const content = JSON.stringify({ provider: { magpie: { options: { baseURL: gateway, apiKey: 'synthetic-not-exported' } } } });
  await writeFile(file, content);
  await expect(assertZcodeMagpieAvailable('magpie\\vendor/model', file, fetcher)).resolves.toBeUndefined();
  await writeFile(file, JSON.stringify({ provider: { magpie: { options: { baseURL: gateway + '/v1' } } } }));
  await expect(assertZcodeMagpieAvailable('magpie\\vendor/model', file, fetcher)).resolves.toBeUndefined();
  const forbidden: typeof fetch = async () => { throw Error('must not request an unrelated endpoint'); };
  await expect(assertZcodeMagpieAvailable('native/model', file, forbidden)).resolves.toBeUndefined();
  await writeFile(file, JSON.stringify({ provider: { magpie: { options: { baseURL: 'https://vendor.invalid/v1' } } } }));
  await expect(assertZcodeMagpieAvailable('magpie\\vendor/model', file, forbidden)).resolves.toBeUndefined();
  await writeFile(file, content);
  await expect(assertZcodeMagpieAvailable('magpie\\vendor/model', file, forbidden)).rejects.toThrow('网关不可用');
  expect(await readFile(file, 'utf8')).toBe(content);
});
describe('Magpie runtime preparation', () => {
  it('keeps every scoped model and the desktop native Codex home while overriding only routing', async () => {
    const directory = await root();
    const native = await root();
    const nativeConfig = '[mcp_servers.synthetic]\ncommand = "native-mcp"\n[skills]\nconfig = []\n';
    await writeFile(join(native, 'config.toml'), nativeConfig);
    await writeFile(join(native, 'auth.json'), '{"fixture":"must-stay-native"}');
    vi.stubEnv('CODEX_HOME', native);
    const scoped = Array.from({ length: 17 }, (_, i) => ({ id: `dsh-vendor/model-${i}`, display_name: `Model ${i}` }));
    const many: typeof fetch = async (input, init) => String(input).endsWith('/models')
      ? Response.json({ data: scoped }) : fetcher(input, init);
    expect((await readMagpieModels(gateway, undefined, many, 'deepseek')).map((m) => m.id)).toEqual(scoped.map((m) => m.id));
    const launch = await prepareMagpieRuntime('codex', gateway, undefined, directory, many, true);
    expect({ ...process.env, ...launch.env }.CODEX_HOME).toBe(native);
    const overlay = JSON.parse(launch.env.CODEX_CONFIG!);
    expect(overlay.sqlite_home.startsWith(directory)).toBe(true);
    expect(overlay.sqlite_home).not.toBe(native);
    expect(overlay.mcp_servers).toBeUndefined();
    expect(overlay.skills).toBeUndefined();
    expect(overlay.model_providers.magpie.requires_openai_auth).toBe(false);
    const catalog = JSON.parse(await readFile(overlay.model_catalog_json, 'utf8'));
    expect(catalog.models.map((m: { slug: string }) => m.slug)).toEqual(scoped.map((m) => m.id));
    expect(await readFile(join(native, 'config.toml'), 'utf8')).toBe(nativeConfig);
    expect((await readdir(directory, { recursive: true })).some((file) => basename(file) === 'auth.json')).toBe(false);
    expect(await readFile(join(native, 'auth.json'), 'utf8')).toBe('{"fixture":"must-stay-native"}');
  });
  it('treats omitted input modalities as text without accepting malformed declarations', async () => {
    const catalog: typeof fetch = async (input, init) =>
      String(input).endsWith('/models')
        ? Response.json({ data: [{ id: 'text-only', modalities: { output: ['text'] } }] })
        : fetcher(input, init);
    const parsed = await readMagpieModels(gateway, undefined, catalog);
    expect(parsed[0]?.modalities?.input).toEqual(['text']);
    const directory = await root();
    const pi = await prepareMagpieRuntime('pi', gateway, undefined, directory, catalog);
    const profile = JSON.parse(await readFile(join(pi.env.PI_CODING_AGENT_DIR ?? '', 'models.json'), 'utf8'));
    expect(profile.providers.magpie.models[0].input).toEqual(['text']);
    const malformed: typeof fetch = async (input, init) =>
      String(input).endsWith('/models')
        ? Response.json({ data: [{ id: 'invalid', modalities: { input: 'image' } }] })
        : fetcher(input, init);
    await expect(readMagpieModels(gateway, undefined, malformed)).rejects.toThrow('data.0.modalities.input');
  });
  it('produces isolated usable Codex and Pi profiles from the gateway catalog', async () => {
    const directory = await root();
    const codex = await prepareMagpieRuntime('codex', gateway, undefined, directory, fetcher);
    const config = JSON.parse(codex.env.CODEX_CONFIG ?? '{}');
    expect(config.model_provider).toBe('magpie');
    expect(config.model_providers.magpie).toMatchObject({
      base_url: `${gateway}/v1`,
      requires_openai_auth: false,
      wire_api: 'responses',
    });
    const catalog = JSON.parse(await readFile(config.model_catalog_json, 'utf8'));
    expect(catalog.models[0]).toMatchObject({
      slug: 'vendor/model',
      context_window: 64000,
      input_modalities: ['text', 'image'],
      default_reasoning_level: 'medium',
    });
    expect(codex.env.CODEX_HOME?.startsWith(directory)).toBe(true);
    const pi = await prepareMagpieRuntime('pi', gateway, undefined, directory, fetcher);
    expect(pi.args).toEqual(['--provider', 'magpie', '--model', 'vendor/model']);
    const piCatalog = JSON.parse(
      await readFile(join(pi.env.PI_CODING_AGENT_DIR ?? '', 'models.json'), 'utf8')
    );
    expect(piCatalog.providers.magpie).toMatchObject({
      baseUrl: `${gateway}/v1`,
      api: 'openai-completions',
      apiKey: 'magpie-lody',
    });
    expect(piCatalog.providers.magpie.models[0]).toMatchObject({
      id: 'vendor/model',
      contextWindow: 64000,
      maxTokens: 4096,
    });
  });
  it('passes the discovered Claude models and DSH endpoint through their native contracts', async () => {
    const directory = await root();
    const claude = await prepareMagpieRuntime('claude', gateway, undefined, directory, fetcher);
    expect(JSON.parse(claude.env.CLAUDE_MODEL_CONFIG ?? '{}')).toEqual({
      availableModels: ['vendor/model'],
    });
    expect(claude.env.ANTHROPIC_AUTH_TOKEN).toBe('magpie-lody');
    const dsh = await prepareMagpieRuntime('deepseek', gateway, undefined, directory, fetcher);
    expect(dsh.env).toEqual({
      DEEPSEEK_BASE_URL: `${gateway}/v1`,
      DEEPSEEK_API_KEY: 'magpie-dsh',
    });
  });
  it('loads isolated Kimi and Grok TOML with literal model keys and bounded model selection', async () => {
    const directory = await root();
    const tricky = {
      ...models[0],
      id: 'vendor/"quoted".model',
      display_name: 'A "name"\n[providers.injected]\u007f',
    };
    const catalog: typeof fetch = async (input, init) =>
      String(input).endsWith('/models')
        ? Response.json({ data: [tricky, { id: 'second/model' }] })
        : fetcher(input, init);
    const kimi = await prepareMagpieRuntime('kimi', gateway, undefined, directory, catalog);
    const grok = await prepareMagpieRuntime('grok', gateway, undefined, directory, catalog);
    expect(kimi.env.KIMI_CODE_HOME?.startsWith(directory)).toBe(true);
    expect(grok.env.GROK_HOME?.startsWith(directory)).toBe(true);
    expect(kimi.env.KIMI_CODE_HOME).not.toBe(grok.env.GROK_HOME);
    const k = parseToml(await readFile(join(kimi.env.KIMI_CODE_HOME!, 'config.toml'), 'utf8'));
    const g = parseToml(await readFile(join(grok.env.GROK_HOME!, 'config.toml'), 'utf8'));
    const selected = `magpie/${tricky.id}`;
    expect(k).toMatchObject({
      default_model: selected,
      providers: { magpie: { type: 'kimi', base_url: `${gateway}/v1`, api_key: 'magpie-lody' } },
      models: {
        [selected]: {
          model: tricky.id,
          display_name: tricky.display_name,
          max_context_size: 64000,
          support_efforts: ['medium'],
          capabilities: ['tool_use', 'image_in', 'thinking'],
        },
      },
    });
    expect(Object.keys(k.providers as object)).toEqual(['magpie']);
    expect(g).toMatchObject({
      features: { campaigns: false },
      models: {
        default: selected,
        allowed_models: [selected, 'magpie/second/model'],
        session_summary: selected,
        prompt_suggestion: selected,
      },
      model: {
        [selected]: {
          model: tricky.id,
          name: tricky.display_name,
          api_backend: 'chat_completions',
          base_url: `${gateway}/v1`,
          api_key: 'magpie-lody',
          reasoning_efforts: ['medium'],
        },
      },
    });
    expect(Object.keys(g.model as object)).toEqual([selected, 'magpie/second/model']);
  });
  it('configures Bub through its native OpenAI environment without enabling fallback models', async () => {
    const directory = await root();
    vi.stubEnv('NO_PROXY', 'corp.internal');
    vi.stubEnv('no_proxy', 'other.internal,corp.internal');
    const bub = await prepareMagpieRuntime('bub', gateway, undefined, directory, fetcher);
    expect(bub).toEqual({
      args: [],
      env: {
        BUB_MODEL: 'openai:vendor/model',
        BUB_MAX_TOKENS: '4096',
        BUB_API_BASE: `${gateway}/v1`,
        BUB_API_KEY: 'magpie-lody',
        BUB_PROVIDERS: '{}',
        BUB_FALLBACK_MODELS: '[]',
        NO_PROXY: expect.any(String),
        no_proxy: expect.any(String),
      },
    });
    // Windows environment names are case-insensitive; compare proxy membership.
    expect(bub.env.NO_PROXY?.split(',').sort()).toEqual(['corp.internal', 'other.internal', 'localhost', '127.0.0.1', '::1'].sort());
    expect(bub.env.no_proxy).toBe(bub.env.NO_PROXY);
    expect(await readdir(directory)).toEqual([]);
  });
  it('rejects other services, empty and malformed catalogs before writing profiles', async () => {
    const directory = await root();
    for (const response of [
      { name: 'other' },
      { name: 'magpie', data: [] },
      { name: 'magpie', data: [{ id: 'bad\nmodel' }] },
    ]) {
      const invalid: typeof fetch = async () => Response.json(response);
      await expect(
        prepareMagpieRuntime('pi', gateway, undefined, directory, invalid)
      ).rejects.toThrow();
    }
    expect(await readdir(directory)).toEqual([]);
  });
  it('rejects an oversized response without accepting a partial catalog', async () => {
    const oversized: typeof fetch = async () => new Response('x'.repeat(2 * 1024 * 1024 + 1));
    await expect(readMagpieModels(gateway, undefined, oversized)).rejects.toThrow('too large');
  });
  it('does not overwrite a previous Codex snapshot when models change', async () => {
    const directory = await root();
    const a = await prepareMagpieRuntime('codex', gateway, undefined, directory, fetcher);
    const next: typeof fetch = async (input, init) =>
      String(input).endsWith('/models')
        ? Response.json({ data: [{ id: 'next/model' }] })
        : fetcher(input, init);
    const b = await prepareMagpieRuntime('codex', gateway, undefined, directory, next);
    const before = JSON.parse(a.env.CODEX_CONFIG ?? '{}');
    const after = JSON.parse(b.env.CODEX_CONFIG ?? '{}');
    expect(before.model_catalog_json).not.toBe(after.model_catalog_json);
    expect(JSON.parse(await readFile(before.model_catalog_json, 'utf8')).models[0].slug).toBe(
      'vendor/model'
    );
  });
});


describe('desktop Magpie model sources', () => {
  it('does not treat the global gateway catalog as a Codex configuration and never projects credentials', async () => {
    const directory = await root();
    const paths = { settings: join(directory, 'settings.json'), codex: join(directory, 'config.toml') };
    await writeFile(paths.settings, JSON.stringify({ pickedModels: { dsh: ['dsh/flash'] }, githubToken: 'SENSITIVE_FIXTURE' }));
    await writeFile(paths.codex, 'model_provider = "openai"\nmodel = "gpt-native"\n');
    const bindings = await readDesktopMagpieBindings(gateway, paths);
    expect(bindings.codex?.configured).toBe(false);
    expect(bindings.deepseek?.configured).toBe(true);
    expect(JSON.stringify(bindings)).not.toContain('SENSITIVE_FIXTURE');
    await writeFile(paths.settings, JSON.stringify({ pickedModels: { codex: [], dsh: ['dsh/flash'] } }));
    const changed = await readDesktopMagpieBindings(gateway, paths);
    expect(changed.codex?.configured).toBe(true);
    expect(changed.codex?.fingerprint).not.toBe(bindings.codex?.fingerprint);
    expect(changed.deepseek?.fingerprint).toBe(bindings.deepseek?.fingerprint);
  });
  it('recognizes an explicit native Codex gateway endpoint without changing its profile', async () => {
    const directory = await root();
    const paths = { settings: join(directory, 'settings.json'), codex: join(directory, 'config.toml') };
    const config = 'model_provider = "openai"\nopenai_base_url = "http://localhost:3425/v1"\n';
    await writeFile(paths.codex, config);
    expect((await readDesktopMagpieBindings(gateway, paths)).codex?.configured).toBe(true);
    expect(await readFile(paths.codex, 'utf8')).toBe(config);
    expect((await readDesktopMagpieBindings('http://127.0.0.1:9999', paths)).codex?.configured).toBe(false);
  });
  it('isolates an invalid native profile and redacts invalid Magpie configuration errors', async () => {
    const directory = await root();
    const paths = { settings: join(directory, 'settings.json'), codex: join(directory, 'config.toml') };
    await writeFile(paths.settings, JSON.stringify({ pickedModels: { dsh: ['dsh/flash'] } }));
    await writeFile(paths.codex, 'SENSITIVE_FIXTURE = [invalid');
    const bindings = await readDesktopMagpieBindings(gateway, paths);
    expect(bindings.codex?.error).toBe('无法读取 Codex 原生配置');
    expect(bindings.deepseek?.configured).toBe(true);
    await writeFile(paths.settings, '{SENSITIVE_FIXTURE');
    await expect(readDesktopMagpieBindings(gateway, paths)).rejects.toThrow('Magpie 配置格式无效');
  });
  it('uses the exact client catalog for both discovery and generated runtime profiles', async () => {
    const scoped: typeof fetch = async (input, init) => {
      const token = new Headers(init?.headers).get('Authorization');
      if (String(input).endsWith('/api/hello')) return Response.json({ name: 'magpie' });
      const id = token === 'Bearer magpie-codex' ? 'codex/only' : token === 'Bearer magpie-dsh' ? 'dsh/flash' : 'global/wrong';
      return Response.json({ data: [{ ...models[0], id }] });
    };
    expect((await readMagpieModels(gateway, undefined, scoped, 'deepseek')).map((model) => model.id)).toEqual(['dsh/flash']);
    const directory = await root();
    const runtime = await prepareMagpieRuntime('codex', gateway, undefined, directory, scoped);
    const config = JSON.parse(runtime.env.CODEX_CONFIG ?? '{}');
    const catalog = JSON.parse(await readFile(config.model_catalog_json, 'utf8'));
    expect(catalog.models.map((model: { slug: string }) => model.slug)).toEqual(['codex/only']);
    expect(runtime.env.OPENAI_API_KEY).toBe('magpie-codex');
    const empty: typeof fetch = async (input) => Response.json(String(input).endsWith('/api/hello') ? { name: 'magpie' } : { data: [] });
    await expect(readMagpieModels(gateway, undefined, empty, 'codex')).rejects.toThrow('invalid or empty');
  });
});
