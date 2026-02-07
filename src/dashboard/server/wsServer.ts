/**
 * wsServer.ts
 *
 * Raw WebSocket server using Node's built-in http module.
 * No external dependencies — implements the WebSocket protocol manually.
 *
 * Supports:
 *   - Manual WebSocket handshake (SHA1 + base64 accept key)
 *   - Text frame encoding/decoding
 *   - Ping/pong heartbeat
 *   - Client connection tracking per project
 *   - Broadcast to specific project or all clients
 *
 * Usage:
 *   const wsServer = createWebSocketServer();
 *   httpServer.on('upgrade', wsServer.handleUpgrade);
 *   wsServer.broadcast('project-id', { type: 'healing_event', ... });
 */

import * as http from 'http';
import * as crypto from 'crypto';

// ── Types ─────────────────────────────────────────────────────────

export interface WebSocketClient {
  id: string;
  socket: import('net').Socket;
  projectId: string | null;
  connectedAt: string;
  alive: boolean;
}

export interface HealingEvent {
  type: 'healing_attempt' | 'healing_success' | 'healing_failure' | 'history_update' | 'model_update';
  timestamp: string;
  projectId?: string;
  original?: string;
  healed?: string;
  strategy?: string;
  success?: boolean;
  action?: string;
  testFile?: string;
  durationMs?: number;
  [key: string]: any;
}

export interface WebSocketServer {
  /** Handle HTTP upgrade request */
  handleUpgrade: (req: http.IncomingMessage, socket: import('net').Socket, head: Buffer) => void;
  /** Broadcast event to all clients subscribed to a project */
  broadcast: (projectId: string, event: HealingEvent) => void;
  /** Broadcast event to ALL connected clients */
  broadcastAll: (event: HealingEvent) => void;
  /** Get connected client count */
  getClientCount: () => number;
  /** Get connected clients info */
  getClients: () => Array<{ id: string; projectId: string | null; connectedAt: string }>;
  /** Start heartbeat interval */
  startHeartbeat: () => void;
  /** Stop heartbeat interval */
  stopHeartbeat: () => void;
}

// ── WebSocket Protocol Constants ─────────────────────────────────

const WS_MAGIC_STRING = '258EAFA5-E914-47DA-95CA-5AB5DC11650A';
const OPCODE_TEXT = 0x01;
const OPCODE_CLOSE = 0x08;
const OPCODE_PING = 0x09;
const OPCODE_PONG = 0x0A;

// ── Frame Encoding/Decoding ──────────────────────────────────────

/**
 * Decode a WebSocket frame from raw data.
 * Returns null if not enough data.
 */
function decodeFrame(buffer: Buffer): { opcode: number; payload: Buffer; totalLength: number } | null {
  if (buffer.length < 2) return null;

  const firstByte = buffer[0];
  const secondByte = buffer[1];
  const opcode = firstByte & 0x0F;
  const masked = (secondByte & 0x80) !== 0;
  let payloadLength = secondByte & 0x7F;
  let offset = 2;

  if (payloadLength === 126) {
    if (buffer.length < 4) return null;
    payloadLength = buffer.readUInt16BE(2);
    offset = 4;
  } else if (payloadLength === 127) {
    if (buffer.length < 10) return null;
    // For simplicity, only handle up to 32-bit lengths
    payloadLength = buffer.readUInt32BE(6);
    offset = 10;
  }

  if (masked) {
    if (buffer.length < offset + 4 + payloadLength) return null;
    const mask = buffer.slice(offset, offset + 4);
    offset += 4;

    const payload = Buffer.alloc(payloadLength);
    for (let i = 0; i < payloadLength; i++) {
      payload[i] = buffer[offset + i] ^ mask[i % 4];
    }

    return { opcode, payload, totalLength: offset + payloadLength };
  } else {
    if (buffer.length < offset + payloadLength) return null;
    const payload = buffer.slice(offset, offset + payloadLength);
    return { opcode, payload, totalLength: offset + payloadLength };
  }
}

/**
 * Encode a text message as a WebSocket frame (server-to-client, unmasked).
 */
function encodeFrame(data: string): Buffer {
  const payload = Buffer.from(data, 'utf-8');
  const len = payload.length;

  let header: Buffer;

  if (len < 126) {
    header = Buffer.alloc(2);
    header[0] = 0x81; // FIN + text opcode
    header[1] = len;
  } else if (len < 65536) {
    header = Buffer.alloc(4);
    header[0] = 0x81;
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x81;
    header[1] = 127;
    // Write as 64-bit (high 32 bits = 0 for our sizes)
    header.writeUInt32BE(0, 2);
    header.writeUInt32BE(len, 6);
  }

  return Buffer.concat([header, payload]);
}

/**
 * Encode a ping frame.
 */
function encodePing(): Buffer {
  return Buffer.from([0x89, 0x00]); // FIN + PING, no payload
}

/**
 * Encode a pong frame.
 */
function encodePong(payload: Buffer): Buffer {
  const len = payload.length;
  if (len < 126) {
    const header = Buffer.alloc(2);
    header[0] = 0x8A; // FIN + PONG
    header[1] = len;
    return Buffer.concat([header, payload]);
  }
  // Pong payloads are typically small
  return Buffer.from([0x8A, 0x00]);
}

/**
 * Encode a close frame.
 */
function encodeClose(code: number = 1000): Buffer {
  const buf = Buffer.alloc(4);
  buf[0] = 0x88; // FIN + CLOSE
  buf[1] = 2;    // 2-byte payload (status code)
  buf.writeUInt16BE(code, 2);
  return buf;
}

// ── WebSocket Server Factory ────────────────────────────────────

let clientIdCounter = 0;

export function createWebSocketServer(): WebSocketServer {
  const clients = new Map<string, WebSocketClient>();
  let heartbeatInterval: ReturnType<typeof setInterval> | null = null;

  /**
   * Handle an HTTP upgrade request to establish a WebSocket connection.
   */
  function handleUpgrade(req: http.IncomingMessage, socket: import('net').Socket, head: Buffer): void {
    const key = req.headers['sec-websocket-key'];
    if (!key) {
      socket.destroy();
      return;
    }

    // Compute accept key
    const acceptKey = crypto
      .createHash('sha1')
      .update(key + WS_MAGIC_STRING)
      .digest('base64');

    // Send upgrade response
    const responseHeaders = [
      'HTTP/1.1 101 Switching Protocols',
      'Upgrade: websocket',
      'Connection: Upgrade',
      `Sec-WebSocket-Accept: ${acceptKey}`,
      '',
      '',
    ].join('\r\n');

    socket.write(responseHeaders);

    // Extract project ID from URL query
    const urlStr = req.url || '/';
    const projectId = extractProjectId(urlStr);

    // Create client
    const clientId = `ws-${++clientIdCounter}-${Date.now()}`;
    const client: WebSocketClient = {
      id: clientId,
      socket,
      projectId,
      connectedAt: new Date().toISOString(),
      alive: true,
    };
    clients.set(clientId, client);

    // Send welcome message
    const welcomeMsg = JSON.stringify({
      type: 'connected',
      clientId,
      projectId,
      timestamp: new Date().toISOString(),
      connectedClients: clients.size,
    });
    socket.write(encodeFrame(welcomeMsg));

    // Handle incoming data
    let buffer = Buffer.alloc(0);

    socket.on('data', (data: Buffer) => {
      buffer = Buffer.concat([buffer, data]);

      while (buffer.length > 0) {
        const frame = decodeFrame(buffer);
        if (!frame) break;

        buffer = buffer.slice(frame.totalLength);

        switch (frame.opcode) {
          case OPCODE_TEXT: {
            handleClientMessage(client, frame.payload.toString('utf-8'));
            break;
          }
          case OPCODE_PING: {
            socket.write(encodePong(frame.payload));
            break;
          }
          case OPCODE_PONG: {
            client.alive = true;
            break;
          }
          case OPCODE_CLOSE: {
            socket.write(encodeClose());
            removeClient(clientId);
            socket.end();
            break;
          }
        }
      }
    });

    socket.on('close', () => {
      removeClient(clientId);
    });

    socket.on('error', () => {
      removeClient(clientId);
    });
  }

  /**
   * Handle a text message from a client.
   */
  function handleClientMessage(client: WebSocketClient, message: string): void {
    try {
      const data = JSON.parse(message);

      // Allow clients to switch project subscription
      if (data.type === 'subscribe' && data.projectId) {
        client.projectId = data.projectId;
        const ack = JSON.stringify({
          type: 'subscribed',
          projectId: data.projectId,
          timestamp: new Date().toISOString(),
        });
        client.socket.write(encodeFrame(ack));
      }

      // Allow clients to request a ping
      if (data.type === 'ping') {
        const pong = JSON.stringify({
          type: 'pong',
          timestamp: new Date().toISOString(),
          connectedClients: clients.size,
        });
        client.socket.write(encodeFrame(pong));
      }
    } catch {
      // Ignore malformed messages
    }
  }

  /**
   * Remove a client by ID.
   */
  function removeClient(clientId: string): void {
    clients.delete(clientId);
  }

  /**
   * Extract project ID from URL query string.
   * e.g., /ws?project=my-project → 'my-project'
   */
  function extractProjectId(url: string): string | null {
    const match = url.match(/[?&]project=([^&]+)/);
    return match ? decodeURIComponent(match[1]) : null;
  }

  /**
   * Broadcast an event to all clients subscribed to a specific project.
   */
  function broadcast(projectId: string, event: HealingEvent): void {
    const msg = encodeFrame(JSON.stringify(event));
    for (const client of clients.values()) {
      if (client.projectId === projectId || client.projectId === null) {
        try {
          client.socket.write(msg);
        } catch {
          removeClient(client.id);
        }
      }
    }
  }

  /**
   * Broadcast an event to ALL connected clients.
   */
  function broadcastAll(event: HealingEvent): void {
    const msg = encodeFrame(JSON.stringify(event));
    for (const client of clients.values()) {
      try {
        client.socket.write(msg);
      } catch {
        removeClient(client.id);
      }
    }
  }

  /**
   * Get connected client count.
   */
  function getClientCount(): number {
    return clients.size;
  }

  /**
   * Get client info for status endpoint.
   */
  function getClients(): Array<{ id: string; projectId: string | null; connectedAt: string }> {
    return Array.from(clients.values()).map((c) => ({
      id: c.id,
      projectId: c.projectId,
      connectedAt: c.connectedAt,
    }));
  }

  /**
   * Start heartbeat to detect dead connections.
   */
  function startHeartbeat(): void {
    if (heartbeatInterval) return;

    heartbeatInterval = setInterval(() => {
      for (const [id, client] of clients.entries()) {
        if (!client.alive) {
          removeClient(id);
          client.socket.destroy();
          continue;
        }
        client.alive = false;
        try {
          client.socket.write(encodePing());
        } catch {
          removeClient(id);
        }
      }
    }, 30000); // 30-second heartbeat
  }

  /**
   * Stop heartbeat.
   */
  function stopHeartbeat(): void {
    if (heartbeatInterval) {
      clearInterval(heartbeatInterval);
      heartbeatInterval = null;
    }
  }

  return {
    handleUpgrade,
    broadcast,
    broadcastAll,
    getClientCount,
    getClients,
    startHeartbeat,
    stopHeartbeat,
  };
}
