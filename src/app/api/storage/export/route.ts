import { apiError, apiJson, apiMethodNotAllowed } from '@/lib/api/response';
import { resolveRequestUser } from '@/lib/auth/access';
import { writeUserExportSnapshot } from '@/lib/storage/user-server-storage';
import { encryptExportPayload } from '@/lib/storage/export-encryption';
import { readUserServerStorage } from '@/lib/storage/user-server-storage';
import { adultExportGallery } from '@/lib/gallery/adult-held-server';
import {
  adultRegisterUnreadableMessage,
  couldNotCheckLeftOutMessage,
} from '@/lib/gallery/adult-check';

export const runtime = 'nodejs';

export async function POST(request: Request) {
  const user = resolveRequestUser(request);
  if (!user?.enabled) {
    return apiError('Sign in required.', 401);
  }
  const body = (await request.json()) as { passphrase?: string };
  // The backup carries no take the adult check hasn't passed, nor one made from it. The list
  // can't be read: no backup until it can — said, not written without its Gallery.
  const exported = await adultExportGallery(
    readUserServerStorage<unknown>(user.id, 'comfy-gallery'),
    user.id
  );
  if (!exported) {
    return apiError(adultRegisterUnreadableMessage('backup'), 503, {
      adultRegisterUnreadable: true,
    });
  }
  const history = readUserServerStorage<unknown>(user.id, 'prompt-history');
  const { gallery, notChecked, again } = exported;
  // Takes it couldn't be told of are left out, and said.
  const said = notChecked
    ? { couldNotCheckLeftOut: notChecked, message: couldNotCheckLeftOutMessage(notChecked, again) }
    : {};
  const payload = {
    exportedAt: Date.now(),
    username: user.username,
    history,
    gallery,
    ...(notChecked ? { couldNotCheckLeftOut: notChecked } : {}),
  };

  if (body.passphrase?.trim()) {
    const encrypted = encryptExportPayload(JSON.stringify(payload), body.passphrase.trim());
    const filename = writeUserExportSnapshot(user.id, user.username, {
      encrypted: true,
      payload: encrypted,
    });
    return apiJson({ filename, encrypted: true, ...said });
  }

  const filename = writeUserExportSnapshot(user.id, user.username, payload);
  return apiJson({ filename, encrypted: false, ...said });
}

export async function OPTIONS() {
  return apiMethodNotAllowed(['POST'], '/api/storage/export');
}
