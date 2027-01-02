import type { ComposeNamesNote as Note } from '@/hooks/compose/useComposePictureNames';

/** What was done with the pictures: being read, the names that were added, or why none were. */
export function ComposeNamesNote({ note }: { note: Note | null }) {
  return (
    <div role="status" data-testid="compose-names-note">
      {note?.state === 'reading' ? (
        <p className="ui-alert-info">
          Reading your pictures, to name what goes and what comes. Your instruction is queued right
          after.
        </p>
      ) : null}
      {note?.state === 'named' ? (
        <div className="ui-alert-info">
          <p>Castcut read the pictures and added their names. This is what was queued:</p>
          <p className="mt-2 whitespace-pre-wrap font-mono text-sm">{note.text}</p>
          {note.message ? <p className="mt-2">{note.message}</p> : null}
        </div>
      ) : null}
      {note?.state === 'said' ? <p className="ui-alert-warning">{note.message}</p> : null}
    </div>
  );
}
