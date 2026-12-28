import { createServer } from 'http';
import { parse } from 'url';
import next from 'next';
import { attachInterviewASRWebSocket } from './lib/interview-asr-ws-server';
import { attachInterviewTTSWebSocket } from './lib/interview-tts-ws-server';
import { startResumeProcessingWorker } from './lib/resume-processing-worker';
import { startJobBackgroundWorker, stopJobBackgroundWorker } from './lib/job-background-worker';
import { startApplicationProfileWorker } from './lib/application-profile-worker';
import { startCreditMaintenanceWorker } from './lib/credit-maintenance-worker';
import { startDailyJobReportWorker } from './lib/daily-job-report-worker';

const dev = process.env.NODE_ENV !== 'production';
const hostname = process.env.HOSTNAME || '0.0.0.0';
const port = parseInt(process.env.PORT || '5000', 10);

/**
 * Worker-only mode runs the background workers without Next.js or an HTTP
 * listener, so job sync / resume parsing no longer share an event loop with
 * request rendering (long GC pauses and CPU spikes used to show up as admin
 * pages stalling).
 *
 * Run it as a separate service:
 *   web:    JOBS_AUTO_WORKER=false  …  node dist/server.js
 *   worker: WORKER_ONLY=true        …  node dist/server.js
 */
const workerOnly = process.env.WORKER_ONLY === 'true';

function installGracefulShutdown(cleanup?: () => void): void {
  let shuttingDown = false;
  const shutdown = (signal: NodeJS.Signals) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`> Received ${signal}, releasing job sync leases and shutting down...`);
    try {
      cleanup?.();
    } catch {
      // Ignore server close errors during exit
    }
    void stopJobBackgroundWorker(4_000).finally(() => {
      process.exit(0);
    });
  };
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

if (workerOnly) {
  const httpWorkerDisabled = process.env.JOBS_AUTO_WORKER === 'false';
  console.log('> Worker-only mode: HTTP serving disabled');
  if (httpWorkerDisabled) {
    console.warn(
      '> JOBS_AUTO_WORKER=false also disables the job sync worker in WORKER_ONLY mode; unset it on the worker service.',
    );
  }
  startResumeProcessingWorker();
  startJobBackgroundWorker();
  startApplicationProfileWorker();
  startCreditMaintenanceWorker();
  startDailyJobReportWorker();

  // The workers schedule themselves with unref'd timers, so without an HTTP
  // server nothing would keep the process alive.
  const keepAlive = setInterval(() => undefined, 60_000);
  installGracefulShutdown(() => clearInterval(keepAlive));
} else {
  // Create Next.js app
  const app = next({ dev, hostname, port });
  const handle = app.getRequestHandler();

  app.prepare().then(() => {
    const server = createServer(async (req, res) => {
      try {
        const parsedUrl = parse(req.url!, true);
        await handle(req, res, parsedUrl);
      } catch (err) {
        console.error('Error occurred handling', req.url, err);
        res.statusCode = 500;
        res.end('Internal server error');
      }
    });
    const asrUpgradeHandler = attachInterviewASRWebSocket(server);
    const ttsUpgradeHandler = attachInterviewTTSWebSocket(server);

    // Next registers its own upgrade listener during app.prepare(). An ASR/TTS
    // handler authenticates asynchronously, so allowing Next's listener to run
    // for the same socket closes it before our ticket check can finish. Keep
    // exactly one dispatcher and hand non-interview upgrades back to Next.
    const nextUpgradeHandlers = server.listeners('upgrade').filter(
      (handler) => handler !== asrUpgradeHandler && handler !== ttsUpgradeHandler,
    );
    server.removeAllListeners('upgrade');
    server.on('upgrade', (request, socket, head) => {
      const pathname = new URL(request.url || '/', 'http://localhost').pathname;
      if (pathname === '/ws/interview/asr') {
        asrUpgradeHandler(request, socket, head);
        return;
      }
      if (pathname === '/ws/interview/tts') {
        ttsUpgradeHandler(request, socket, head);
        return;
      }
      nextUpgradeHandlers.forEach((handler) => handler.call(server, request, socket, head));
    });
    server.once('error', (err) => {
      console.error(err);
      process.exit(1);
    });
    server.listen(port, hostname, () => {
      installGracefulShutdown(() => {
        server.close();
      });
      startResumeProcessingWorker();
      startJobBackgroundWorker();
      startApplicationProfileWorker();
      startCreditMaintenanceWorker();
      if (process.env.JOBS_AUTO_WORKER !== 'false') {
        startDailyJobReportWorker();
      }
      console.log(
        `> Server listening at http://${hostname}:${port} as ${
          dev ? 'development' : 'production'
        }`,
      );
    });
  });
}