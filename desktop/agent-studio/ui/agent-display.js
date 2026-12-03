export const displayAgentName = (name) => String(name || "").replace(/\s*[（(]Magpie[）)]$/iu, "").trim();

export function canSelectAgent(agent) {
  return Boolean(agent?.supported && !agent.authRequired && (!agent.viaMagpie || agent.models?.length));
}

function connectionSource(agent) {
  if (agent.viaMagpie) return "Magpie";
  if (agent.cliType === "custom") return "自定义";
  if (agent.cliType === "registry") return "扩展";
  return "本机";
}

export function describeAgentConnections(agents) {
  const byName = new Map();
  const seen = new Set();
  for (const agent of agents) {
    if (seen.has(agent.id)) continue;
    seen.add(agent.id);
    const name = displayAgentName(agent.name) || agent.agentType || agent.id;
    const group = byName.get(name) || [];
    group.push(agent);
    byName.set(name, group);
  }
  return Array.from(byName, ([name, agents]) => {
    const sources = agents.map(connectionSource);
    const numbers = new Map();
    const entries = agents.map((agent, index) => {
      const source = sources[index];
      const ordinal = (numbers.get(source) || 0) + 1;
      numbers.set(source, ordinal);
      const connection = sources.indexOf(source) === sources.lastIndexOf(source) ? source : `${source} ${ordinal}`;
      return { agent, connection, label: agents.length > 1 || agent.viaMagpie ? `${name} · ${connection}` : name };
    });
    return { name, entries };
  });
}

export function agentConnectionLabels(agents) {
  return new Map(describeAgentConnections(agents).flatMap(({ entries }) =>
    entries.map(({ agent, label }) => [agent.id, label])));
}
