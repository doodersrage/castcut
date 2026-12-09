'use client';

import { useId } from 'react';
import { Button } from '@/components/ui/Button';
import { FieldLabel, TextInput } from '@/components/ui/Field';
import type { LoraTrainPanelViewModel } from '@/components/settings/lora-train/useLoraTrainPanel';
import { LORA_TRAIN_TEMPLATES } from '@/lib/lora/train-templates';
import { useEngineAddressSave } from '@/hooks/useEngineAddressSave';

type Props = Pick<
  LoraTrainPanelViewModel,
  | 'canEditTrainer'
  | 'prefs'
  | 'trigger'
  | 'setTrigger'
  | 'outputPath'
  | 'setOutputPath'
  | 'datasetPath'
  | 'setDatasetPath'
  | 'busy'
  | 'envFlags'
  | 'trainerHint'
  | 'persistPrefs'
  | 'refreshFromServer'
  | 'startJob'
>;

export function LoraTrainPanelForm({
  canEditTrainer,
  prefs,
  trigger,
  setTrigger,
  outputPath,
  setOutputPath,
  datasetPath,
  setDatasetPath,
  busy,
  envFlags,
  trainerHint,
  persistPrefs,
  refreshFromServer,
  startJob,
}: Props) {
  const formId = useId();
  const trainerAddressSave = useEngineAddressSave('trainer');

  return (
    <>
      <p className="text-sm text-[var(--text-muted)]">
        GPU training runs out of process. Prefer a first-party kohya / sd-scripts template, or set a
        trainer webhook / command as an escape hatch. Jobs persist in SQLite under{' '}
        <code className="ui-inline-code">PROMPT_DATA_DIR</code>. Cast Export → Train writes a
        dataset folder and passes <code className="ui-inline-code">datasetPath</code> into start.
      </p>

      <p className="type-caption text-[var(--text-muted)]">{trainerHint}</p>
      <p className="type-caption text-[var(--text-muted)]">
        The trainer command and kohya script come only from the server: set{' '}
        <code className="ui-inline-code">TRAINER_COMMAND</code> or{' '}
        <code className="ui-inline-code">TRAINER_KOHYA_SCRIPT</code> in the server&apos;s
        environment (<code className="ui-inline-code">.env</code> or Docker compose) and restart
        Castcut. Env <code className="ui-inline-code">TRAINER_URL</code> wins over the Settings
        trainer URL.
      </p>
      {!canEditTrainer ? (
        <p className="type-caption text-[var(--tint-warning-text)]">
          Admin sign-in required to edit trainer URL or command.
        </p>
      ) : null}

      <div className="grid gap-3 sm:grid-cols-2">
        <label className="block space-y-1.5 sm:col-span-2">
          <FieldLabel htmlFor={`${formId}-template`}>Kohya template</FieldLabel>
          <select
            id={`${formId}-template`}
            className="ui-input w-full px-[var(--input-padding-x)] py-[var(--input-padding-y)] type-body"
            value={prefs.templateId ?? 'kohya-sdxl'}
            onChange={event => persistPrefs({ ...prefs, templateId: event.target.value })}
            disabled={!canEditTrainer || envFlags.envUrl || envFlags.envCommand}
          >
            {LORA_TRAIN_TEMPLATES.map(template => (
              <option key={template.id} value={template.id}>
                {template.label} — {template.description}
              </option>
            ))}
          </select>
        </label>
        <ServerTrainerValue
          id={`${formId}-kohya`}
          label="Kohya train_network.py (server)"
          envKey="TRAINER_KOHYA_SCRIPT"
          value={envFlags.kohyaScript}
          checked={envFlags.checked}
          savedValue={prefs.kohyaScript}
        />
        <label className="block space-y-1.5">
          <FieldLabel htmlFor={`${formId}-rank`}>Network rank</FieldLabel>
          <TextInput
            id={`${formId}-rank`}
            type="number"
            min={1}
            max={256}
            value={prefs.networkRank ?? ''}
            onChange={event => {
              const raw = event.target.value.trim();
              persistPrefs({
                ...prefs,
                networkRank: raw ? Number(raw) : undefined,
              });
            }}
            placeholder="16"
            disabled={!canEditTrainer}
          />
        </label>
        <label className="block space-y-1.5">
          <FieldLabel htmlFor={`${formId}-steps`}>Max steps</FieldLabel>
          <TextInput
            id={`${formId}-steps`}
            type="number"
            min={1}
            value={prefs.maxTrainSteps ?? ''}
            onChange={event => {
              const raw = event.target.value.trim();
              persistPrefs({
                ...prefs,
                maxTrainSteps: raw ? Number(raw) : undefined,
              });
            }}
            placeholder="1500"
            disabled={!canEditTrainer}
          />
        </label>
        <label className="block space-y-1.5">
          <FieldLabel htmlFor={`${formId}-res`}>Resolution</FieldLabel>
          <TextInput
            id={`${formId}-res`}
            type="number"
            min={64}
            step={64}
            value={prefs.resolution ?? ''}
            onChange={event => {
              const raw = event.target.value.trim();
              persistPrefs({
                ...prefs,
                resolution: raw ? Number(raw) : undefined,
              });
            }}
            placeholder="1024"
            disabled={!canEditTrainer}
          />
        </label>
        <label className="block space-y-1.5 sm:col-span-2">
          <FieldLabel htmlFor={`${formId}-dataset`}>Dataset path</FieldLabel>
          <TextInput
            id={`${formId}-dataset`}
            value={datasetPath}
            onChange={event => {
              setDatasetPath(event.target.value);
              persistPrefs({ ...prefs, datasetPath: event.target.value });
            }}
            placeholder="/var/lib/prompt-studio/lora-datasets/…"
            className="font-mono text-sm"
          />
        </label>
        <div className="block space-y-1.5 sm:col-span-2">
          <FieldLabel htmlFor={`${formId}-url`}>Trainer URL (escape hatch)</FieldLabel>
          <TextInput
            id={`${formId}-url`}
            value={prefs.trainerUrl ?? ''}
            onChange={event => persistPrefs({ ...prefs, trainerUrl: event.target.value })}
            onBlur={event => void trainerAddressSave.save(event.target.value)}
            onKeyDown={event => {
              if (event.key === 'Enter') void trainerAddressSave.save(event.currentTarget.value);
            }}
            placeholder="http://127.0.0.1:7860/train"
            disabled={envFlags.envUrl || !canEditTrainer}
            aria-describedby={`${formId}-url-note`}
          />
          <p
            id={`${formId}-url-note`}
            className={`type-caption ${trainerAddressSave.status && !trainerAddressSave.status.ok ? 'text-[var(--tint-warning-text)]' : 'text-[var(--text-muted)]'}`}
          >
            {trainerAddressSave.status?.text ??
              'Saved on the server when you leave the field: the server posts only to trainer addresses it is configured with.'}
          </p>
        </div>
        <ServerTrainerValue
          id={`${formId}-cmd`}
          label="Trainer command (server, escape hatch)"
          envKey="TRAINER_COMMAND"
          value={envFlags.command}
          checked={envFlags.checked}
          savedValue={prefs.trainerCommand}
        />
        <label className="block space-y-1.5">
          <FieldLabel htmlFor={`${formId}-out`}>Output path / LoRA file</FieldLabel>
          <TextInput
            id={`${formId}-out`}
            value={outputPath}
            onChange={event => {
              setOutputPath(event.target.value);
              persistPrefs({ ...prefs, outputDir: event.target.value });
            }}
            placeholder="my_character_v1.safetensors"
            className="font-mono text-sm"
          />
        </label>
        <label className="block space-y-1.5">
          <FieldLabel htmlFor={`${formId}-base`}>Base model</FieldLabel>
          <TextInput
            id={`${formId}-base`}
            value={prefs.baseModel ?? ''}
            onChange={event => persistPrefs({ ...prefs, baseModel: event.target.value })}
            placeholder="/models/checkpoints/sd_xl_base_1.0.safetensors"
            className="font-mono text-sm"
          />
        </label>
        <label className="block space-y-1.5 sm:col-span-2">
          <FieldLabel htmlFor={`${formId}-trigger`}>Trigger word</FieldLabel>
          <TextInput
            id={`${formId}-trigger`}
            value={trigger}
            onChange={event => setTrigger(event.target.value)}
            placeholder="ohwx person"
          />
        </label>
      </div>

      <label className="flex items-center gap-2 text-sm text-[var(--text-secondary)]">
        <input
          type="checkbox"
          checked={prefs.activateOnRegister !== false}
          onChange={event => persistPrefs({ ...prefs, activateOnRegister: event.target.checked })}
          className="h-4 w-4 rounded border-[var(--border-default)] bg-[var(--bg-base)] accent-[var(--accent)]"
        />
        Activate in session LoRA stack on register
      </label>
      <label className="flex items-center gap-2 text-sm text-[var(--text-secondary)]">
        <input
          type="checkbox"
          checked={prefs.autoQueueValidation === true}
          onChange={event => persistPrefs({ ...prefs, autoQueueValidation: event.target.checked })}
          className="h-4 w-4 rounded border-[var(--border-default)] bg-[var(--bg-base)] accent-[var(--accent)]"
        />
        Auto-queue validation render when a train job registers
      </label>

      <div className="flex flex-wrap gap-2">
        <Button
          type="button"
          variant="primary"
          size="sm"
          loading={busy}
          onClick={() => void startJob()}
        >
          Start train job
        </Button>
        <Button
          type="button"
          variant="secondary"
          size="sm"
          onClick={() => void refreshFromServer()}
        >
          Refresh status
        </Button>
      </div>
    </>
  );
}

/** A trainer program the server runs, shown read-only: it is set only in the server's env. */
function ServerTrainerValue({
  id,
  label,
  envKey,
  value,
  checked,
  savedValue,
}: {
  id: string;
  label: string;
  envKey: string;
  value: string;
  checked: 'pending' | 'ok' | 'failed';
  /** A value typed into Settings before it became server-only — shown so it can be copied. */
  savedValue?: string;
}) {
  const saved = savedValue?.trim() ?? '';
  return (
    <div className="block space-y-1.5 sm:col-span-2">
      <FieldLabel htmlFor={id}>{label}</FieldLabel>
      <TextInput
        id={id}
        value={
          checked === 'ok'
            ? value || 'Not set'
            : checked === 'failed'
              ? 'Could not read the server setting (admin sign-in needed, or server offline)'
              : 'Checking the server…'
        }
        readOnly
        aria-describedby={`${id}-note`}
        className="font-mono text-sm"
      />
      <p id={`${id}-note`} className="type-caption text-[var(--text-muted)]">
        Set <code className="ui-inline-code">{envKey}</code> on the server to change this.
      </p>
      {saved && !(checked === 'ok' && saved === value) ? (
        <p className="type-caption text-[var(--tint-warning-text)]">
          Settings has an older value that is no longer used:{' '}
          <code className="ui-inline-code break-all">{saved}</code>. To keep training with it, set{' '}
          <code className="ui-inline-code">{envKey}</code> to it on the server.
        </p>
      ) : null}
    </div>
  );
}
