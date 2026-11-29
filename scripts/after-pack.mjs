// electron-builder afterPack hook. Runs once per platform after the app
// directory is assembled and before the installers are built from it.

import { chmodSync, existsSync, readdirSync } from 'fs';
import { join } from 'path';
import adhocSignMac from './adhoc-sign-mac.mjs';

// The 7zip-bin npm tarball ships its 7za binaries as 0644, and electron-builder
// copies file modes as they are. Without the executable bit the bundled 7za
// cannot be spawned, so .7z installs fail for anyone with no system 7-Zip.
function make7zaExecutable(context) {
    const platform = context.electronPlatformName;
    if (platform === 'win32') return;

    const resourcesDir = platform === 'darwin'
        ? join(context.appOutDir, `${context.packager.appInfo.productFilename}.app`, 'Contents', 'Resources')
        : join(context.appOutDir, 'resources');
    const platformDir = join(
        resourcesDir, 'app.asar.unpacked', 'node_modules', '7zip-bin',
        platform === 'darwin' ? 'mac' : 'linux'
    );

    const fixed = [];
    for (const arch of existsSync(platformDir) ? readdirSync(platformDir) : []) {
        const binary = join(platformDir, arch, '7za');
        if (!existsSync(binary)) continue;
        chmodSync(binary, 0o755);
        fixed.push(binary);
    }

    // Fail the build rather than ship an app that cannot extract .7z files.
    if (fixed.length === 0) {
        throw new Error(`No bundled 7za found under ${platformDir}`);
    }
    for (const binary of fixed) console.log(`  • made 7za executable  file=${binary}`);
}

export default async function afterPack(context) {
    // Before signing, so the macOS signature covers the final files.
    make7zaExecutable(context);
    await adhocSignMac(context);
}
