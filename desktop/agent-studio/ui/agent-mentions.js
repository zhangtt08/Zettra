import { canSelectAgent, describeAgentConnections } from "./agent-display.js";

export function agentMentions(agents) {
  return describeAgentConnections(agents.filter((agent) => !agent.viaMagpie || canSelectAgent(agent))).flatMap(({ name, entries }) =>
    entries.map(({ agent, label }) => ({
      label, configId: agent.id, available: canSelectAgent(agent),
      aliases: [...new Set([label, name, agent.name].filter(Boolean))],
    })));
}

export function mentionQuery(text, caret) {
  const prefix = text.slice(0, caret);
  const line = prefix.split("\n").at(-1);
  if (prefix.slice(0, prefix.length - line.length).trim() && !prefix.trimStart().startsWith("@")) return null;
  const match = /^[ \t]*@([^\r\n]{0,120})$/.exec(line);
  return match ? { from: caret - match[1].length - 1, to: caret, query: match[1] } : null;
}

export function parseAssignedPrompt(draft, directory) {
  const text = draft.trim();
  if (!text.startsWith("@")) return { text: text.replace(/^\\@/, "@") };
  const steps = [];
  let fence;
  for (const [index, line] of text.split(/\r?\n/).entries()) {
    const current = line.trimStart();
    const marker = /^(`{3,}|~{3,})/.exec(current)?.[1];
    if (marker && !fence) { fence = marker; }
    else if (marker && fence && marker[0] === fence[0] && marker.length >= fence.length && current === marker) {
      fence = undefined;
    }
    if (fence || !current.startsWith("@")) {
      steps.at(-1).instruction += "\n" + line.replace(/^(\s*)\\@/, "$1@");
      continue;
    }
    const rest = current.slice(1);
    let length = -1;
    let matches = [];
    for (const row of directory) {
      for (const alias of row.aliases) {
        if (alias.length < length || rest.slice(0, alias.length).toLocaleLowerCase() !== alias.toLocaleLowerCase() ||
            !/^(?:$|[\s:：])/.test(rest.slice(alias.length))) continue;
        if (alias.length > length) { length = alias.length; matches = []; }
        if (!matches.includes(row)) matches.push(row);
      }
    }
    if (!matches.length) return { error: `第 ${index + 1} 行找不到所指派的 Agent，请从 @ 菜单选择。` };
    const available = matches.filter((row) => row.available);
    if (available.length > 1) return { error: `第 ${index + 1} 行有同名连接，请从 @ 菜单选择具体连接。` };
    const [selected] = available;
    if (!selected) return { error: `${matches[0].label} 暂不可用，请选择已接入的 Agent。` };
    steps.push({ configId: selected.configId, instruction: rest.slice(length).replace(/^\s*[:：]?\s*/, "") });
  }
  for (const step of steps) step.instruction = step.instruction.trim();
  if (steps.some(({ instruction }) => !instruction)) return { error: "请在每个 @Agent 后写明要做的事。" };
  if (steps.length === 1) return { configId: steps[0].configId, text: steps[0].instruction };
  if (steps.length > 6 || new Set(steps.map(({ configId }) => configId)).size < 2) {
    return { error: "接力支持 2–6 步，请至少指派两个不同的 Agent。" };
  }
  if (steps.some(({ instruction }) => instruction.length > 2000)) return { error: "每步分工最多 2000 字符。" };
  return { steps };
}
