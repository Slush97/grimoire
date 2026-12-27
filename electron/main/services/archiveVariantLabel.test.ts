import { describe, expect, it } from 'vitest';
import {
    hasBogusArchiveVariantLabel,
    isBoilerplateArchiveFolder,
    meaningfulArchiveFolder,
    meaningfulArchiveFolders,
    prettifyArchiveLabel,
    resolveArchiveVariantLabels,
    resolveDistinguishingFolders,
} from './archiveVariantLabel';

describe('boilerplate archive folders', () => {
    it('recognizes Deadlock install-path boilerplate folders case-insensitively', () => {
        for (const folder of [
            'addons',
            'Addons',
            'ADDONS',
            'addons1',
            'Addons12',
            'citadel',
            'game',
            'Deadlock',
            'grimoire',
            'deadworks_addons',
            'Deadworks Addons',
            'vpk',
            'VPKs',
            '   ',
        ]) {
            expect(isBoilerplateArchiveFolder(folder), folder).toBe(true);
        }
    });

    it('keeps real variant folder names', () => {
        for (const folder of [
            'Tailed_mod',
            'Tailed_mod_Beard',
            'Beard',
            'NoBeard',
            'Duststorm_Ranger',
            'Addon',
            'Optional',
            'Main',
            'Gold',
            'Ivy',
        ]) {
            expect(isBoilerplateArchiveFolder(folder), folder).toBe(false);
        }
    });

    it('strips leading and trailing Deadlock install-path boilerplate segments', () => {
        expect(meaningfulArchiveFolders('addons')).toEqual([]);
        expect(meaningfulArchiveFolders('game/citadel/addons')).toEqual([]);
        expect(meaningfulArchiveFolders('Deadlock\\game\\citadel\\addons')).toEqual([]);
        expect(meaningfulArchiveFolders('Beard/addons')).toEqual(['Beard']);
        expect(meaningfulArchiveFolders('Duststorm_Ranger/game/citadel/addons')).toEqual(['Duststorm_Ranger']);
        expect(meaningfulArchiveFolders('game/citadel/addons/Duststorm_Ranger')).toEqual(['Duststorm_Ranger']);
        expect(meaningfulArchiveFolders('Holliday_Remodel/Red/With_Hat/citadel/addons')).toEqual([
            'Holliday_Remodel',
            'Red',
            'With_Hat',
        ]);
        expect(meaningfulArchiveFolder('Beard/game/citadel/addons')).toBe('Beard');
        expect(meaningfulArchiveFolder('game/citadel/addons')).toBeUndefined();
    });
});

describe('resolveArchiveVariantLabels', () => {
    it('never derives a variantLabel for a single-VPK archive, even inside addons/ or a wrapper folder', () => {
        expect(resolveArchiveVariantLabels([
            { sourceFileName: 'holliday_remodel_dir.vpk', archiveFolder: 'addons', archiveDir: 'addons' },
        ])).toEqual([undefined]);

        expect(resolveArchiveVariantLabels([
            { sourceFileName: 'pak01_dir.vpk', archiveFolder: 'addons', archiveDir: 'game/citadel/addons' },
        ])).toEqual([undefined]);

        expect(resolveArchiveVariantLabels([
            { sourceFileName: 'pak01_dir.vpk', archiveFolder: 'Holliday_Remodel', archiveDir: 'Holliday_Remodel' },
        ])).toEqual([undefined]);
    });

    it('uses sibling variant folders for multi-VPK archives and strips trailing addons/ boilerplate', () => {
        expect(resolveArchiveVariantLabels([
            { sourceFileName: 'pak83_dir.vpk', archiveFolder: 'Tailed_mod_Beard', archiveDir: 'Tailed_mod_Beard' },
            { sourceFileName: 'pak83_dir.vpk', archiveFolder: 'Tailed_mod', archiveDir: 'Tailed_mod' },
            { sourceFileName: 'root_skin_dir.vpk' },
        ])).toEqual(['Tailed Mod Beard', 'Tailed Mod', 'Root Skin']);

        expect(resolveArchiveVariantLabels([
            { sourceFileName: 'pak01_dir.vpk', archiveFolder: 'addons', archiveDir: 'Duststorm_Ranger/game/citadel/addons' },
            { sourceFileName: 'pak01_dir.vpk', archiveFolder: 'addons', archiveDir: 'Midnight_Marshal/game/citadel/addons' },
            { sourceFileName: 'pak01_dir.vpk', archiveFolder: 'addons', archiveDir: 'Winter_Frontier/game/citadel/addons' },
        ])).toEqual(['Duststorm Ranger', 'Midnight Marshal', 'Winter Frontier']);
    });

    it('strips a shared wrapper folder and preserves multi-level variant distinctions', () => {
        const entries = [
            { sourceFileName: 'pak01_dir.vpk', archiveFolder: 'addons', archiveDir: 'Holliday_Remodel/Red/With_Hat/addons' },
            { sourceFileName: 'pak01_dir.vpk', archiveFolder: 'addons', archiveDir: 'Holliday_Remodel/Red/No_Hat/addons' },
            { sourceFileName: 'pak01_dir.vpk', archiveFolder: 'addons', archiveDir: 'Holliday_Remodel/Blue/With_Hat/addons' },
        ];
        expect(resolveDistinguishingFolders(entries)).toEqual([
            ['Red', 'With_Hat'],
            ['Red', 'No_Hat'],
            ['Blue', 'With_Hat'],
        ]);
        expect(resolveArchiveVariantLabels(entries)).toEqual([
            'Red / With Hat',
            'Red / No Hat',
            'Blue / With Hat',
        ]);
    });

    it('falls back to distinct descriptive VPK stems when all siblings sit in one addons/ or wrapper folder', () => {
        expect(resolveArchiveVariantLabels([
            { sourceFileName: 'holliday_duststorm_dir.vpk', archiveFolder: 'addons', archiveDir: 'addons' },
            { sourceFileName: 'holliday_midnight_dir.vpk', archiveFolder: 'addons', archiveDir: 'addons' },
        ])).toEqual(['Holliday Duststorm', 'Holliday Midnight']);

        expect(resolveArchiveVariantLabels([
            { sourceFileName: 'pak01_body_dir.vpk', archiveFolder: 'Holliday_Remodel', archiveDir: 'Holliday_Remodel' },
            { sourceFileName: 'pak02_voice_dir.vpk', archiveFolder: 'Holliday_Remodel', archiveDir: 'Holliday_Remodel' },
        ])).toEqual(['Body', 'Voice']);
    });

    it('disambiguates sibling VPKs sharing a variant folder when their descriptive stems differ', () => {
        expect(resolveArchiveVariantLabels([
            { sourceFileName: 'hat_dir.vpk', archiveFolder: 'Red', archiveDir: 'Red' },
            { sourceFileName: 'no_hat_dir.vpk', archiveFolder: 'Red', archiveDir: 'Red' },
            { sourceFileName: 'hat_dir.vpk', archiveFolder: 'Blue', archiveDir: 'Blue' },
        ])).toEqual(['Red / Hat', 'Red / No Hat', 'Blue']);
    });

    it('leaves labels undefined when neither folders nor stems differentiate siblings', () => {
        expect(resolveArchiveVariantLabels([
            { sourceFileName: 'pak01_dir.vpk', archiveFolder: 'addons', archiveDir: 'addons' },
            { sourceFileName: 'pak02_dir.vpk', archiveFolder: 'addons', archiveDir: 'addons' },
        ])).toEqual([undefined, undefined]);

        expect(resolveArchiveVariantLabels([
            { sourceFileName: 'pak01_holliday_dir.vpk', archiveFolder: 'addons', archiveDir: 'addons' },
            { sourceFileName: 'pak02_holliday_dir.vpk', archiveFolder: 'addons', archiveDir: 'addons' },
        ])).toEqual([undefined, undefined]);
    });

    it('leaves the base VPK unlabelled when a shared wrapper holds a base VPK plus an optional subfolder', () => {
        expect(resolveArchiveVariantLabels([
            { sourceFileName: 'pak01_holliday_dir.vpk', archiveFolder: 'Main', archiveDir: 'Main' },
            { sourceFileName: 'pak02_holliday_dir.vpk', archiveFolder: 'Optional_Hat', archiveDir: 'Main/Optional_Hat' },
        ])).toEqual([undefined, 'Optional Hat']);
    });

    it('prettifies underscores and hyphens cleanly', () => {
        expect(prettifyArchiveLabel('Tailed_mod-Beard')).toBe('Tailed Mod Beard');
    });
});

describe('hasBogusArchiveVariantLabel', () => {
    it('flags auto-stamped Addons and install-path labels when a GameBanana fallback exists', () => {
        expect(hasBogusArchiveVariantLabel({
            modName: 'Holliday Remodel',
            fileDescription: 'Original Holliday color scheme',
            sourceFileName: 'holliday_basic_colors_791e6',
            archiveVpkPath: 'addons/holliday_remodel_dir.vpk',
            variantLabel: 'Addons',
        })).toBe(true);

        // Pre-#470 install without archiveVpkPath still clears boilerplate "Addons".
        expect(hasBogusArchiveVariantLabel({
            modName: 'Holliday Remodel',
            sourceFileName: 'holliday_duststorm_ranger_7670a',
            variantLabel: 'Addons',
        })).toBe(true);

        expect(hasBogusArchiveVariantLabel({
            modName: 'Holliday Remodel',
            fileDescription: 'Duststorm Ranger color scheme',
            variantLabel: 'Citadel',
        })).toBe(true);
    });

    it('flags single-VPK wrapper labels that merely repeated the mod title', () => {
        expect(hasBogusArchiveVariantLabel({
            modName: 'Holliday Remodel',
            fileDescription: 'Duststorm Ranger color scheme',
            archiveVpkPath: 'Holliday_Remodel/holliday_remodel_dir.vpk',
            variantLabel: 'Holliday Remodel',
        })).toBe(true);
    });

    it('preserves manual renames, genuine variant labels, local imports, and rows without fallback labels', () => {
        expect(hasBogusArchiveVariantLabel({
            modName: 'Holliday Remodel',
            fileDescription: 'Original Holliday color scheme',
            archiveVpkPath: 'addons/holliday_remodel_dir.vpk',
            variantLabel: 'Addons',
            variantLabelSource: 'manual',
        })).toBe(false);

        expect(hasBogusArchiveVariantLabel({
            modName: 'Holliday Remodel',
            fileDescription: 'Original Holliday color scheme',
            archiveVpkPath: 'addons/holliday_remodel_dir.vpk',
            variantLabel: 'My Favorite Holliday',
        })).toBe(false);

        expect(hasBogusArchiveVariantLabel({
            modName: 'Tailed Infernus',
            fileDescription: 'Main file',
            vpkIndex: 0,
            archiveVpkPath: 'Tailed_mod_Beard/pak83_dir.vpk',
            variantLabel: 'Tailed Mod Beard',
        })).toBe(false);

        expect(hasBogusArchiveVariantLabel({
            localImport: true,
            sourceFileName: 'skin',
            variantLabel: 'Addons',
        })).toBe(false);

        expect(hasBogusArchiveVariantLabel({
            modName: 'Holliday Remodel',
            variantLabel: 'Addons',
        })).toBe(false);
    });
});
