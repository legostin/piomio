// The line from a hub or a node to the desktop app that runs it: the app's computer-use socket (macOS), whose path and
// token the app puts in this process's environment. The app holds the system's permissions, so it sees and acts.

import { createConnection } from "node:net";
import type { ComputerMethod, ComputerUse, RpcPeer } from "@piomio/shared";
import { COMPUTER_METHODS, createRpcPeer, ndjsonTransport } from "@piomio/shared";

const CONNECT_MS = 5_000;
const RETRY_MS = 1_000;
const NOT_ANSWERING = "The Piomio app is not answering.";

export class AppLink {
  private readonly sock: string;
  private readonly token: string;
  private peer: RpcPeer | undefined;
  private connecting: Promise<RpcPeer> | undefined;
  private lastFailure = 0;
  private use: ComputerUse | undefined;
  private closed = false;

  constructor(sock: string, token: string) {
    this.sock = sock;
    this.token = token;
  }

  /** The link the desktop app offers this process, if it does. */
  static fromEnv(env: NodeJS.ProcessEnv | Record<string, string | undefined> = process.env): AppLink | undefined {
    const sock = env.PIOMIO_COMPUTER_SOCK;
    const token = env.PIOMIO_COMPUTER_TOKEN;
    return sock && token ? new AppLink(sock, token) : undefined;
  }

  /** What the app said at hello; undefined while it does not answer. */
  async ready(): Promise<ComputerUse | undefined> {
    try {
      await this.connect();
    } catch {
      /* not there now: a later call tries again */
    }
    return this.use;
  }

  async call<T>(method: ComputerMethod, params?: unknown, timeoutMs = 30_000): Promise<T> {
    if (!(COMPUTER_METHODS as readonly string[]).includes(method)) throw new Error(`The Piomio app has no method ${method}.`);
    const peer = await this.connect();
    return peer.request<T>(method, params ?? {}, { timeoutMs });
  }

  close(): void {
    this.closed = true;
    this.peer?.close();
    this.peer = undefined;
  }

  private connect(): Promise<RpcPeer> {
    if (this.closed) return Promise.reject(new Error(NOT_ANSWERING));
    if (this.peer && !this.peer.closed) return Promise.resolve(this.peer);
    if (this.connecting) return this.connecting;
    // The app restarting: one try a second, not one per call.
    if (Date.now() - this.lastFailure < RETRY_MS) return Promise.reject(new Error(NOT_ANSWERING));
    this.connecting = this.open().then(
      (peer) => {
        this.connecting = undefined;
        this.peer = peer;
        return peer;
      },
      () => {
        this.connecting = undefined;
        this.lastFailure = Date.now();
        throw new Error(NOT_ANSWERING);
      },
    );
    return this.connecting;
  }

  private open(): Promise<RpcPeer> {
    return new Promise<RpcPeer>((resolve, reject) => {
      const socket = createConnection(this.sock);
      const timer = setTimeout(() => socket.destroy(new Error("timeout")), CONNECT_MS);
      socket.once("error", (e) => {
        clearTimeout(timer);
        reject(e);
      });
      socket.once("connect", () => {
        const peer = createRpcPeer(ndjsonTransport(socket, socket));
        peer.onClose(() => {
          if (this.peer === peer) this.peer = undefined;
        });
        peer.request<ComputerUse>("hello", { token: this.token }, { timeoutMs: CONNECT_MS }).then(
          (use) => {
            clearTimeout(timer);
            this.use = { platform: use.platform, version: use.version };
            resolve(peer);
          },
          (e) => {
            clearTimeout(timer);
            peer.close();
            socket.destroy();
            reject(e);
          },
        );
      });
    });
  }
}
