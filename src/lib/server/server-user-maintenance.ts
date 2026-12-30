import 'server-only';

import {
  freshAuthStore,
  listUsers,
  listUsersWithCampaigns,
  updateUserProfile,
  userCanAccessFeature,
} from '../auth/store';
import { runUserCampaignWithBestOfN } from '../best-of-n/server';
import { readUserServerStorage, writeUserExportSnapshot } from '../storage/user-server-storage';
import type { AuthUser, UserScheduledCampaign } from '../auth/types';
import { addServerNotice } from '../sqlite/server-notices';
import { couldNotCheckLeftOutMessage } from '../gallery/adult-check';

function shouldRunCampaign(campaign: UserScheduledCampaign, now = Date.now()): boolean {
  if (!campaign.enabled) {
    return false;
  }
  const intervalMs = Math.max(5, campaign.intervalMin) * 60_000;
  return now - (campaign.lastRunAt ?? 0) >= intervalMs;
}

const CAMPAIGN_TARGETS: readonly unknown[] = ['random-scene', 'topics'];

/** Why this account's campaign is not run, or null: by what is saved now. */
function campaignSkipReason(
  user: AuthUser,
  campaign: UserScheduledCampaign
): 'type' | 'feature' | null {
  // Looked at here, before the batch starts.
  if (!CAMPAIGN_TARGETS.includes(campaign.target)) return 'type';
  const allowed =
    userCanAccessFeature(user, 'llm-api') &&
    (!campaign.autoQueueComfyUi || userCanAccessFeature(user, 'comfyui-api'));
  return allowed ? null : 'feature';
}

/** A skipped campaign, per account and reason: once per start in the log, one notice to the administrator. */
function sayCampaignSkipped(user: AuthUser, reason: 'type' | 'feature'): void {
  const scope = globalThis as { __castcutCampaignSkipsSaid?: Set<string> };
  const said = (scope.__castcutCampaignSkipsSaid ??= new Set());
  const key = `campaign-skipped:${reason}:${user.id}`;
  if (said.has(key)) return;
  said.add(key);
  const why = reason === 'type' ? 'its type isn’t allowed' : 'its user may not use this feature';
  const title = `A scheduled campaign was skipped: ${why}`;
  console.warn(`[maintenance] ${title} (account ${user.id})`);
  const body = `Nothing was deleted. Account: ${user.username}.`;
  addServerNotice({ key, title, body, tone: 'danger' });
}

export async function runServerUserMaintenance(): Promise<{
  campaignsRun: number;
  exportsWritten: number;
  /** Exports not written: the adult check record could not be read (adult-held-server.ts). */
  exportsSkipped: number;
}> {
  let campaignsRun = 0;
  let exportsWritten = 0;
  let exportsSkipped = 0;
  /** Takes left out of them because it couldn't be told just now whether they may leave. */
  let leftOut = 0;
  let again = false;

  for (const listed of listUsersWithCampaigns()) {
    const user = freshAuthStore().users.users.find(({ id }) => id === listed.id);
    if (!user || !user.enabled) {
      continue;
    }
    const campaign = user.scheduledCampaign;
    if (!campaign || !shouldRunCampaign(campaign)) {
      continue;
    }
    const skipped = campaignSkipReason(user, campaign);
    if (skipped) {
      sayCampaignSkipped(user, skipped);
      continue;
    }

    const result = await runUserCampaignWithBestOfN(campaign);
    writeUserExportSnapshot(user.id, user.username, {
      type: 'campaign-run',
      exportedAt: Date.now(),
      prompts: result.prompts,
      queued: result.queued,
      ranked: result.ranked,
      bestOfN: campaign.bestOfN,
      bestOfNVision: campaign.bestOfNVision,
      visionRanked: result.visionRanked,
      visionKept: result.visionKept,
      visionCulled: result.visionCulled,
    });

    // Re-read after the run so edits or switching the campaign off meanwhile are kept (#990, #998).
    const freshCampaign = freshAuthStore().users.users.find(
      ({ id }) => id === user.id
    )?.scheduledCampaign;
    if (freshCampaign) {
      updateUserProfile(user.id, {
        scheduledCampaign: { ...freshCampaign, lastRunAt: Date.now() },
      });
    }
    campaignsRun += 1;

    const { notifyBatchCompleted } = await import('../email/notifications');
    await notifyBatchCompleted({
      userId: user.id,
      username: user.username,
      kind: 'user-campaign',
      promptCount: result.prompts.length,
      queued: result.queued,
      ranked: result.ranked,
    });
  }

  for (const user of listUsers()) {
    if (!user.exportEnabled) {
      continue;
    }
    const history = readUserServerStorage<unknown>(user.id, 'prompt-history');
    // The scheduled export carries no take the adult check hasn't passed (adult-held-server.ts).
    const { adultExportGallery } = await import('../gallery/adult-held-server');
    const exported = await adultExportGallery(
      readUserServerStorage<unknown>(user.id, 'comfy-gallery'),
      user.id
    );
    // The list can't be read (logged and noticed there): this user's export waits for the next
    // run rather than being written without its Gallery.
    if (!exported) {
      exportsSkipped += 1;
      continue;
    }
    const { gallery, notChecked } = exported;
    leftOut += notChecked;
    again ||= notChecked > 0 && exported.again;
    if (!history && !gallery) {
      continue;
    }
    writeUserExportSnapshot(user.id, user.username, {
      exportedAt: Date.now(),
      history,
      gallery,
      ...(notChecked ? { couldNotCheckLeftOut: notChecked } : {}),
    });
    exportsWritten += 1;
  }

  if (exportsSkipped > 0) {
    console.error(
      `[maintenance] ${exportsSkipped} scheduled export(s) not written: the adult check record could not be read`
    );
  }
  if (leftOut > 0) {
    console.error(
      `[maintenance] scheduled exports: ${couldNotCheckLeftOutMessage(leftOut, again)}`
    );
  }
  return { campaignsRun, exportsWritten, exportsSkipped };
}
