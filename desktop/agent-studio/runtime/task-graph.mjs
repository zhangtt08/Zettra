export function graphOrder(steps) {
  if (!Array.isArray(steps) || steps.length < 2 || steps.length > 6) throw new Error('任务图需要2–6个节点');
  const marks = new Map(), order = [];
  const visit = (index) => {
    if (marks.get(index) === 1) throw new Error('节点依赖存在循环');
    if (marks.get(index) === 2) return;
    const deps = steps[index].dependsOn === undefined ? [] : steps[index].dependsOn;
    if (!Array.isArray(deps) || deps.length > 5 || new Set(deps).size !== deps.length || deps.some((dep) => !Number.isInteger(dep) || dep < 0 || dep >= steps.length || dep === index)) throw new Error('节点依赖无效');
    marks.set(index, 1); for (const dep of deps) visit(dep); marks.set(index, 2); order.push(index);
  };
  steps.forEach((_, index) => visit(index)); return order;
}
export function graphAncestors(steps, index) {
  const selected = new Set();
  const add = (node) => { for (const dep of steps[node].dependsOn || []) if (!selected.has(dep)) { selected.add(dep); add(dep); } };
  const order = graphOrder(steps); add(index); return order.filter((node) => selected.has(node));
}
