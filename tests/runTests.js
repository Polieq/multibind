import system from 'system';

import {buildBackupCodecSuite} from './backupCodec.test.js';
import {buildBackupImportPreviewDialogSuite} from './backupImportPreviewDialog.test.js';
import {buildCompatSuite} from './compat.test.js';
import {buildConflictDetectorSuite} from './conflictDetector.test.js';
import {buildConflictDialogSuite} from './conflictDialog.test.js';
import {buildGSettingsBackendSuite} from './gsettingsBackend.test.js';
import {buildKeybindingModelSuite} from './keybindingModel.test.js';
import {buildKeybindingServiceSuite} from './keybindingService.test.js';
import {buildShortcutPermissionSuite} from './shortcutPermission.test.js';

const suites = [
    buildKeybindingModelSuite(),
    buildConflictDetectorSuite(),
    buildConflictDialogSuite(),
    buildBackupCodecSuite(),
    buildBackupImportPreviewDialogSuite(),
    buildCompatSuite(),
    buildGSettingsBackendSuite(),
    buildKeybindingServiceSuite(),
    buildShortcutPermissionSuite(),
];

let totalPassed = 0;
let totalFailed = 0;

print('Running MultiBind test suite...\n');

for (const suite of suites) {
    const {passed, failed} = suite.run();
    totalPassed += passed;
    totalFailed += failed;
}

print(`\nSummary: ${totalPassed} passed, ${totalFailed} failed`);
system.exit(totalFailed === 0 ? 0 : 1);
