// Composition root for `piomio-node run` (also used by tests).

import { join } from "node:path";
import { FileSync, readInPieces, type PieceAnswer } from "@piomio/replica";
import { loadConfig, loadKey, saveHubUrls, type NodeConfig } from "./home.ts";
import { PolicyStore } from "./policy.ts";
import { BrainHost, type BrainHostOptions } from "./brains.ts";
import { NodeService } from "./service.ts";
import { NodeClient } from "./client.ts";
import { HubLinks } from "./hub-links.ts";
import type { Logger } from "./info.ts";
import { ModelGateway } from "./gateway.ts";
import { AppLink } from "./app-link.ts";
import { NodeRepo, type RepoOptions } from "./repo.ts";
import { t } from "./messages.ts";

export interface NodeDaemonOptions {
  home: string;
  log: Logger;
  /** For tests: base for default policy paths (default: os.homedir()). */
  userHome?: string;
  bridgeCommand?: string[];
  pingIntervalMs?: number;
  minBackoffMs?: number;
  maxBackoffMs?: number;
  onFatal?: (message: string) => void;
  /** The user's login-shell PATH for the CLIs (brains.ts); `run` passes it. */
  userPath?: BrainHostOptions["userPath"];
  /** How often to look at the CLIs again while none is signed in (client.ts). */
  brainRecheckMs?: number;
  /**
   * False: the workspaces folder is kept in step by other means, so this daemon syncs no files with the hub (a hub
   * replica's own daemon works in its replica's workspaces, which the replica syncs itself: core own-node.ts).
   */
  files?: boolean;
  /** Only a replica's own daemon can resume project worktrees made locally by its hub. */
  replicaWorktree?: RepoOptions["replicaWorktree"];
  /** Each brain session's sandbox on this computer (BrainHostOptions.confine). */
  confine?: BrainHostOptions["confine"];
  /** The hub may run sessions here with nothing limiting them (BrainHostOptions.trustUnrestricted). */
  trustUnrestricted?: boolean;
  /** The desktop app's computer-use link (default: the one in this process's environment, if the app gave one). */
  computer?: AppLink;
}

export interface NodeDaemon {
  config: NodeConfig;
  policy: PolicyStore;
  brains: BrainHost;
  service: NodeService;
  client: NodeClient;
  gateway: ModelGateway;
  stop(): Promise<void>;
}

export function createNodeDaemon(o: NodeDaemonOptions): NodeDaemon {
  const config = loadConfig(o.home);
  const key = loadKey(o.home);
  const policy = new PolicyStore(o.home, { userHome: o.userHome, log: o.log });
  // Brains signed in with a key from the hub reach their providers through this (the key never leaves the daemon).
  let service: NodeService | undefined;
  const gateway = new ModelGateway({ onUsage: (u) => service?.usage(u), log: o.log });
  void gateway.start().then(
    (port) => o.log(t("gateway.ready", { port })),
    (e) => o.log(`gateway: ${e?.message ?? e}`),
  );
  const brains = new BrainHost({
    home: o.home, policy, gateway, hubUrl: config.hubUrl, bridgeCommand: o.bridgeCommand, log: o.log, userPath: o.userPath, confine: o.confine, trustUnrestricted: o.trustUnrestricted,
    // The person's files for a turn, straight from the hub, in the same pieces file sync reads them in.
    fetchFile: async (path, sha) => {
      const peer = service?.leaderPeer();
      return peer ? readInPieces((q) => peer.request<PieceAnswer>("files.read", q, { timeoutMs: 120_000 }), "workspaces", path, sha) : undefined;
    },
  });
  // The daemon's own home (key, policy) is never reachable through fs.*/exec, even if an allowed dir contains it.
  service = new NodeService({ policy, brains, log: o.log, guard: { deny: [o.home] }, computer: o.computer ?? AppLink.fromEnv() });
  service.repo = new NodeRepo({ policy: () => policy.get(), guard: { deny: [o.home] }, log: o.log, replicaWorktree: o.replicaWorktree, ...(o.userHome ? { home: o.userHome } : {}) });
  const clientFor = (hubUrl: string, secondary: boolean): NodeClient =>
    new NodeClient({
      hubUrl,
      machineId: config.machineId,
      secretKey: key.secretKey,
      service: service!,
      log: o.log,
      pingIntervalMs: o.pingIntervalMs,
      minBackoffMs: o.minBackoffMs,
      maxBackoffMs: o.maxBackoffMs,
      brainRecheckMs: o.brainRecheckMs,
      ...(secondary
        ? { secondary: true, onHub: (id: string): boolean => id !== client.hubId }
        : {
            onFatal: o.onFatal,
            // Which hub the main link reaches changes (a standby hands it on to the leader, or keeps it while it
            // reaches none): the other links follow it (hub-links.ts).
            onHub: (id: string): boolean => {
              others.mainReached(id);
              return true;
            },
          }),
    });
  // The hub's other replicas: a connection to each, so whichever leads finds this machine at once.
  const others = new HubLinks(config.hubUrl, (u) => clientFor(u, true));
  const client: NodeClient = clientFor(config.hubUrl, false);
  const origStart = client.start.bind(client);
  client.start = () => {
    origStart();
    others.set(config.hubUrls ?? []);
  };

  // The workspaces folder is the leader's own `workspaces`: each side pulls what the other changed.
  const files = new FileSync({
    // Project worktrees (<workspacesRoot>/projects) are git checkouts of their own: the hub never mirrors them.
    roots: [{ name: "workspaces", dir: policy.get().workspacesRoot, skip: ["projects"] }],
    stateFile: join(o.home, "files.db"),
    // Not the machine's bare name: a hub replica on the same machine is a peer of its own (its own journal).
    self: `${config.name || "machine"}-node`,
    log: (m) => o.log(`files: ${m}`),
  });
  if (o.files !== false) service.files = files;
  let filesOn = false;
  let pulling = false;
  let hubName = "hub";
  const filesTimer = setInterval(() => {
    const peer = service!.leaderPeer();
    if (!filesOn || !peer || pulling) return;
    pulling = true;
    void files
      .syncFrom(hubName, {
        changesSince: (cursor, limit) => peer.request("files.changes", { cursor, limit }, { timeoutMs: 60_000 }),
        read: (root, path, sha) => readInPieces((q) => peer.request<PieceAnswer>("files.read", q, { timeoutMs: 120_000 }), root, path, sha),
      })
      .catch((e) => o.log(`files: ${e?.message ?? e}`))
      .finally(() => (pulling = false));
  }, 5_000);
  filesTimer.unref();
  service.onSetup = (setup) => {
    if (setup.hubs?.length) {
      try {
        saveHubUrls(o.home, setup.hubs);
      } catch {
        /* read-only home: keep them in memory */
      }
      others.set(setup.hubs, setup.hubIds);
    }
    if (setup.filesName) hubName = setup.filesName;
    if (setup.files && !filesOn && o.files !== false) {
      filesOn = true;
      files.start(4_000);
    }
  };
  return {
    config,
    policy,
    brains,
    service,
    client,
    gateway,
    stop: async () => {
      clearInterval(filesTimer);
      files.stop();
      await Promise.all([client.stop(), others.stop()]);
      await gateway.stop();
      service!.computer?.close();
    },
  };
}
