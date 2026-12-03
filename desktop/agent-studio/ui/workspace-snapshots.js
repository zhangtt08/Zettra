const agentsKey = "zettra-agent-snapshot-v1";
const sessionsKey = "zettra-session-snapshot-v1";

function readRows(key, sizeLimit, labelField) {
  try {
    const raw = localStorage.getItem(key);
    if (!raw || raw.length > sizeLimit) return [];
    const rows = JSON.parse(raw);
    return Array.isArray(rows)
      ? rows.filter((row) => row && typeof row.id === "string" && typeof row[labelField] === "string")
      : [];
  } catch { return []; }
}

function saveRows(key, rows, project) {
  try { localStorage.setItem(key, JSON.stringify(rows.map(project))); }
  catch { /* Browser storage is optional for startup. */ }
}

export function agentCapabilities(agent) {
  return {
    models: agent?.models || [],
    modes: agent?.modes || [],
    controls: agent?.controls || { options: [], reasoningEfforts: {}, declared: {} },
  };
}

export function loadAgentSnapshot() {
  return readRows(agentsKey, 200_000, "name");
}

export function saveAgentSnapshot(agents) {
  saveRows(agentsKey, agents, (agent) => {
    const { models, modes, controls } = agentCapabilities(agent);
    return {
      id: agent.id,
      name: agent.name,
      viaMagpie: Boolean(agent.viaMagpie),
      supported: Boolean(agent.supported),
      authRequired: agent.authRequired === true,
      agentType: agent.agentType || "",
      cliType: agent.cliType || "",
      models: models.slice(0, 64),
      modes: modes.slice(0, 24),
      controls: typeof controls === "object" ? controls : agentCapabilities().controls,
      fetchedAt: agent.fetchedAt || 0,
    };
  });
}

export function preserveNewerCapabilities(catalog, current) {
  const previous = new Map(current.map((agent) => [agent.id, agent]));
  return catalog.map((agent) => {
    const cached = previous.get(agent.id);
    if (!agent.supported || !cached?.supported || Boolean(agent.viaMagpie) !== Boolean(cached.viaMagpie) ||
        cached.agentType !== agent.agentType || !(cached.fetchedAt > (agent.fetchedAt || 0))) return agent;
    // Keep newer evidence of an empty gateway, but never revive old gateway models.
    if (agent.viaMagpie && cached.models?.length) return agent;
    return { ...agent, ...agentCapabilities(cached), authRequired: cached.authRequired === true, fetchedAt: cached.fetchedAt };
  });
}

export function loadSessionsSnapshot() {
  return readRows(sessionsKey, 400_000, "title");
}

export function saveSessionsSnapshot(sessions) {
  saveRows(sessionsKey, (sessions || []).slice(0, 120), (session) => ({
    id: session.id,
    title: session.title || "",
    createdAt: session.createdAt || 0,
    status: session.status && typeof session.status.type === "string" ? { type: session.status.type } : undefined,
    configId: typeof session.configId === "string" ? session.configId : undefined,
  }));
}
