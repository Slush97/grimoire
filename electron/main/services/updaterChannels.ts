import type { UpdateCheckResult } from 'electron-updater';
import type { UpdateChannel } from '../../../src/types/mod';

const SEMVER_RE = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/;
const NUMERIC_IDENT = /^\d+$/;

export function compareSemver(a: string, b: string): number {
    const ma = SEMVER_RE.exec(a.trim());
    const mb = SEMVER_RE.exec(b.trim());
    if (!ma || !mb) return a.localeCompare(b);

    for (let i = 1; i <= 3; i++) {
        const diff = Number(ma[i]) - Number(mb[i]);
        if (diff !== 0) return Math.sign(diff);
    }

    const pa = ma[4];
    const pb = mb[4];
    if (!pa && !pb) return 0;
    if (!pa) return 1;
    if (!pb) return -1;

    const idsA = pa.split('.');
    const idsB = pb.split('.');
    const len = Math.min(idsA.length, idsB.length);
    for (let i = 0; i < len; i++) {
        const ia = idsA[i];
        const ib = idsB[i];
        if (ia === ib) continue;
        const numA = NUMERIC_IDENT.test(ia);
        const numB = NUMERIC_IDENT.test(ib);
        if (numA && numB) return BigInt(ia) < BigInt(ib) ? -1 : 1;
        if (numA) return -1;
        if (numB) return 1;
        return ia < ib ? -1 : 1;
    }
    return Math.sign(idsA.length - idsB.length);
}

export interface ChannelConfigurableUpdater {
    channel: string | null;
    allowPrerelease: boolean;
    allowDowngrade: boolean;
    fullChangelog: boolean;
}

export interface NightlyCheckUpdater extends ChannelConfigurableUpdater {
    checkForUpdates(): Promise<UpdateCheckResult | null>;
}

export function applyFeedConfig(
    updater: ChannelConfigurableUpdater,
    feed: UpdateChannel,
    { allowDowngrade, fullChangelog }: { allowDowngrade: boolean; fullChangelog: boolean },
): void {
    updater.channel = feed === 'nightly' ? 'nightly' : 'latest';
    updater.allowPrerelease = feed === 'nightly';
    // The channel setter enables downgrades implicitly. Always restore
    // allowDowngrade after assigning channel.
    updater.allowDowngrade = allowDowngrade;
    updater.fullChangelog = fullChangelog;
}

interface ProbeOutcome {
    result: UpdateCheckResult | null;
    error: unknown;
}

async function probeFeed(updater: NightlyCheckUpdater, feed: UpdateChannel): Promise<ProbeOutcome> {
    applyFeedConfig(updater, feed, { allowDowngrade: false, fullChangelog: false });
    try {
        return { result: await updater.checkForUpdates(), error: null };
    } catch (error) {
        return { result: null, error };
    }
}

/**
 * Nightly tracks both official stable releases and main-branch nightlies,
 * offering whichever is newer. electron-updater's GitHubProvider skips
 * stable tags on custom channels like 'nightly', so we probe stable first
 * and nightly second, re-selecting stable only when both are newer than
 * the installed build and stable outranks nightly.
 */
export async function checkNightlyFeeds(
    updater: NightlyCheckUpdater,
    onWarn?: (message: string, error: unknown) => void,
): Promise<UpdateCheckResult | null> {
    try {
        const stable = await probeFeed(updater, 'stable');
        if (!stable.error && stable.result === null) return null;

        const nightly = await probeFeed(updater, 'nightly');
        if (!nightly.error && nightly.result === null) return null;

        const stableAvail = stable.result?.isUpdateAvailable ? stable.result : null;
        const nightlyAvail = nightly.result?.isUpdateAvailable ? nightly.result : null;

        if (stableAvail && nightlyAvail) {
            if (compareSemver(stableAvail.updateInfo.version, nightlyAvail.updateInfo.version) > 0) {
                // Nightly also passed isUpdateAvailable and overwrote
                // electron-updater's download target; re-run stable so
                // downloadUpdate() fetches the winning stable installer.
                applyFeedConfig(updater, 'stable', { allowDowngrade: false, fullChangelog: false });
                return await updater.checkForUpdates();
            }
            return nightlyAvail;
        }

        if (nightlyAvail) {
            if (stable.error) onWarn?.('[Updater] Stable check failed during nightly check:', stable.error);
            return nightlyAvail;
        }

        if (stableAvail) {
            // The nightly probe returned isUpdateAvailable=false or threw,
            // neither of which overwrites electron-updater's download target.
            if (nightly.error) onWarn?.('[Updater] Nightly check failed; offering newer stable release:', nightly.error);
            return stableAvail;
        }

        // Neither feed had a newer build. Surface errors instead of claiming
        // up to date (preferring nightly so missing-nightly diagnostics map
        // to settings.updates.nightlyUnavailable).
        if (nightly.error) throw nightly.error;
        if (stable.error) throw stable.error;

        if (stable.result && nightly.result) {
            return compareSemver(stable.result.updateInfo.version, nightly.result.updateInfo.version) > 0
                ? stable.result
                : nightly.result;
        }
        return nightly.result ?? stable.result;
    } finally {
        applyFeedConfig(updater, 'nightly', { allowDowngrade: false, fullChangelog: false });
    }
}
