import fs from 'fs/promises';
import os from 'os';
import * as tmp from 'tmp';
import axios from 'axios';

import { ApiClient } from '@/api/api';
import { TrackedSession, SessionEncryptionData } from './types';
import { coreAbsenceHint, coreIsRunning, findCore } from '@/herdr/core';
import { herdrSessionHost, sessionLabels, type SessionHost } from '@/herdr/sessionHost';
import { loadTerminalRegistry } from '@/herdr/terminalRegistry';
import { watchTerminals, type TerminalRow } from '@/herdr/terminals';
import { seenMarker } from '@/herdr/seen';
import { terminalVerbs } from '@/herdr/terminalOps';
import { terminalAttach } from '@/herdr/attach';
import { connectCore } from '@/herdr/connect';
import { MachineMetadata, DaemonState, Metadata } from '@/api/types';
import { SpawnSessionOptions, SpawnSessionResult } from '@/modules/common/registerCommonHandlers';
import { logger } from '@/ui/logger';
import { authAndSetupMachineIfNeeded } from '@/ui/auth';
import { configuration } from '@/configuration';
import { startCaffeinate, stopCaffeinate } from '@/utils/caffeinate';
import packageJson from '../../package.json';
import { getEnvironmentInfo } from '@/ui/doctor';
import { spawnHappyCLI } from '@/utils/spawnHappyCLI';
import { writeDaemonState, readDaemonState, acquireDaemonLock, releaseDaemonLock, readPersistedSessions, persistSession, markSessionStopped } from '@/persistence';
import type { PersistedSession } from '@/persistence';

import { cleanupDaemonState, isDaemonRunningCurrentlyInstalledHappyVersion, stopDaemon } from './controlClient';
import { startDaemonControlServer } from './controlServer';
import { ccrCatalogue } from '@/ccr/models';
import { statSync } from 'fs';
import { join } from 'path';
import { projectPath } from '@/projectPath';
import { getTmuxUtilities, isTmuxAvailable, parseTmuxSessionIdentifier, formatTmuxSessionIdentifier } from '@/utils/tmux';
import { expandEnvironmentVariables } from '@/utils/expandEnvVars';
import { detectCLIAvailability } from '@/utils/detectCLI';
import { buildResumeLaunch } from '@/resume/handleResumeCommand';
import { detectResumeSupport } from '@/resume/localHappyAgentAuth';
import { encodeBase64, decodeBase64, decrypt } from '@/api/encryption';
import type { ResumeSessionOptions } from '@/api/apiMachine';
import {
  buildSessionChildEnvironment,
  sanitizeSessionEnvironment,
  wrapTmuxCommandWithSessionEnvironmentSanitizer,
} from './sessionEnvironment';
import { startHappyTerminalDaemon } from './happyTerminalBoot';
import { appendDaemonSpawnModeArgs, shouldForwardDaemonPermissionMode } from './spawnModeArgs';
import { hasPersistedProcessConflict, isPidAlive, machineBootTimeMs } from './sessionLiveness';

/** Shell-escape a string for safe interpolation into tmux commands. */
function shellescape(s: string): string {
    return "'" + s.replace(/'/g, "'\\''") + "'";
}

/**
 * The agent command and its arguments for a daemon-spawned session. One
 * function for the plain spawn and the herdr host, so the two cannot drift
 * apart on agents, resume ids or the mode arguments.
 */
function sessionLaunchArgs(
    options: SpawnSessionOptions,
): { agentCommand: string; args: string[] } | { errorMessage: string } {
    let agentCommand: string;
    switch (options.agent) {
        case 'claude':
        case undefined:
            agentCommand = 'claude';
            break;
        case 'codex':
            agentCommand = 'codex';
            break;
        case 'gemini':
            agentCommand = 'gemini';
            break;
        case 'openclaw':
            agentCommand = 'openclaw';
            break;
        case 'agy':
            agentCommand = 'agy';
            break;
        default:
            return {
                errorMessage: `Unsupported agent type: '${options.agent}'. Please update your CLI to the latest version.`,
            };
    }
    const args = [agentCommand, '--happy-starting-mode', 'remote', '--started-by', 'daemon'];
    appendDaemonSpawnModeArgs(args, options, agentCommand);
    // Resume ids attach the new Happy session to a pre-existing provider
    // conversation created by the fork / duplicate RPC.
    if (options.resumeClaudeSessionId && agentCommand === 'claude') {
        args.push('--resume', options.resumeClaudeSessionId);
    }
    if (options.resumeCodexThreadId && agentCommand === 'codex') {
        args.push('--resume', options.resumeCodexThreadId);
    }
    return { agentCommand, args };
}

// Prepare initial metadata
// Suffix host with `-dev` for the HAPPY_VARIANT=dev variant so the dev daemon
// is visually distinct from the stable one in the machine list (they otherwise
// share the same hostname and look identical).
const hostSuffix = process.env.HAPPY_VARIANT === 'dev' ? '-dev' : '';
export const initialMachineMetadata: MachineMetadata = {
  host: os.hostname() + hostSuffix,
  platform: os.platform(),
  happyCliVersion: packageJson.version,
  homeDir: os.homedir(),
  happyHomeDir: configuration.happyHomeDir,
  happyLibDir: projectPath(),
  cliAvailability: detectCLIAvailability(),
  resumeSupport: { ...detectResumeSupport(), rpcAvailable: true },
};

export async function startDaemon(): Promise<void> {
  // The daemon may have been launched from a session process. Keep its normal
  // environment, but never let session lineage or reconnect state reach a
  // later, unrelated child session.
  const ambientEnvironment = sanitizeSessionEnvironment(process.env);

  // We don't have cleanup function at the time of server construction
  // Control flow is:
  // 1. Create promise that will resolve when shutdown is requested
  // 2. Setup signal handlers to resolve this promise with the source of the shutdown
  // 3. Once our setup is complete - if all goes well - we await this promise
  // 4. When it resolves we can cleanup and exit
  //
  // In case the setup malfunctions - our signal handlers will not properly
  // shut down. We will force exit the process with code 1.
  let requestShutdown: (source: 'happy-app' | 'happy-cli' | 'os-signal' | 'exception', errorMessage?: string) => void;
  let resolvesWhenShutdownRequested = new Promise<({ source: 'happy-app' | 'happy-cli' | 'os-signal' | 'exception', errorMessage?: string })>((resolve) => {
    requestShutdown = (source, errorMessage) => {
      logger.debug(`[DAEMON RUN] Requesting shutdown (source: ${source}, errorMessage: ${errorMessage})`);

      // Fallback - in case startup malfunctions - we will force exit the process with code 1
      setTimeout(async () => {
        logger.debug('[DAEMON RUN] Startup malfunctioned, forcing exit with code 1');

        // Give time for logs to be flushed
        await new Promise(resolve => setTimeout(resolve, 100))

        process.exit(1);
      }, 1_000);

      // Start graceful shutdown
      resolve({ source, errorMessage });
    };
  });

  // Setup signal handlers
  process.on('SIGINT', () => {
    logger.debug('[DAEMON RUN] Received SIGINT');
    requestShutdown('os-signal');
  });

  process.on('SIGTERM', () => {
    logger.debug('[DAEMON RUN] Received SIGTERM');
    requestShutdown('os-signal');
  });

  process.on('uncaughtException', (error) => {
    logger.debug('[DAEMON RUN] FATAL: Uncaught exception', error);
    logger.debug(`[DAEMON RUN] Stack trace: ${error.stack}`);
    requestShutdown('exception', error.message);
  });

  process.on('unhandledRejection', (reason, promise) => {
    logger.debug('[DAEMON RUN] FATAL: Unhandled promise rejection', reason);
    logger.debug(`[DAEMON RUN] Rejected promise:`, promise);
    const error = reason instanceof Error ? reason : new Error(`Unhandled promise rejection: ${reason}`);
    logger.debug(`[DAEMON RUN] Stack trace: ${error.stack}`);
    requestShutdown('exception', error.message);
  });

  process.on('exit', (code) => {
    logger.debug(`[DAEMON RUN] Process exiting with code: ${code}`);
  });

  process.on('beforeExit', (code) => {
    logger.debug(`[DAEMON RUN] Process about to exit with code: ${code}`);
  });

  logger.debug('[DAEMON RUN] Starting daemon process...');
  logger.debugLargeJson('[DAEMON RUN] Environment', getEnvironmentInfo());

  // Check if already running
  // Check if running daemon version matches current CLI version
  const runningDaemonVersionMatches = await isDaemonRunningCurrentlyInstalledHappyVersion();
  if (!runningDaemonVersionMatches) {
    // TODO: This hand-rolled self-restart path is awkward to reason about and awkward to test.
    // We should probably migrate this daemon to native system service management
    // (launchd/systemd, similar to OpenClaw's model), so startup/start-at-login and upgrades
    // are owned by the OS instead of by the daemon trying to replace itself in-process.
    logger.debug('[DAEMON RUN] Daemon version mismatch detected, restarting daemon with current CLI version');
    await stopDaemon();
  } else {
    logger.debug('[DAEMON RUN] Daemon version matches, keeping existing daemon');
    console.log('Daemon already running with matching version');
    process.exit(0);
  }

  // Acquire exclusive lock (proves daemon is running)
  const daemonLockHandle = await acquireDaemonLock(5, 200);
  if (!daemonLockHandle) {
    logger.warn('[DAEMON RUN] Failed to acquire daemon lock; daemon startup did not complete');
    process.exit(1);
  }

  // At this point we should be safe to startup the daemon:
  // 1. Not have a stale daemon state
  // 2. Should not have another daemon process running

  try {
    // Happy Agent is a machine-level service shared by the mobile app and
    // Happy Terminal. Start it concurrently and keep this daemon boot path
    // independent from its install/download/network state.
    startHappyTerminalDaemon();

    // Start caffeinate
    const caffeinateStarted = startCaffeinate();
    if (caffeinateStarted) {
      logger.debug('[DAEMON RUN] Sleep prevention enabled');
    }

    // Ensure auth and machine registration BEFORE anything else
    const { credentials, machineId } = await authAndSetupMachineIfNeeded();
    // Which herdr terminal each session runs in, keyed by pid so a stop after
    // a daemon restart still reaches the terminal instead of leaving it behind.
    const herdrTerminals = loadTerminalRegistry(join(configuration.happyHomeDir, 'herdr-terminals.json'));
    // Sessions whose core vanished rather than whose process exited: a core
    // that restarts takes its terminals with it, and reporting that as the
    // session exiting sends people looking in the wrong place.
    const lostSessions: { sessionId: string; terminal: string; reason: string; at: number }[] = [];
    logger.debug('[DAEMON RUN] Auth and machine setup complete');

    // Setup state - key by PID
    const pidToTrackedSession = new Map<number, TrackedSession>();
    const bootTimeMs = machineBootTimeMs(os.uptime(), Date.now());
    const stoppingPids = new Set<number>();
    const registeringPids = new Set<number>();

    // Retain session data after process exits so resume can still find it.
    // Pre-populate from disk so sessions survive daemon restarts.
    const sessionIdToFinishedSession = new Map<string, TrackedSession>();
    const persisted = readPersistedSessions();
    for (const [id, s] of Object.entries(persisted)) {
      sessionIdToFinishedSession.set(id, {
        startedBy: 'persisted',
        happySessionId: id,
        happySessionMetadataFromLocalWebhook: s.metadata,
        encryption: {
          encryptionKey: decodeBase64(s.encryptionKey),
          encryptionVariant: s.encryptionVariant,
          seq: s.seq,
          metadataVersion: s.metadataVersion,
          agentStateVersion: s.agentStateVersion,
        },
        pid: 0,
      });
    }
    if (Object.keys(persisted).length > 0) {
      logger.debug(`[DAEMON RUN] Loaded ${Object.keys(persisted).length} persisted sessions from disk`);
    }

    // Session spawning awaiter system
    const pidToAwaiter = new Map<number, (session: TrackedSession) => void>();
    const pidToSpawnFailure = new Map<number, (message: string) => void>();

    // The herdr host, when `HAPPY_SESSION_HOST=herdr`. Looked up once: a
    // missing core is not re-probed per spawn, and the connection is shared
    // by every spawn and stop. It answers even with the flag off, so a stop
    // in the same daemon run as the spawn does not depend on the flag still
    // being set. The address itself is not persisted, so a session restored
    // after a daemon restart stops by pid and its terminal record is left for
    // `hc rm` — the fallback the host swap accepts.
    const isHerdrSessionHost = () => process.env.HAPPY_SESSION_HOST === 'herdr';
    let herdrHost: Promise<SessionHost | null> | null = null;
    const getHerdrHost = async (): Promise<SessionHost | null> => {
      if (!herdrHost) {
        herdrHost = findCore().then((core) => (core ? herdrSessionHost({ bin: core.path }) : null));
      }
      return herdrHost;
    };

    // The core's terminals, for clients that show what runs on this machine.
    // A terminal is not a session: it has no messages, so it travels in the
    // daemon state rather than as a session a client would try to open. The
    // producer runs whenever a core can be reached — not only under
    // `HAPPY_SESSION_HOST=herdr` — because listing is a read. It is not free,
    // though: `hc connect` starts a cold core, so a daemon on a machine that
    // has the binary but no running core will start one.
    let terminalRows: TerminalRow[] = [];
    let terminalWatch: { close: () => void } | null = null;
    const startTerminalWatch = async (): Promise<void> => {
      try {
        const host = await getHerdrHost();
        if (!host) return;
        // `hc connect` starts a core when none runs, and a core is the
        // operator's decision (`launchctl kickstart` or `hc server start`),
        // never a side effect of a Happy daemon. So the watch attaches to a
        // core that is already up and otherwise does nothing.
        if (!(await coreIsRunning())) {
          // State with no listener is not an idle host: it is the socket rule
          // having moved, which would otherwise read as "no terminals here".
          logger.debug(`[DAEMON RUN] No core is running; the terminal watch never starts one${coreAbsenceHint()}`);
          return;
        }
        const session = await host.connection();
        terminalWatch = await watchTerminals(session, (rows) => {
          terminalRows = rows;
          // A publish that fails must never reach the event loop as an
          // unhandled rejection: the rows are a convenience, the sessions are
          // the daemon's job.
          try {
            const publishing = apiMachine.updateDaemonState?.((state: DaemonState | null) => ({
              ...state,
              status: state?.status ?? 'running',
              terminals: rows
            }));
            void Promise.resolve(publishing).catch((error) => logger.debug('[DAEMON RUN] Publishing terminals failed:', error));
          } catch (error) {
            logger.debug('[DAEMON RUN] Publishing terminals failed:', error);
          }
        }, {
          // A core that restarts takes the event channel with it. The host
          // caches one connection, so recovery means dropping it and asking
          // for another — only reached once a call has already failed, and
          // only when a core is running again, so recovery cannot start one.
          reconnect: async () => {
            host.close();
            if (!(await coreIsRunning())) throw new Error('herdr-core is not running');
            return host.connection();
          }
        });
        logger.debug(`[DAEMON RUN] Watching ${terminalRows.length} terminals in the core`);
      } catch (error) {
        // A core that cannot be watched is not a reason to fail the daemon:
        // the sessions still work, they are simply not listed.
        logger.debug('[DAEMON RUN] Terminal watch not started:', error);
      }
    };

    // One guarded connection for everything the phone asks of a terminal. The
    // rows outlive the core that produced them, so a mark — or a read — must
    // never be what brings a core back.
    const coreConnection = async () => {
      const host = await getHerdrHost();
      if (!host) throw new Error('no herdr core on this machine');
      // Probe last: hc connect starts a core when none listens, so the window
      // between the check and the connect is kept as small as it can be.
      if (!(await coreIsRunning())) throw new Error('herdr-core is not running');
      return host.connection();
    };

    // The phone marking terminals as looked at. It is the same marker the
    // control server exposes, so a local call and a relayed one take the same
    // path; the rows it may label are the ones the watch publishes.
    const markTerminalsSeen = seenMarker({
      rows: () => terminalRows,
      connection: coreConnection,
    });

    // The phone's read tier: the screen, typing and keys, one core verb each.
    const terminalOps = terminalVerbs({
      rows: () => terminalRows,
      connection: coreConnection,
    });

    // A polled attach: a connection of its own, because closing it is how a
    // phone detaches. It still refuses to start a core.
    const attachOps = terminalAttach({
      rows: () => terminalRows,
      connect: async () => {
        const core = await findCore();
        if (!core) throw new Error('no herdr core binary on this machine');
        if (!(await coreIsRunning())) throw new Error('herdr-core is not running');
        return connectCore({ bin: core.path });
      },
    });

    // Helper functions
    const getCurrentChildren = () => Array.from(pidToTrackedSession.values());

    // Handle webhook from happy session reporting itself
    const onHappySessionWebhook = (sessionId: string, sessionMetadata: Metadata, encryption?: SessionEncryptionData) => {
      logger.debugLargeJson(`[DAEMON RUN] Session reported`, sessionMetadata);

      const pid = sessionMetadata.hostPid;
      if (!pid) {
        logger.debug(`[DAEMON RUN] Session webhook missing hostPid for sessionId: ${sessionId}`);
        return;
      }

      logger.debug(`[DAEMON RUN] Session webhook: ${sessionId}, PID: ${pid}, started by: ${sessionMetadata.startedBy || 'unknown'}, hasEncryption: ${!!encryption}`);
      logger.debug(`[DAEMON RUN] Current tracked sessions before webhook: ${Array.from(pidToTrackedSession.keys()).join(', ')}`);

      const existingSession = pidToTrackedSession.get(pid);
      // A reconnect child is reserved for one identity before it reports in.
      // Reject mismatches before persisting any metadata or key material.
      if (existingSession?.startedBy === 'daemon' && existingSession.happySessionId && existingSession.happySessionId !== sessionId) {
        logger.debug(`[DAEMON RUN] Ignoring webhook for unexpected session ${sessionId} from reconnect PID ${pid}`);
        return;
      }

      // Persist encryption data to disk so it survives daemon restarts
      if (encryption) {
        persistSession(sessionId, {
          encryptionKey: encodeBase64(encryption.encryptionKey),
          encryptionVariant: encryption.encryptionVariant,
          seq: encryption.seq,
          metadataVersion: encryption.metadataVersion,
          agentStateVersion: encryption.agentStateVersion,
          metadata: sessionMetadata,
          savedAt: Date.now(),
          lastAliveAt: Date.now(),
        });
      }

      // Check if we already have this PID (daemon-spawned)
      if (existingSession && existingSession.startedBy === 'daemon') {
        // Update daemon-spawned session with reported data
        existingSession.happySessionId = sessionId;
        existingSession.happySessionMetadataFromLocalWebhook = sessionMetadata;
        existingSession.encryption = encryption ?? existingSession.encryption;
        registeringPids.delete(pid);
        logger.debug(`[DAEMON RUN] Updated daemon-spawned session ${sessionId} with metadata`);

        // Resolve any awaiter for this PID
        const awaiter = pidToAwaiter.get(pid);
        if (awaiter) {
          pidToAwaiter.delete(pid);
          awaiter(existingSession);
          logger.debug(`[DAEMON RUN] Resolved session awaiter for PID ${pid}`);
        }
      } else if (!existingSession) {
        // New session started externally
        const trackedSession: TrackedSession = {
          startedBy: 'happy directly - likely by user from terminal',
          happySessionId: sessionId,
          happySessionMetadataFromLocalWebhook: sessionMetadata,
          encryption,
          pid
        };
        pidToTrackedSession.set(pid, trackedSession);
        logger.debug(`[DAEMON RUN] Registered externally-started session ${sessionId}`);
      }
    };

    // Spawn a new session (sessionId reserved for future --resume functionality)
    const spawnSession = async (options: SpawnSessionOptions): Promise<SpawnSessionResult> => {
      logger.debugLargeJson('[DAEMON RUN] Spawning session', options);

      // `machineId` at this scope is the daemon's own (line above); the option of
      // the same name is what the caller asked for, so it must not shadow it.
      const { directory, sessionId, machineId: requestedMachineId, approvedNewDirectoryCreation = true } = options;
      let directoryCreated = false;

      try {
        await fs.access(directory);
        logger.debug(`[DAEMON RUN] Directory exists: ${directory}`);
      } catch (error) {
        logger.debug(`[DAEMON RUN] Directory doesn't exist, creating: ${directory}`);

        // Check if directory creation is approved
        if (!approvedNewDirectoryCreation) {
          logger.debug(`[DAEMON RUN] Directory creation not approved for: ${directory}`);
          return {
            type: 'requestToApproveDirectoryCreation',
            directory
          };
        }

        try {
          await fs.mkdir(directory, { recursive: true });
          logger.debug(`[DAEMON RUN] Successfully created directory: ${directory}`);
          directoryCreated = true;
        } catch (mkdirError: any) {
          let errorMessage = `Unable to create directory at '${directory}'. `;

          // Provide more helpful error messages based on the error code
          if (mkdirError.code === 'EACCES') {
            errorMessage += `Permission denied. You don't have write access to create a folder at this location. Try using a different path or check your permissions.`;
          } else if (mkdirError.code === 'ENOTDIR') {
            errorMessage += `A file already exists at this path or in the parent path. Cannot create a directory here. Please choose a different location.`;
          } else if (mkdirError.code === 'ENOSPC') {
            errorMessage += `No space left on device. Your disk is full. Please free up some space and try again.`;
          } else if (mkdirError.code === 'EROFS') {
            errorMessage += `The file system is read-only. Cannot create directories here. Please choose a writable location.`;
          } else {
            errorMessage += `System error: ${mkdirError.message || mkdirError}. Please verify the path is valid and you have the necessary permissions.`;
          }

          logger.debug(`[DAEMON RUN] Directory creation failed: ${errorMessage}`);
          return {
            type: 'error',
            errorMessage
          };
        }
      }

      try {

        // Build environment variables for session spawning
        // Authentication tokens are resolved here

        // Resolve authentication token if provided
        const authEnv: Record<string, string> = {};
        if (options.token) {
          if (options.agent === 'codex') {

            // Create a temporary directory for Codex
            const codexHomeDir = tmp.dirSync();

            // Write the token to the temporary directory
            await fs.writeFile(join(codexHomeDir.name, 'auth.json'), options.token);

            // Set the environment variable for Codex
            authEnv.CODEX_HOME = codexHomeDir.name;
          } else { // Assuming claude
            authEnv.CLAUDE_CODE_OAUTH_TOKEN = options.token;
          }
        }

        let extraEnv: Record<string, string> = {
          ...authEnv,
          ...sanitizeSessionEnvironment(options.environmentVariables ?? {}),
        };
        if (options.parentSessionId) {
          extraEnv.HAPPY_FORKED_FROM_SESSION_ID = options.parentSessionId;
        }
        if (options.forkedFromMessageId) {
          extraEnv.HAPPY_FORKED_FROM_MESSAGE_ID = options.forkedFromMessageId;
        }
        if (options.isSideChat) {
          extraEnv.HAPPY_SIDE_CHAT = '1';
        }
        // For fork: spawned Happy CLI needs to know which Claude JSONL to
        // backfill into the fresh Happy session row. Without this, the
        // SDK reads the JSONL silently as context but never re-emits the
        // historical messages, so the app shows an empty chat.
        if (options.resumeClaudeSessionId) {
          extraEnv.HAPPY_FORK_CLAUDE_SESSION_ID = options.resumeClaudeSessionId;
        }
        if (options.resumeCodexThreadId) {
          extraEnv.HAPPY_FORK_CODEX_THREAD_ID = options.resumeCodexThreadId;
        }
        logger.debug(`[DAEMON RUN] Environment variable keys (before expansion) (${Object.keys(extraEnv).length}): ${Object.keys(extraEnv).join(', ')}`);

        // Expand ${VAR} references from the sanitized daemon environment.
        // This ensures variable substitution works in both tmux and non-tmux modes
        // Example: ANTHROPIC_AUTH_TOKEN="${Z_AI_AUTH_TOKEN}" → ANTHROPIC_AUTH_TOKEN="sk-real-key"
        extraEnv = expandEnvironmentVariables(extraEnv, ambientEnvironment);
        logger.debug(`[DAEMON RUN] After variable expansion: ${Object.keys(extraEnv).join(', ')}`);

        // Fail fast if any passed-through environment variable still contains an
        // unresolved ${VAR} reference after expansion.
        const unresolvedEnvEntries = Object.entries(extraEnv).flatMap(([key, value]) => {
          if (typeof value !== 'string' || !value.includes('${')) {
            return [];
          }

          const unresolvedMatch = value.match(/\$\{([^}]+)\}/);
          if (!unresolvedMatch) {
            return [];
          }

          const expression = unresolvedMatch[1];
          const defaultSeparatorIndex = expression.indexOf(':-');
          const missingVar = defaultSeparatorIndex === -1
            ? expression
            : expression.slice(0, defaultSeparatorIndex);

          return [`${key} references \${${missingVar}} which is not defined`];
        });

        if (unresolvedEnvEntries.length > 0) {
          const errorMessage = `Session environment is invalid - environment variables not found in daemon: ${unresolvedEnvEntries.join('; ')}. ` +
            `Ensure these variables are set in the daemon's environment before starting sessions.`;
          logger.warn(`[DAEMON RUN] ${errorMessage}`);
          return {
            type: 'error',
            errorMessage
          };
        }

        // Herdr hosts the session as a core terminal when the flag is on, so
        // the session outlives this daemon. There is deliberately no fallback:
        // a missing core fails the spawn instead of quietly using the old
        // path, so what the flag promises is what happens.
        if (isHerdrSessionHost()) {
          const launch = sessionLaunchArgs(options);
          if ('errorMessage' in launch) {
            return {
              type: 'error',
              errorMessage: launch.errorMessage
            };
          }
          const host = await getHerdrHost();
          if (!host) {
            return {
              type: 'error',
              errorMessage:
                'HAPPY_SESSION_HOST=herdr, but herdr-core was not found (HAPPY_HERDR_CORE, PATH, or the usual install directories).'
            };
          }
          const labels = sessionLabels(
            { sessionId, machineId: requestedMachineId },
            machineId
          );
          // A terminal inherits the core's environment, not the daemon's, so
          // the session's credentials travel with the request.
          const sessionEnv: Record<string, string> = {};
          for (const [key, value] of Object.entries(buildSessionChildEnvironment(ambientEnvironment, extraEnv))) {
            if (value !== undefined) {
              sessionEnv[key] = value;
            }
          }
          const started = await host.run({
            argv: [
              'node',
              '--no-warnings',
              '--no-deprecation',
              join(projectPath(), 'dist', 'index.mjs'),
              ...launch.args
            ],
            cwd: directory,
            labels,
            env: sessionEnv
          });
          const trackedSession: TrackedSession = {
            startedBy: 'daemon',
            pid: started.pid,
            herdrAddress: started.address,
            directoryCreated,
            message: directoryCreated
              ? `The path '${directory}' did not exist. We created a new folder and spawned a new session there.`
              : undefined
          };
          pidToTrackedSession.set(started.pid, trackedSession);
          herdrTerminals.remember(started.pid, started.address);
          logger.debug(`[DAEMON RUN] Spawned in herdr terminal ${started.address}, pid ${started.pid}`);

          // Same webhook handshake as the other paths: the session reports
          // itself with its pid, and that is what confirms the spawn.
          return new Promise((resolve) => {
            const timeout = setTimeout(() => {
              pidToAwaiter.delete(started.pid);
              pidToSpawnFailure.delete(started.pid);
              // A spawn that is reported as failed must not leave a session
              // behind: a `keep: true` terminal would outlive even this
              // daemon, with nothing holding a reference to it. The answer is
              // sent after the attempt, so "stopped before reporting" holds.
              logger.debug(`[DAEMON RUN] Session webhook timeout for pid ${started.pid} (herdr ${started.address})`);
              // The kill is given a bound of its own: an answer that waits on
              // a core that never replies would be no timeout at all.
              void Promise.race([
                host.kill(started.address),
                new Promise((_, reject) => setTimeout(() => reject(new Error('the core did not answer')), 2_000))
              ])
                .catch((error) => logger.debug(`[DAEMON RUN] Could not stop the timed-out terminal ${started.address}:`, error))
                .finally(() => {
                  herdrTerminals.forget(started.pid);
                  resolve({
                    type: 'error',
                    errorMessage: `Session webhook timeout for pid ${started.pid} in herdr terminal ${started.address}`
                  });
                });
            }, 15_000);
            // A stop before the webhook has to end this wait, not leave it to
            // the timeout: the person stopped it, and the spawn RPC should say
            // so at once, as the plain path does.
            pidToSpawnFailure.set(started.pid, (errorMessage) => {
              clearTimeout(timeout);
              pidToAwaiter.delete(started.pid);
              pidToSpawnFailure.delete(started.pid);
              resolve({
                type: 'error',
                errorMessage
              });
            });
            pidToAwaiter.set(started.pid, (completedSession) => {
              clearTimeout(timeout);
              pidToSpawnFailure.delete(started.pid);
              logger.debug(`[DAEMON RUN] Session ${completedSession.happySessionId} fully spawned with webhook (herdr ${started.address})`);
              resolve({
                type: 'success',
                sessionId: completedSession.happySessionId!
              });
            });
          });
        }

        // Check if tmux is available and should be used
        const tmuxAvailable = await isTmuxAvailable();
        let useTmux = tmuxAvailable;

        // Get tmux session name from environment variables (now set by profile system)
        // Empty string means "use current/most recent session" (tmux default behavior)
        let tmuxSessionName: string | undefined = extraEnv.TMUX_SESSION_NAME;

        // If tmux is not available or session name is explicitly undefined, fall back to regular spawning
        // Note: Empty string is valid (means use current/most recent tmux session)
        if (!tmuxAvailable || tmuxSessionName === undefined) {
          useTmux = false;
          if (tmuxSessionName !== undefined) {
            logger.debug(`[DAEMON RUN] tmux session name specified but tmux not available, falling back to regular spawning`);
          }
        }

        if (useTmux && tmuxSessionName !== undefined) {
          // Try to spawn in tmux session
          const sessionDesc = tmuxSessionName || 'current/most recent session';
          logger.debug(`[DAEMON RUN] Attempting to spawn session in tmux: ${sessionDesc}`);

          const tmux = getTmuxUtilities(tmuxSessionName);

          // Construct command for the CLI
          const cliPath = join(projectPath(), 'dist', 'index.mjs');
          // Determine agent command - support claude, codex, gemini, openclaw, and agy
          const agent = options.agent === 'gemini' ? 'gemini' : (options.agent === 'codex' ? 'codex' : (options.agent === 'openclaw' ? 'openclaw' : (options.agent === 'agy' ? 'agy' : 'claude')));
          const resumeId = agent === 'claude'
            ? options.resumeClaudeSessionId
            : (agent === 'codex' ? options.resumeCodexThreadId : undefined);
          const resumeFragment = resumeId
            ? ` --resume ${shellescape(resumeId)}`
            : '';
          const launchArgs = [
            agent,
            '--happy-starting-mode', 'remote',
            '--started-by', 'daemon',
          ];
          appendDaemonSpawnModeArgs(launchArgs, options, agent);
          const modeFragment = launchArgs.map(shellescape).join(' ');
          const fullCommand = `node --no-warnings --no-deprecation ${shellescape(cliPath)} ${modeFragment}${resumeFragment}`;
          const sanitizedTmuxCommand = wrapTmuxCommandWithSessionEnvironmentSanitizer(fullCommand, extraEnv);

          // Spawn in tmux with environment variables.
          // IMPORTANT: Pass the complete safe environment (ambient + extraEnv) because:
          // 1. tmux sessions need daemon's expanded auth variables (e.g., ANTHROPIC_AUTH_TOKEN)
          // 2. regular spawning uses the same clean environment
          // 3. tmux needs explicit -e values, and the command unsets omitted
          //    session variables that could otherwise survive in its server environment
          const windowName = `happy-${Date.now()}-${agent}`;
          const tmuxEnv: Record<string, string> = {};

          // Add all safe daemon environment variables (filtering out undefined)
          for (const [key, value] of Object.entries(buildSessionChildEnvironment(ambientEnvironment, extraEnv))) {
            if (value !== undefined) {
              tmuxEnv[key] = value;
            }
          }

          const tmuxResult = await tmux.spawnInTmux([sanitizedTmuxCommand], {
            sessionName: tmuxSessionName,
            windowName: windowName,
            cwd: directory
          }, tmuxEnv);  // Pass complete environment for tmux session

          if (tmuxResult.success) {
            logger.debug(`[DAEMON RUN] Successfully spawned in tmux session: ${tmuxResult.sessionId}, PID: ${tmuxResult.pid}`);

            // Validate we got a PID from tmux
            if (!tmuxResult.pid) {
              throw new Error('Tmux window created but no PID returned');
            }

            // Create a tracked session for tmux windows - now we have the real PID!
            const trackedSession: TrackedSession = {
              startedBy: 'daemon',
              pid: tmuxResult.pid, // Real PID from tmux -P flag
              tmuxSessionId: tmuxResult.sessionId,
              directoryCreated,
              message: directoryCreated
                ? `The path '${directory}' did not exist. We created a new folder and spawned a new session in tmux session '${tmuxSessionName}'. Use 'tmux attach -t ${tmuxSessionName}' to view the session.`
                : `Spawned new session in tmux session '${tmuxSessionName}'. Use 'tmux attach -t ${tmuxSessionName}' to view the session.`
            };

            // Add to tracking map so webhook can find it later
            pidToTrackedSession.set(tmuxResult.pid, trackedSession);

            // Wait for webhook to populate session with happySessionId (exact same as regular flow)
            logger.debug(`[DAEMON RUN] Waiting for session webhook for PID ${tmuxResult.pid} (tmux)`);

            return new Promise((resolve) => {
              // Set timeout for webhook (same as regular flow)
              const timeout = setTimeout(() => {
                pidToAwaiter.delete(tmuxResult.pid!);
                logger.debug(`[DAEMON RUN] Session webhook timeout for PID ${tmuxResult.pid} (tmux)`);
                resolve({
                  type: 'error',
                  errorMessage: `Session webhook timeout for PID ${tmuxResult.pid} (tmux)`
                });
              }, 15_000); // Same timeout as regular sessions

              // Register awaiter for tmux session (exact same as regular flow)
              pidToAwaiter.set(tmuxResult.pid!, (completedSession) => {
                clearTimeout(timeout);
                logger.debug(`[DAEMON RUN] Session ${completedSession.happySessionId} fully spawned with webhook (tmux)`);
                resolve({
                  type: 'success',
                  sessionId: completedSession.happySessionId!
                });
              });
            });
          } else {
            logger.debug(`[DAEMON RUN] Failed to spawn in tmux: ${tmuxResult.error}, falling back to regular spawning`);
            useTmux = false;
          }
        }

        // Regular process spawning (fallback or if tmux not available)
        if (!useTmux) {
          logger.debug(`[DAEMON RUN] Using regular process spawning`);

          // Construct arguments for the CLI - support claude, codex, and gemini
          const launch = sessionLaunchArgs(options);
          if ('errorMessage' in launch) {
            return {
              type: 'error',
              errorMessage: launch.errorMessage
            };
          }

          // TODO: In future, sessionId could be used with --resume to continue existing sessions
          // For now, we ignore it - each spawn creates a new session
          return spawnTrackedHappyProcess({
            args: launch.args,
            cwd: directory,
            env: buildSessionChildEnvironment(ambientEnvironment, extraEnv),
            directoryCreated,
            message: directoryCreated ? `The path '${directory}' did not exist. We created a new folder and spawned a new session there.` : undefined,
          });
        }

        // This should never be reached, but TypeScript requires a return statement
        return {
          type: 'error',
          errorMessage: 'Unexpected error in session spawning'
        };
      } catch (error) {
        const errorMessage = error instanceof Error ? error.message : String(error);
        logger.debug('[DAEMON RUN] Failed to spawn session:', error);
        return {
          type: 'error',
          errorMessage: `Failed to spawn session: ${errorMessage}`
        };
      }
    };

    const spawnTrackedHappyProcess = ({
      args,
      cwd,
      env,
      directoryCreated = false,
      message,
      reconnect,
    }: {
      args: string[];
      cwd: string;
      env: NodeJS.ProcessEnv;
      directoryCreated?: boolean;
      message?: string;
      reconnect?: Pick<TrackedSession, 'happySessionId' | 'happySessionMetadataFromLocalWebhook' | 'encryption'>;
    }): Promise<SpawnSessionResult> => {
      const happyProcess = spawnHappyCLI(args, {
        cwd,
        detached: true,
        stdio: 'ignore',
        env,
      });

      // A failed spawn can emit error even when no PID was assigned.
      happyProcess.on('error', (error) => {
        logger.debug('[DAEMON RUN] Child process error:', error);
        if (happyProcess.pid && !isPidAlive(happyProcess.pid)) onChildExited(happyProcess.pid);
      });

      if (!happyProcess.pid) {
        logger.debug('[DAEMON RUN] Failed to spawn process - no PID returned');
        return Promise.resolve({
          type: 'error',
          errorMessage: 'Failed to spawn Happy process - no PID returned'
        });
      }

      logger.debug(`[DAEMON RUN] Spawned process with PID ${happyProcess.pid}`);

      const trackedSession: TrackedSession = {
        startedBy: 'daemon',
        pid: happyProcess.pid,
        childProcess: happyProcess,
        directoryCreated,
        message,
        ...reconnect,
      };

      pidToTrackedSession.set(happyProcess.pid, trackedSession);
      if (reconnect) registeringPids.add(happyProcess.pid);
      if (reconnect?.happySessionId && reconnect.encryption && reconnect.happySessionMetadataFromLocalWebhook) {
        // A daemon restart before the webhook must still see this detached
        // child as a possible owner. Use the existing persisted record format.
        persistSession(reconnect.happySessionId, {
          ...reconnect.encryption,
          encryptionKey: encodeBase64(reconnect.encryption.encryptionKey),
          metadata: { ...reconnect.happySessionMetadataFromLocalWebhook, hostPid: happyProcess.pid },
          savedAt: Date.now(),
          lastAliveAt: Date.now(),
        });
      }

      happyProcess.on('exit', (code, signal) => {
        logger.debug(`[DAEMON RUN] Child PID ${happyProcess.pid} exited with code ${code}, signal ${signal}`);
        if (happyProcess.pid) {
          onChildExited(happyProcess.pid);
        }
      });

      logger.debug(`[DAEMON RUN] Waiting for session webhook for PID ${happyProcess.pid}`);

      return new Promise((resolve) => {
        const timeout = setTimeout(() => {
          pidToAwaiter.delete(happyProcess.pid!);
          pidToSpawnFailure.delete(happyProcess.pid!);
          logger.debug(`[DAEMON RUN] Session webhook timeout for PID ${happyProcess.pid}`);
          resolve({
            type: 'error',
            errorMessage: `Session webhook timeout for PID ${happyProcess.pid}`
          });
        }, 15_000);

        pidToSpawnFailure.set(happyProcess.pid!, (errorMessage) => {
          clearTimeout(timeout);
          pidToAwaiter.delete(happyProcess.pid!);
          pidToSpawnFailure.delete(happyProcess.pid!);
          resolve({ type: 'error', errorMessage });
        });

        pidToAwaiter.set(happyProcess.pid!, (completedSession) => {
          clearTimeout(timeout);
          pidToSpawnFailure.delete(happyProcess.pid!);
          logger.debug(`[DAEMON RUN] Session ${completedSession.happySessionId} fully spawned with webhook`);
          resolve({
            type: 'success',
            sessionId: completedSession.happySessionId!
          });
        });
      });
    };

    const findTrackedSessionById = (happySessionId: string): TrackedSession | undefined => {
      for (const session of pidToTrackedSession.values()) {
        if (session.happySessionId === happySessionId) return session;
      }
      return sessionIdToFinishedSession.get(happySessionId);
    };

    const fetchServerSessionMetadata = async (sessionId: string, encryptionKey: Uint8Array, encryptionVariant: 'legacy' | 'dataKey'): Promise<Metadata | null> => {
      try {
        const response = await axios.get(`${configuration.serverUrl}/v1/sessions`, {
          headers: { Authorization: `Bearer ${credentials.token}` },
          timeout: 10_000,
        });
        const sessions = (response.data as { sessions: { id: string; metadata: string }[] }).sessions;
        const matched = sessions.find(s => s.id === sessionId);
        if (!matched) return null;
        const decrypted = decrypt(encryptionKey, encryptionVariant, decodeBase64(matched.metadata));
        return decrypted as Metadata | null;
      } catch (error) {
        logger.debug(`[DAEMON RUN] Failed to fetch session metadata from server: ${error instanceof Error ? error.message : error}`);
        return null;
      }
    };

    // PR #1715's single-flight guard: independent sessions still start in parallel.
    const resumesInFlight = new Map<string, Promise<SpawnSessionResult>>();
    const cancelledResumes = new Set<string>();
    const resumeSession = (happySessionId: string, options?: ResumeSessionOptions): Promise<SpawnSessionResult> => {
      const inFlight = resumesInFlight.get(happySessionId);
      if (inFlight) return inFlight;
      const attempt = resumeSessionAttempt(happySessionId, options).finally(() => {
        resumesInFlight.delete(happySessionId);
        cancelledResumes.delete(happySessionId);
      });
      resumesInFlight.set(happySessionId, attempt);
      return attempt;
    };

    const resumeConflict = (happySessionId: string): SpawnSessionResult | undefined => {
      for (const [pid, session] of pidToTrackedSession) {
        if (session.happySessionId !== happySessionId) continue;
        if (!isPidAlive(pid)) {
          onChildExited(pid);
          continue;
        }
        if (stoppingPids.has(pid)) {
          return { type: 'error', errorMessage: `Session ${happySessionId} is still stopping. Try again after its process exits.` };
        }
        if (registeringPids.has(pid)) {
          return { type: 'error', errorMessage: `Session ${happySessionId} is still starting. Wait for it to connect before trying again.` };
        }
        return { type: 'success', sessionId: happySessionId };
      }
      // Detached owners can outlive a daemon restart. A saved PID may have been
      // reused, so neither adopt nor signal it. Refuse a duplicate until exit or
      // a local registration establishes ownership in this daemon.
      if (hasPersistedProcessConflict(readPersistedSessions()[happySessionId], bootTimeMs)) {
        return { type: 'error', errorMessage: `Session ${happySessionId} may still have a running process from a previous daemon. Its ownership cannot be verified. Wait for that process to exit before retrying. If the session is still active, archive it from the session view.` };
      }
      return undefined;
    };

    const resumeSessionAttempt = async (happySessionId: string, options?: ResumeSessionOptions): Promise<SpawnSessionResult> => {
      try {
        const conflict = resumeConflict(happySessionId);
        if (conflict) return conflict;
        const tracked = findTrackedSessionById(happySessionId);
        // The daemon only remembers sessions it saw during this lifetime, so a
        // session started before it (or before its last restart) is unknown
        // here. That is not a reason to refuse: the client can supply the
        // session's own key and metadata, which is everything the child needs
        // to reattach. Tracked state wins when present because it is live.
        const fallback = options?.fallback;
        const encryption = tracked?.encryption ?? (fallback
          ? {
            encryptionKey: decodeBase64(fallback.encryptionKey),
            encryptionVariant: fallback.encryptionVariant,
            seq: fallback.seq,
            metadataVersion: fallback.metadataVersion,
            agentStateVersion: fallback.agentStateVersion,
          }
          : undefined);
        if (!encryption) {
          const why = options?.fallbackReason
            ? `client reason: ${options.fallbackReason}`
            : 'the client did not report why (a client too old to send one)';
          return { type: 'error', errorMessage: `Session ${happySessionId} is not tracked by this daemon and no session key came with the request (${why}). Legacy sessions (no per-session data key) can only be resumed while tracked.` };
        }

        let metadata = tracked?.happySessionMetadataFromLocalWebhook ?? (fallback?.metadata as Metadata | undefined);
        if (!metadata) {
          return { type: 'error', errorMessage: `Session ${happySessionId} has no metadata. Cannot resume.` };
        }

        // Persisted startup metadata may lack the provider ID even though the
        // client has it. Fill only that gap; keep the tracked path and live IDs.
        const flavor = metadata.flavor ?? 'claude';
        if (fallback && (fallback.metadata.flavor ?? 'claude') === flavor) {
          if (flavor === 'claude' && !metadata.claudeSessionId && fallback.metadata.claudeSessionId) {
            metadata = { ...metadata, claudeSessionId: fallback.metadata.claudeSessionId };
          } else if (flavor === 'codex' && !metadata.codexThreadId && fallback.metadata.codexThreadId) {
            metadata = { ...metadata, codexThreadId: fallback.metadata.codexThreadId };
          }
        }

        // The agent session ID lands in metadata only once the agent reports it
        // (for Claude, the SessionStart hook), so the webhook snapshot taken at
        // spawn never has it — and neither does a client row that was ingested
        // before the update reached it. Either source can therefore be missing
        // the one field resume cannot do without, so the refresh is driven by
        // the field being absent, not by which side supplied the metadata.
        // The fetch is best effort: it reads the server's 150 most recent
        // sessions, and an older session simply keeps what the client sent.
        const needsFetch = (!metadata.claudeSessionId && (!metadata.flavor || metadata.flavor === 'claude'))
          || (!metadata.codexThreadId && metadata.flavor === 'codex');
        if (needsFetch) {
          logger.debug(`[DAEMON RUN] Session ${happySessionId} has no agent session ID in the metadata at hand, fetching from server`);
          const serverMetadata = await fetchServerSessionMetadata(happySessionId, encryption.encryptionKey, encryption.encryptionVariant);
          if (serverMetadata) {
            metadata = serverMetadata;
            if (tracked) {
              tracked.happySessionMetadataFromLocalWebhook = serverMetadata;
            }
          }
        }

        const launch = buildResumeLaunch(
          { id: happySessionId, active: true, metadata },
          { startedBy: 'daemon', claudeStartingMode: 'remote' },
        );

        if (options?.model) {
          launch.args.push('--model', options.model);
        }
        const resumePermissionMode = options?.permissionMode;
        if (shouldForwardDaemonPermissionMode(metadata.flavor ?? 'claude', resumePermissionMode)) {
          launch.args.push('--permission-mode', resumePermissionMode);
        }

        await fs.access(launch.cwd);

        if (cancelledResumes.has(happySessionId)) {
          return { type: 'error', errorMessage: `Resume of session ${happySessionId} was cancelled by a stop request.` };
        }
        // A webhook or stop can arrive while metadata/directory checks await.
        const lateConflict = resumeConflict(happySessionId);
        if (lateConflict) return lateConflict;

        return spawnTrackedHappyProcess({
          args: launch.args,
          cwd: launch.cwd,
          reconnect: { happySessionId, happySessionMetadataFromLocalWebhook: metadata, encryption },
          env: buildSessionChildEnvironment(ambientEnvironment, {
            HAPPY_RECONNECT_SESSION_ID: happySessionId,
            HAPPY_RECONNECT_ENCRYPTION_KEY: encodeBase64(encryption.encryptionKey),
            HAPPY_RECONNECT_ENCRYPTION_VARIANT: encryption.encryptionVariant,
            HAPPY_RECONNECT_SEQ: String(encryption.seq),
            HAPPY_RECONNECT_METADATA_VERSION: String(encryption.metadataVersion),
            HAPPY_RECONNECT_AGENT_STATE_VERSION: String(encryption.agentStateVersion),
          }),
        });
      } catch (error) {
        const errorMessage = error instanceof Error ? error.message : (error && typeof error === 'object' ? JSON.stringify(error) : String(error));
        logger.debug(`[DAEMON RUN] Failed to resume session: ${errorMessage}`, error instanceof Error ? error.stack : undefined);
        return {
          type: 'error',
          errorMessage: `Failed to resume session: ${errorMessage}`,
        };
      }
    };

    // Stop a session by sessionId or PID fallback
    const stopSession = (sessionId: string): boolean => {
      logger.debug(`[DAEMON RUN] Attempting to stop session ${sessionId}`);
      const cancellingResume = resumesInFlight.has(sessionId);
      if (cancellingResume) cancelledResumes.add(sessionId);

      // Try to find by sessionId first
      for (const [pid, session] of pidToTrackedSession.entries()) {
        if (session.happySessionId === sessionId ||
          (sessionId.startsWith('PID-') && pid === parseInt(sessionId.replace('PID-', '')))) {

          if (!isPidAlive(pid)) {
            onChildExited(pid);
            return true;
          }
          stoppingPids.add(pid);
          pidToSpawnFailure.get(pid)?.(`Session ${sessionId} was stopped before connecting.`);

          const herdrAddress = session.herdrAddress ?? herdrTerminals.addressOf(pid);
          if (herdrAddress) {
            // A herdr session is stopped through its terminal. Falling through
            // to the pid path would kill the process and leave the core's
            // terminal record behind, pointing at nothing. A core that is gone
            // leaves only the process, so that is the fallback.
            const address = herdrAddress;
            void getHerdrHost()
              .then(async (host) => {
                if (host) {
                  try {
                    // Only kill it if it is still ours: a stale entry can meet
                    // a reused pid, and that terminal is not ours to kill.
                    if (await host.killOwned(address, pid)) {
                      herdrTerminals.forget(pid);
                      return;
                    }
                    // The entry is stale: that terminal belongs to something
                    // else now, so it must not be offered to a later stop.
                    herdrTerminals.forget(pid);
                    logger.debug(`[DAEMON RUN] Terminal ${address} no longer runs pid ${pid}; stopping the process instead`);
                  } catch (error) {
                    logger.debug(`[DAEMON RUN] herdr kill failed for ${sessionId}, falling back to the pid:`, error);
                  }
                }
                // No core, or a core that refused the kill: the process is
                // the only thing left to stop, and reporting a stop that did
                // not happen is worse than a left-behind terminal record.
                try {
                  process.kill(pid, 'SIGTERM');
                  logger.debug(`[DAEMON RUN] Sent SIGTERM to session pid ${pid} after the terminal could not be killed`);
                } catch (error) {
                  logger.debug(`[DAEMON RUN] Failed to kill session pid ${pid}:`, error);
                }
              })
              .catch((error) => logger.debug(`[DAEMON RUN] herdr kill failed for ${sessionId}:`, error));
            return true;
          }

          if (session.startedBy === 'daemon' && session.childProcess) {
            // Signal the whole process group, not just the Happy CLI parent.
            // The harness runs its own backend as a grandchild — Codex spawns
            // `codex app-server` (codexAppServerClient.ts:647) and only kills it
            // from its own disconnect path, which a bare SIGTERM to the parent
            // never reaches. Killing the parent alone therefore left the agent
            // running, reparented and invisible. The daemon spawns with
            // `detached: true` (see spawnSession above), which makes the parent
            // a group leader, so the negative pid covers every descendant.
            let signalled = false;
            if (process.platform !== 'win32') {
              try {
                process.kill(-pid, 'SIGTERM');
                signalled = true;
                logger.debug(`[DAEMON RUN] Sent SIGTERM to process group of session ${sessionId}`);
              } catch (error) {
                logger.debug(`[DAEMON RUN] Group kill failed for session ${sessionId}, falling back:`, error);
              }
            }
            // Windows has no process groups to signal, and a group kill can
            // still fail if the child already exited or never led a group.
            // Either way the parent is worth killing on its own.
            if (!signalled) {
              try {
                session.childProcess.kill('SIGTERM');
                logger.debug(`[DAEMON RUN] Sent SIGTERM to daemon-spawned session ${sessionId}`);
              } catch (error) {
                logger.debug(`[DAEMON RUN] Failed to kill session ${sessionId}:`, error);
              }
            }
          } else {
            // For externally started sessions, try to kill by PID
            try {
              process.kill(pid, 'SIGTERM');
              logger.debug(`[DAEMON RUN] Sent SIGTERM to external session PID ${pid}`);
            } catch (error) {
              logger.debug(`[DAEMON RUN] Failed to kill external session PID ${pid}:`, error);
            }
          }

          // SIGTERM requests exit; it does not prove it. Keep ownership until
          // the exit event or a liveness check confirms the process is gone.
          if (!isPidAlive(pid)) onChildExited(pid);
          return true;
        }
      }

      logger.debug(`[DAEMON RUN] Session ${sessionId} not found`);
      return cancellingResume;
    };

    // Handle child process exit — preserve session data for resume
    // The only signal that is about the *core* rather than the session: does
    // it answer at all? A terminal that is gone proves nothing — a session
    // exiting normally closes its own — so nothing is inferred from it.
    const noteIfLost = async (pid: number, sessionId: string | undefined, terminal: string): Promise<void> => {
      const host = await getHerdrHost().catch(() => null);
      if (host) return;
      const key = sessionId ?? `pid-${pid}`;
      if (lostSessions.some((lost) => lost.sessionId === key && lost.terminal === terminal)) return;
      const entry = {
        sessionId: key,
        terminal,
        reason: 'the herdr core could not be reached, so this session cannot be reattached',
        at: Date.now(),
      };
      lostSessions.push(entry);
      if (lostSessions.length > 32) lostSessions.shift();
      logger.warn(`[DAEMON RUN] Lost session ${entry.sessionId} in ${terminal}: ${entry.reason}`);
    };

    const onChildExited = (pid: number) => {
      const exited = pidToTrackedSession.get(pid);
      const terminal = exited?.herdrAddress ?? herdrTerminals.addressOf(pid);
      const stoppedOnPurpose = stoppingPids.has(pid);
      herdrTerminals.forget(pid);
      pidToSpawnFailure.get(pid)?.(`Session process ${pid} exited before connecting.`);
      stoppingPids.delete(pid);
      registeringPids.delete(pid);
      const session = pidToTrackedSession.get(pid);
      if (session?.happySessionId && session.encryption) {
        sessionIdToFinishedSession.set(session.happySessionId, session);
        // Expiry is measured from here on, so a session used for months stays
        // resumable for the full retention window after it stops.
        markSessionStopped(session.happySessionId);
        logger.debug(`[DAEMON RUN] Process PID ${pid} exited, preserved session ${session.happySessionId} for resume`);
      } else {
        logger.debug(`[DAEMON RUN] Removing exited process PID ${pid} from tracking`);
      }
      pidToTrackedSession.delete(pid);
      // A session this daemon stopped is not lost, and neither is one that
      // never had a terminal.
      if (terminal && !stoppedOnPurpose) {
        void noteIfLost(pid, exited?.happySessionId, terminal);
      }
    };

    let connectionReady = () => false;
    // Start control server
    const { port: controlPort, controlToken, stop: stopControlServer } = await startDaemonControlServer({
      getChildren: getCurrentChildren,
      getLostSessions: () => lostSessions,
      getTerminals: () => terminalRows,
      modelsCatalog: () => ccrCatalogue(),
      markTerminalsSeen,
      terminalOps,
      attachOps,
      stopSession,
      spawnSession,
      requestShutdown: () => requestShutdown('happy-cli'),
      onHappySessionWebhook,
      getConnectionStatus: () => ({
        machineId,
        cliVersion: configuration.currentCliVersion,
        serverUrl: new URL(configuration.serverUrl).toString().replace(/\/+$/, ''),
        connected: connectionReady(),
      }),
    });

    // Write initial daemon state (no lock needed for state file)
    const fileState = {
      controlToken,
      pid: process.pid,
      httpPort: controlPort,
      startTime: new Date().toLocaleString(),
      startedWithCliVersion: packageJson.version,
      daemonLogPath: logger.logFilePath
    };
    writeDaemonState(fileState);
    logger.debug('[DAEMON RUN] Daemon state written');

    // Start the terminal listing behind the daemon, not in front of it: a slow
    // or missing core must not delay startup, and the watch repairs itself by
    // re-listing once it is connected.
    void startTerminalWatch();

    // The models this machine can be asked for, published once the machine
    // is connected; the app's model picker reads them from here. A gateway
    // that cannot be asked changes nothing — the last list stands.
    const publishModels = async (): Promise<void> => {
      const catalogue = await ccrCatalogue(0);
      logger.debug(`[DAEMON RUN] Publishing models: ${catalogue ? `${catalogue.models.length} from the gateway` : 'no catalogue'}`);
      if (!catalogue) return;
      try {
        const publishing = apiMachine.updateDaemonState?.((state: DaemonState | null) => ({
          ...state,
          status: state?.status ?? 'running',
          models: catalogue.models,
          defaultModel: catalogue.defaultModel,
          modelsFetchedAt: catalogue.fetchedAt
        }));
        await Promise.resolve(publishing);
      } catch (error) {
        logger.debug('[DAEMON RUN] Publishing models failed:', error);
      }
    };

    // Capture the bundled CLI's mtime at startup so the heartbeat can detect
    // when npm replaces `dist/index.mjs` on disk (= the user ran `npm i -g happy`).
    // We previously compared disk `package.json.version` to our bundled version,
    // but that produced infinite restart loops (#1107) when the manifest version
    // diverged from the bundled version (e.g. `happy-coder@0.13.1` deprecation
    // stub bumped package.json without rebuilding dist). File mtime is a more
    // reliable signal: it only changes when the bundle is actually replaced.
    const bundlePath = join(projectPath(), 'dist', 'index.mjs');
    let initialBundleMtimeMs = 0;
    try {
      initialBundleMtimeMs = statSync(bundlePath).mtimeMs;
    } catch {
      // dist/index.mjs not present (e.g. dev mode via tsx) — skip upgrade detection.
      logger.debug(`[DAEMON RUN] Bundle at ${bundlePath} not found; self-restart on upgrade disabled`);
    }

    // Prepare initial daemon state
    const initialDaemonState: DaemonState = {
      status: 'offline',
      pid: process.pid,
      httpPort: controlPort,
      startedAt: Date.now()
    };

    // Create API client
    const api = await ApiClient.create(credentials);

    // Get or create machine
    const machine = await api.getOrCreateMachine({
      machineId,
      metadata: initialMachineMetadata,
      daemonState: initialDaemonState
    });
    logger.debug(`[DAEMON RUN] Machine registered: ${machine.id}`);

    // Create realtime machine session
    const apiMachine = api.machineSyncClient(machine);
    connectionReady = () => apiMachine.isReady();

    // Set RPC handlers
    apiMachine.setRPCHandlers({
      spawnSession,
      resumeSession,
      stopSession,
      requestShutdown: () => requestShutdown('happy-app'),
      markTerminalsSeen,
      terminalOps,
      attachOps,
      modelsCatalog: () => ccrCatalogue()
    });

    // Connect to server
    apiMachine.connect();

    // The catalogue goes out with the machine state once there is a machine
    // to publish it on. A socket or gateway that is not ready yet costs one
    // cached retry a minute.
    void publishModels().catch((error) => logger.debug('[DAEMON RUN] Publishing models failed:', error));
    const modelsInterval = setInterval(() => {
      void publishModels().catch((error) => logger.debug('[DAEMON RUN] Publishing models failed:', error));
    }, 60_000);
    modelsInterval.unref?.();

    // Every 60 seconds:
    // 1. Prune stale sessions
    // 2. Check if daemon needs update
    // 3. If outdated, restart with latest version
    // 4. Write heartbeat
    const heartbeatIntervalMs = parseInt(process.env.HAPPY_DAEMON_HEARTBEAT_INTERVAL || '60000');
    let heartbeatRunning = false
    const restartOnStaleVersionAndHeartbeat = setInterval(async () => {
      if (heartbeatRunning) {
        return;
      }
      heartbeatRunning = true;

      if (process.env.DEBUG) {
        logger.debug(`[DAEMON RUN] Health check started at ${new Date().toLocaleString()}`);
      }

      // Prune stale sessions
      for (const [pid, _] of pidToTrackedSession.entries()) {
        if (!isPidAlive(pid)) {
          // Process is dead, remove from tracking
          logger.debug(`[DAEMON RUN] Removing stale session with PID ${pid} (process no longer exists)`);
          onChildExited(pid);
        }
      }

      // Check if daemon needs update by detecting whether `dist/index.mjs` was
      // replaced on disk since the daemon started (npm install rewrites the file).
      // Skip if we never captured an initial mtime (dev mode).
      let bundleReplaced = false;
      if (initialBundleMtimeMs > 0) {
        try {
          const currentMtimeMs = statSync(bundlePath).mtimeMs;
          bundleReplaced = currentMtimeMs !== initialBundleMtimeMs;
        } catch {
          // File temporarily missing (e.g. mid-install) — retry on next heartbeat.
        }
      }
      if (bundleReplaced) {
        // TODO: We probably do not want to keep this in-process self-restart logic long-term.
        // A native service manager would make startup and upgrades much simpler: the CLI would
        // ask the OS to start the latest daemon instead of hand-rolling respawn/kill behavior here.
        logger.debug('[DAEMON RUN] Daemon bundle replaced on disk, handing off to new daemon');

        clearInterval(restartOnStaleVersionAndHeartbeat);

        // Release ownership BEFORE spawning the new daemon. Otherwise the spawned
        // `happy daemon start` reads our still-present daemon.state.json, sees
        // isDaemonRunningCurrentlyInstalledHappyVersion() === true, and exits —
        // leaving nothing running once we also exit.
        apiMachine.shutdown();
        await stopControlServer();
        await cleanupDaemonState();
        await releaseDaemonLock(daemonLockHandle);
        await stopCaffeinate();

        try {
          spawnHappyCLI(['daemon', 'start'], {
            detached: true,
            stdio: 'ignore',
            env: ambientEnvironment,
          });
        } catch (error) {
          logger.debug('[DAEMON RUN] Failed to spawn new daemon, this is quite likely to happen during integration tests as we are cleaning out dist/ directory', error);
        }

        process.exit(0);
      }

      // Before wrecklessly overriting the daemon state file, we should check if we are the ones who own it
      // Race condition is possible, but thats okay for the time being :D
      const daemonState = await readDaemonState();
      if (daemonState && daemonState.pid !== process.pid) {
        logger.debug('[DAEMON RUN] Somehow a different daemon was started without killing us. We should kill ourselves.')
        requestShutdown('exception', 'A different daemon was started without killing us. We should kill ourselves.')
      }

      // Heartbeat
      try {
        const updatedState = {
          ...fileState,
          lastHeartbeat: new Date().toLocaleString(),
        };
        writeDaemonState(updatedState);
        if (process.env.DEBUG) {
          logger.debug(`[DAEMON RUN] Health check completed at ${updatedState.lastHeartbeat}`);
        }
      } catch (error) {
        logger.debug('[DAEMON RUN] Failed to write heartbeat', error);
      }

      heartbeatRunning = false;
    }, heartbeatIntervalMs); // Every 60 seconds in production

    // Setup signal handlers
    const cleanupAndShutdown = async (source: 'happy-app' | 'happy-cli' | 'os-signal' | 'exception', errorMessage?: string) => {
      logger.debug(`[DAEMON RUN] Starting proper cleanup (source: ${source}, errorMessage: ${errorMessage})...`);

      // Clear health check interval
      if (restartOnStaleVersionAndHeartbeat) {
        clearInterval(restartOnStaleVersionAndHeartbeat);
        logger.debug('[DAEMON RUN] Health check interval cleared');
      }

      // Stop following the core's terminals before the connection goes away.
      terminalWatch?.close();
      terminalWatch = null;

      // Update daemon state before shutting down
      await apiMachine.updateDaemonState((state: DaemonState | null) => ({
        ...state,
        status: 'shutting-down',
        shutdownRequestedAt: Date.now(),
        shutdownSource: source
      }));

      // Give time for metadata update to send
      await new Promise(resolve => setTimeout(resolve, 100));

      apiMachine.shutdown();
      await stopControlServer();
      await cleanupDaemonState();
      await stopCaffeinate();
      await releaseDaemonLock(daemonLockHandle);

      logger.debug('[DAEMON RUN] Cleanup completed, exiting process');
      process.exit(0);
    };

    logger.debug('[DAEMON RUN] Daemon started successfully, waiting for shutdown request');

    // Wait for shutdown request
    const shutdownRequest = await resolvesWhenShutdownRequested;
    await cleanupAndShutdown(shutdownRequest.source, shutdownRequest.errorMessage);
  } catch (error) {
    logger.debug('[DAEMON RUN][FATAL] Failed somewhere unexpectedly - exiting with code 1', error);
    process.exit(1);
  }
}
