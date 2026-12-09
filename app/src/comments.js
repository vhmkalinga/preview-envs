import { money, duration, round } from './format.js';
import { priceUsage, hourlyRate } from './cost.js';

export const COMMENT_MARKER = '<!-- preview-controller -->';

const short = (sha) => (sha ?? '').slice(0, 7);

/** The single PR comment the app keeps editing as the preview moves through its lifecycle. */
export function renderComment(p, { prices, argocdUrl, now = Date.now() }) {
  const cur = prices.currency;
  const lines = [COMMENT_MARKER];

  switch (p.status) {
    case 'provisioning':
      lines.push(
        `### 🚧 Preview environment is deploying`,
        '',
        `Deploying \`${short(p.headSha)}\` to namespace \`${p.namespace}\`. This comment will update with the URL once every workload is healthy and the database is seeded.`,
      );
      break;

    case 'ready': {
      const ttr = p.readyAt && p.lastDeployStartedAt ? duration(p.readyAt - p.lastDeployStartedAt) : '—';
      const perHour = hourlyRate(p.lastRates, prices);
      lines.push(
        `### ✅ Preview environment is ready`,
        '',
        `**${p.url}**`,
        '',
        '| | |',
        '|---|---|',
        `| Commit | \`${short(p.headSha)}\` |`,
        `| Namespace | \`${p.namespace}\` |`,
        `| Time to ready | ${ttr} |`,
        `| Run rate | ${money(perHour, cur)}/hour (${money(perHour * 24, cur)}/day) |`,
        `| Cost so far | ${money(priceUsage(p.usage, prices).total, cur)} |`,
        '',
        `<sub>Isolated copy with its own seeded database. Torn down automatically when this PR closes.</sub>`,
      );
      break;
    }

    case 'failed':
      lines.push(
        `### ❌ Preview environment failed to deploy`,
        '',
        `Commit \`${short(p.headSha)}\` in namespace \`${p.namespace}\`: ${p.statusReason ?? 'unknown error'}.`,
        ...(argocdUrl ? ['', `[Open in ArgoCD](${argocdUrl.replace(/\/$/, '')}/applications/argocd/${p.namespace})`] : []),
        '',
        'Push a new commit to retry.',
      );
      break;

    case 'tearing_down':
      lines.push(
        `### 🧹 Tearing down preview environment`,
        '',
        `The PR was closed; namespace \`${p.namespace}\` is being deleted. The final cost report will appear here.`,
      );
      break;

    case 'deleted': {
      const c = p.finalCost;
      const lifetime = duration((p.deletedAt ?? now) - p.createdAt);
      lines.push(
        `### 🧾 Preview environment torn down: total cost ${money(c.total, cur)}`,
        '',
        '| | |',
        '|---|---|',
        `| Lifetime | ${lifetime} |`,
        `| Deploys | ${p.deploys ?? 1} |`,
        `| CPU | ${round(p.usage.cpuCoreHours, 3)} core-hours: ${money(c.cpu, cur)} |`,
        `| Memory | ${round(p.usage.memoryGbHours, 3)} GB-hours: ${money(c.memory, cur)} |`,
        `| Storage | ${round(p.usage.storageGbHours, 3)} GB-hours: ${money(c.storage, cur)} |`,
        `| **Total** | **${money(c.total, cur)}** |`,
        '',
        `<sub>Cost source: ${c.source === 'opencost' ? 'OpenCost allocation' : 'metered resource requests × list prices'}. Namespace \`${p.namespace}\` has been deleted.</sub>`,
      );
      break;
    }

    default:
      lines.push(`Preview status: ${p.status}`);
  }
  return lines.join('\n');
}
