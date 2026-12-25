/**
 * Play's start-up wiring (a composition root, docs/architecture-boundaries.md): registers the
 * resume functions of Play's server work with the shared registry
 * (lib/server/startup-resume-registry.ts), which instrumentation-node.ts runs once after start.
 * instrumentation.ts imports this file inside its nodejs block, before registerNode. Each
 * function loads its module only when it runs, so start-up stays light.
 *
 * #171: these ran through six resume routes the server POSTed to itself, which sign-in refused
 * without a PROMPT_API_TOKEN. Now they run in-process, with no call over HTTP.
 */
import { registerStartupResume } from '@/lib/server/startup-resume-registry';
import { serverOwnOrigin } from '@/lib/server/own-origin';

// Cut's render queue (cut-render-queue-server.ts): what was waiting, or rendering when the
// server stopped, renders again without waiting for a Cut page to open (listing it starts it).
registerStartupResume('cut-renders', {
  label: "Cut's renders",
  run: async () => {
    const { cutRenderQueue } = await import('@/lib/film/cut-render-queue-server');
    await cutRenderQueue().list();
  },
});

// The episode writer (writer-job-server.ts): a screenplay being written when the server stopped
// carries on from its last scene, as the user who started it (the job's recorded owner).
registerStartupResume('writer', {
  label: 'The episode writer',
  run: async () => {
    const { resumeWriterJobs } = await import('@/lib/day/writer-job-server');
    resumeWriterJobs();
  },
});

// The episode autopilot's steps before the run (autopilot-job-server.ts): from the next one.
registerStartupResume('autopilot', {
  label: 'The episode autopilot',
  run: async () => {
    const { resumeAutopilotJobs } = await import('@/lib/day/autopilot-job-server');
    resumeAutopilotJobs();
  },
});

// Cut's lines being read (line-read-job-server.ts): carried on from the next line.
registerStartupResume('read-lines', {
  label: "Cut's line reads",
  run: async () => {
    const { resumeLineReadJobs } = await import('@/lib/film/line-read-job-server');
    resumeLineReadJobs();
  },
});

// A run's lines read ahead of its cut (cut-ready-server.ts): planned again, or waited for.
registerStartupResume('cut-ready', {
  label: 'Reading lines ahead of the cut',
  run: async () => {
    const { resumeCutReadyJobs } = await import('@/lib/film/cut-ready-server');
    resumeCutReadyJobs();
  },
});

// Scene runs the server was rendering when it stopped (FINISHING_PLAN Phase 3): each waits for
// the take it had in flight, never queues a second, and runs in its saved scope (its owner).
// Their own fetches go to serverOwnOrigin(), never an address a request named.
registerStartupResume('scene-runs', {
  label: 'Scene runs',
  run: async () => {
    if (process.env.CASTCUT_SERVER_RUNS === 'off') return;
    const { isServerStorageEnabled } = await import('@/lib/storage/server-storage');
    if (!isServerStorageEnabled()) return;
    const { resumeServerRuns } = await import('@/lib/day/run-service-server');
    resumeServerRuns(serverOwnOrigin());
  },
});
