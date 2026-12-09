import { parseQuantity } from './k8s.js';

const GB = 1024 ** 3;
const HOURS_PER_MONTH = 730;

/** Effective scheduler request of one pod: max(sum of containers, largest init container). */
export function podRequests(pod) {
  const sum = (list = []) => list.reduce((acc, c) => ({
    cpu: acc.cpu + parseQuantity(c.resources?.requests?.cpu),
    mem: acc.mem + parseQuantity(c.resources?.requests?.memory),
  }), { cpu: 0, mem: 0 });
  const main = sum(pod.spec?.containers);
  const init = (pod.spec?.initContainers ?? []).map((c) => sum([c]));
  return {
    cpu: Math.max(main.cpu, ...init.map((i) => i.cpu)),
    mem: Math.max(main.mem, ...init.map((i) => i.mem)),
  };
}

/** Pods that are bound to a node and not finished are the ones holding capacity. */
function holdsCapacity(pod) {
  return Boolean(pod.spec?.nodeName) && !['Succeeded', 'Failed'].includes(pod.status?.phase);
}

/** Current resource footprint of a namespace, in cores / GB / GB. */
export async function sampleNamespace(kube, ns) {
  const [pods, pvcs] = await Promise.all([kube.listPods(ns), kube.listPvcs(ns)]);
  let cpu = 0;
  let mem = 0;
  for (const pod of pods.filter(holdsCapacity)) {
    const r = podRequests(pod);
    cpu += r.cpu;
    mem += r.mem;
  }
  const storage = pvcs.reduce(
    (acc, p) => acc + parseQuantity(p.status?.capacity?.storage ?? p.spec?.resources?.requests?.storage),
    0,
  );
  return { cpuCores: cpu, memoryGb: mem / GB, storageGb: storage / GB, podCount: pods.filter(holdsCapacity).length };
}

export const emptyUsage = () => ({ cpuCoreHours: 0, memoryGbHours: 0, storageGbHours: 0 });

/**
 * Integrate usage between samples. The previous sample's footprint is charged for
 * the whole elapsed interval, so a controller restart does not lose time: the
 * environment kept running at its last known size while we were away.
 */
export function accumulate(usage, lastRates, elapsedMs) {
  if (!lastRates || elapsedMs <= 0) return usage;
  const h = elapsedMs / 3_600_000;
  return {
    cpuCoreHours: usage.cpuCoreHours + lastRates.cpuCores * h,
    memoryGbHours: usage.memoryGbHours + lastRates.memoryGb * h,
    storageGbHours: usage.storageGbHours + lastRates.storageGb * h,
  };
}

export function priceUsage(usage, prices) {
  const cpu = usage.cpuCoreHours * prices.cpuCoreHour;
  const memory = usage.memoryGbHours * prices.memoryGbHour;
  const storage = usage.storageGbHours * (prices.storageGbMonth / HOURS_PER_MONTH);
  return { cpu, memory, storage, total: cpu + memory + storage };
}

/** Hourly run-rate of a footprint, for "this preview costs ~$X/day" lines. */
export function hourlyRate(rates, prices) {
  if (!rates) return 0;
  return priceUsage({ cpuCoreHours: rates.cpuCores, memoryGbHours: rates.memoryGb, storageGbHours: rates.storageGb }, prices).total;
}

/**
 * Ask OpenCost for the namespace's real allocated cost over the preview's lifetime.
 * Returns null when OpenCost has no data, so callers fall back to metered cost.
 */
export async function fetchOpenCost(opencostUrl, ns, start, end, fetchImpl = fetch) {
  const window = `${new Date(start).toISOString().replace(/\.\d+Z$/, 'Z')},${new Date(end).toISOString().replace(/\.\d+Z$/, 'Z')}`;
  const url = new URL('/allocation/compute', opencostUrl);
  url.searchParams.set('window', window);
  url.searchParams.set('aggregate', 'namespace');
  url.searchParams.set('accumulate', 'true');
  const res = await fetchImpl(url);
  if (!res.ok) throw new Error(`OpenCost ${res.status}`);
  const body = await res.json();
  const a = body?.data?.[0]?.[ns];
  if (!a) return null;
  return {
    cpu: a.cpuCost ?? 0,
    memory: a.ramCost ?? 0,
    storage: a.pvCost ?? 0,
    total: a.totalCost ?? 0,
    source: 'opencost',
  };
}
