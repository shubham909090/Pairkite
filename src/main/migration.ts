import { createCipheriv, randomBytes } from 'node:crypto';
import { writeFileSync, readFileSync, lstatSync } from 'node:fs';
import type { Dialog, SafeStorage } from 'electron';

export function sealMigration(records: unknown, settings: unknown, key: Buffer) {
  if (!Array.isArray(records) || records.length > 12) throw Error('Invalid pairing list');
  const nonce = randomBytes(12);
  const cipher = createCipheriv('chacha20-poly1305', key, nonce, { authTagLength: 16 });
  const clear = Buffer.from(JSON.stringify({ schema: 1, records, settings }));
  try {
    return Buffer.concat([nonce, cipher.update(clear), cipher.final(), cipher.getAuthTag()]);
  } finally {
    clear.fill(0);
  }
}

// Only a native owner dialog may approve an export. The renderer never
// receives the record list, the destination or the recovery code.
export async function migrateForOwner(
  file: string,
  storage: SafeStorage,
  dialog: Dialog,
  preferences: () => Promise<unknown>,
  transition = false,
) {
  const confirm = await dialog.showMessageBox({
    type: 'warning',
    title: 'Move saved devices',
    message: transition ? 'Switch to the new Zoop app?' : 'Create an encrypted Zoop migration file?',
    detail: transition ?
      'The new app uses a separate profile. Back up saved devices for manual import, or pair again. History stays in your old profile. Keep the recovery code private.' :
      'Do this only on your own computer while sharing is off. Anyone with both the file and its recovery code can impersonate your paired devices. Access must be approved again.',
    buttons: transition ? ['Cancel', 'Back up and update', 'Update without importing'] : ['Cancel', 'Create encrypted file'],
    cancelId: 0,
    defaultId: 0,
  });
  if (transition && confirm.response === 2) return true;
  if (confirm.response !== 1) return false;
  const choice = await dialog.showSaveDialog({ defaultPath: 'Zoop-migration.enc' });
  if (choice.canceled || !choice.filePath) return false;
  const key = randomBytes(32);
  try {
    const meta = lstatSync(file, { throwIfNoEntry: false });
    if (meta && (!meta.isFile() || meta.size > 65536 || !storage.isEncryptionAvailable()))
      throw Error('Locked');
    const records = meta ? JSON.parse(storage.decryptString(readFileSync(file))) : [];
    writeFileSync(choice.filePath, sealMigration(records, await preferences(), key), {
      flag: 'wx',
      mode: 0o600,
    });
    await dialog.showMessageBox({
      title: 'Zoop migration',
      message: 'Keep this recovery code private',
      detail:
        'Enter it only in the Zoop import prompt on this computer. Never share it in chat.\n\n' +
        key.toString('hex'),
      buttons: ['Done'],
    });
    return true;
  } finally {
    key.fill(0);
  }
}
