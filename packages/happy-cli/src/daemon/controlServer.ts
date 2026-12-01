/**
 * HTTP control server for daemon management
 * Provides endpoints for listing sessions, stopping sessions, and daemon shutdown
 */

import fastify from 'fastify';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { serializerCompiler, validatorCompiler, ZodTypeProvider } from 'fastify-type-provider-zod';
import { logger } from '@/ui/logger';
import { Metadata } from '@/api/types';
import { decodeBase64 } from '@/api/encryption';
import { TrackedSession, SessionEncryptionData } from './types';
import { SpawnSessionOptions, SpawnSessionResult } from '@/modules/common/registerCommonHandlers';
import type { TerminalVerbs } from '@/herdr/terminalOps';
import type { AttachVerbs } from '@/herdr/attach';
import type { CcrCatalogue } from '@/ccr/models';

export function createDaemonControlServer({
  getChildren,
  getLostSessions,
  getTerminals,
  markTerminalsSeen,
  terminalOps,
  attachOps,
  modelsCatalog,
  stopSession,
  spawnSession,
  requestShutdown,
  onHappySessionWebhook,
  getConnectionStatus,
}: {
  getChildren: () => TrackedSession[];
  /** Sessions a vanished core took with it, for `daemon status` and doctor. */
  getLostSessions?: () => Array<{ sessionId: string; terminal: string; reason: string; at: number }>;
  /** The core's terminals as last published; absent when no core was reached. */
  getTerminals?: () => Array<{ address: string; cwd: string; name?: string; agent?: string; word?: string; turn: number; seenTurn?: number; launcher?: string; model?: string; since: number }>;
  /** The same `terminal-seen` the phone's RPC reaches, for exercising it without a phone. */
  markTerminalsSeen?: (params: unknown) => Promise<{ applied: number }>;
  /** The phone's read tier, for exercising it without a phone. */
  terminalOps?: TerminalVerbs;
  /** The polled attach, for exercising it without a phone. */
  attachOps?: AttachVerbs;
  /** The models this machine can be asked for, for exercising it without a phone. */
  modelsCatalog?: () => Promise<CcrCatalogue | null>;
  stopSession: (sessionId: string) => boolean;
  spawnSession: (options: SpawnSessionOptions) => Promise<SpawnSessionResult>;
  requestShutdown: () => void;
  onHappySessionWebhook: (sessionId: string, metadata: Metadata, encryption?: SessionEncryptionData) => void;
  getConnectionStatus?: () => { machineId: string; cliVersion: string; serverUrl: string; connected: boolean };
}) {
  const controlToken = randomBytes(32).toString('hex');
  const expected = Buffer.from(`Bearer ${controlToken}`);
  const app = fastify({ logger: false });
  app.addHook('onRequest', async (request, reply) => {
    const provided = Buffer.from(request.headers.authorization ?? '');
    if (provided.length !== expected.length || !timingSafeEqual(provided, expected)) {
      return reply.code(401).send({ error: 'Unauthorized' });
    }
  });
  app.register(async (app) => {

    // Set up Zod type provider
    app.setValidatorCompiler(validatorCompiler);
    app.setSerializerCompiler(serializerCompiler);
    const typed = app.withTypeProvider<ZodTypeProvider>();

    typed.post('/status', async () => getConnectionStatus?.() ?? { machineId: null, connected: false });

    // Session reports itself after creation
    typed.post('/session-started', {
      schema: {
        body: z.object({
          sessionId: z.string(),
          metadata: z.any(),
          encryption: z.object({
            encryptionKey: z.string(),
            encryptionVariant: z.enum(['legacy', 'dataKey']),
            seq: z.number(),
            metadataVersion: z.number(),
            agentStateVersion: z.number(),
          }).optional()
        }),
        response: {
          200: z.object({
            status: z.literal('ok')
          })
        }
      }
    }, async (request) => {
      const { sessionId, metadata, encryption } = request.body;

      logger.debug(`[CONTROL SERVER] Session started: ${sessionId}`);

      let encryptionData: SessionEncryptionData | undefined;
      if (encryption) {
        encryptionData = {
          encryptionKey: decodeBase64(encryption.encryptionKey),
          encryptionVariant: encryption.encryptionVariant,
          seq: encryption.seq,
          metadataVersion: encryption.metadataVersion,
          agentStateVersion: encryption.agentStateVersion,
        };
      }

      onHappySessionWebhook(sessionId, metadata, encryptionData);

      return { status: 'ok' as const };
    });

    // List all tracked sessions
    typed.post('/list', {
      schema: {
        response: {
          200: z.object({
            children: z.array(z.object({
              startedBy: z.string(),
              happySessionId: z.string(),
              pid: z.number()
            })),
            lost: z.array(z.object({
              sessionId: z.string(),
              terminal: z.string(),
              reason: z.string(),
              at: z.number()
            })).optional()
          })
        }
      }
    }, async () => {
      const children = getChildren();
      logger.debug(`[CONTROL SERVER] Listing ${children.length} sessions`);
      return {
        lost: getLostSessions?.() ?? [],
        children: children
          .filter(child => child.happySessionId !== undefined)
          .map(child => ({
            startedBy: child.startedBy,
            happySessionId: child.happySessionId!,
            pid: child.pid
          }))
      }
    });

    // The core's terminals, as the daemon's producer last published them.
    typed.post('/terminals', {
      schema: {
        response: {
          200: z.object({
            terminals: z.array(z.object({
              address: z.string(),
              cwd: z.string(),
              name: z.string().optional(),
              agent: z.string().optional(),
              word: z.string().optional(),
              turn: z.number(),
              seenTurn: z.number().optional(),
              launcher: z.string().optional(),
              model: z.string().optional(),
              cols: z.number().optional(),
              rows: z.number().optional(),
              since: z.number()
            }))
          })
        }
      }
    }, async () => ({ terminals: getTerminals?.() ?? [] }));

    // The models this machine can be asked for, from its gateway.
    typed.post('/models', {
      schema: {
        response: {
          200: z.object({
            models: z.array(z.object({ id: z.string(), provider: z.string() })),
            defaultModel: z.string().nullable(),
            fetchedAt: z.number().nullable()
          })
        }
      }
    }, async () => {
      const catalogue = modelsCatalog ? await modelsCatalog() : null;
      return {
        models: catalogue?.models ?? [],
        defaultModel: catalogue?.defaultModel ?? null,
        fetchedAt: catalogue?.fetchedAt ?? null
      };
    });

    // Mark terminals as looked at. The body is passed through unvalidated on
    // purpose: the marker drops a malformed row exactly as it does when the
    // same call arrives over the relay, so this route proves that path rather
    // than a second, stricter one.
    typed.post('/terminal-seen', {
      schema: {
        body: z.any(),
        response: {
          200: z.object({ applied: z.number() })
        }
      }
    }, async (request) => {
      if (!markTerminalsSeen) return { applied: 0 };
      return markTerminalsSeen(request.body);
    });

    // The phone's read tier. Bodies are passed through as the marker does: the
    // verbs validate, so these routes prove the same path the relay uses.
    for (const [path, verb] of [['/terminal-read', 'read'], ['/terminal-send', 'send'], ['/terminal-keys', 'keys']] as const) {
      typed.post(path, {
        schema: { body: z.any() }
      }, async (request) => {
        if (!terminalOps) throw new Error('terminal verbs are not available');
        return terminalOps[verb](request.body);
      });
    }
    for (const [path, verb] of [['/terminal-attach-start', 'start'], ['/terminal-attach-poll', 'poll'], ['/terminal-attach-stop', 'stop']] as const) {
      typed.post(path, {
        schema: { body: z.any() }
      }, async (request) => {
        if (!attachOps) throw new Error('the attach is not available');
        return attachOps[verb](request.body);
      });
    }

    // Stop specific session
    typed.post('/stop-session', {
      schema: {
        body: z.object({
          sessionId: z.string()
        }),
        response: {
          200: z.object({
            success: z.boolean()
          })
        }
      }
    }, async (request) => {
      const { sessionId } = request.body;

      logger.debug(`[CONTROL SERVER] Stop session request: ${sessionId}`);
      const success = stopSession(sessionId);
      return { success };
    });

    // Spawn new session
    typed.post('/spawn-session', {
      schema: {
        body: z.object({
          directory: z.string(),
          sessionId: z.string().optional(),
          agent: z.enum(['claude', 'codex', 'gemini', 'openclaw', 'agy']).optional(),
          permissionMode: z.string().optional(),
          modelMode: z.string().optional(),
          effortLevel: z.string().optional(),
          environmentVariables: z.record(z.string(), z.string()).optional(),
        }),
        response: {
          200: z.object({
            success: z.boolean(),
            sessionId: z.string().optional(),
            approvedNewDirectoryCreation: z.boolean().optional()
          }),
          409: z.object({
            success: z.boolean(),
            requiresUserApproval: z.boolean().optional(),
            actionRequired: z.string().optional(),
            directory: z.string().optional()
          }),
          500: z.object({
            success: z.boolean(),
            error: z.string().optional()
          })
        }
      }
    }, async (request, reply) => {
      const { directory, sessionId, agent, permissionMode, modelMode, effortLevel, environmentVariables } = request.body;

      logger.debug(`[CONTROL SERVER] Spawn session request: dir=${directory}, sessionId=${sessionId || 'new'}, agent=${agent || 'default'}`);
      const result = await spawnSession({ directory, sessionId, agent, permissionMode, modelMode, effortLevel, environmentVariables });

      switch (result.type) {
        case 'success':
          // Check if sessionId exists, if not return error
          if (!result.sessionId) {
            reply.code(500);
            return {
              success: false,
              error: 'Failed to spawn session: no session ID returned'
            };
          }
          return {
            success: true,
            sessionId: result.sessionId,
            approvedNewDirectoryCreation: true
          };
        
        case 'requestToApproveDirectoryCreation':
          reply.code(409); // Conflict - user input needed
          return { 
            success: false,
            requiresUserApproval: true,
            actionRequired: 'CREATE_DIRECTORY',
            directory: result.directory
          };
        
        case 'error':
          reply.code(500);
          return { 
            success: false,
            error: result.errorMessage
          };
      }
    });

    // Stop daemon
    typed.post('/stop', {
      schema: {
        response: {
          200: z.object({
            status: z.string()
          })
        }
      }
    }, async () => {
      logger.debug('[CONTROL SERVER] Stop daemon request received');

      // Give time for response to arrive
      setTimeout(() => {
        logger.debug('[CONTROL SERVER] Triggering daemon shutdown');
        requestShutdown();
      }, 50);

      return { status: 'stopping' };
    });

  });
  return { app, controlToken };
}

export async function startDaemonControlServer(options: Parameters<typeof createDaemonControlServer>[0]) {
  const { app, controlToken } = createDaemonControlServer(options);
  const address = await app.listen({ port: 0, host: '127.0.0.1' });
  const port = Number(new URL(address).port);
  logger.debug(`[CONTROL SERVER] Started on port ${port}`);
  return { port, controlToken, stop: () => app.close() };
}
