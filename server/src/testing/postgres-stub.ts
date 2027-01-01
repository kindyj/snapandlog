import { once } from 'node:events';
import { createServer, type AddressInfo, type Socket } from 'node:net';
import { TLSSocket } from 'node:tls';

const SSL_REQUEST_LENGTH = 8;
const ASK_FOR_PASSWORD = message('R', Buffer.from([0, 0, 0, 3]));
const SIGNED_IN = message('R', Buffer.from([0, 0, 0, 0]));
const READY = message('Z', Buffer.from('I'));
const DONE = message('C', Buffer.from('SELECT 0\0'));

function message(kind: string, content: Buffer): Buffer {
  const head = Buffer.alloc(5);
  head.write(kind);
  head.writeInt32BE(content.length + 4, 1);
  return Buffer.concat([head, content]);
}

/**
 * The first steps of PostgreSQL's protocol, to see what a client sends before and while it signs
 * in. It takes any password and answers every statement with no rows. Without a certificate it
 * says that it has no TLS.
 */
export async function startPostgresStub(certificate?: { cert: string; key: string | Buffer }) {
  const passwords: string[] = [];
  let bytes_in_clear = 0;
  const sockets = new Set<Socket>();

  const server = createServer((socket) => {
    sockets.add(socket);
    socket.on('error', () => {});
    socket.once('close', () => sockets.delete(socket));
    socket.once('data', (first) => {
      if (first.length !== SSL_REQUEST_LENGTH) bytes_in_clear += first.length;
      if (!certificate) {
        socket.on('data', (more) => (bytes_in_clear += more.length));
        socket.write('N');
        return;
      }
      socket.write('S');
      const secure = new TLSSocket(socket, { isServer: true, ...certificate });
      secure.on('error', () => {});
      answer(secure, passwords);
    });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');

  return {
    port: (server.address() as AddressInfo).port,
    /** Every password sent, in order. */
    passwords,
    bytesInClear: () => bytes_in_clear,
    dropConnections: () => sockets.forEach((socket) => socket.destroy()),
    async stop() {
      sockets.forEach((socket) => socket.destroy());
      server.close();
      await once(server, 'close');
    },
  };
}

function answer(socket: Socket, passwords: string[]) {
  let has_started = false;
  let unread = Buffer.alloc(0);
  socket.on('data', (chunk: Buffer) => {
    unread = Buffer.concat([unread, chunk]);
    for (;;) {
      // Only the first message has no letter in front of its length.
      const start = has_started ? 1 : 0;
      if (unread.length < start + 4) return;
      const end = start + unread.readInt32BE(start);
      if (unread.length < end) return;
      const kind = has_started ? unread.toString('latin1', 0, 1) : 'startup';
      const content = unread.toString('utf8', start + 4, end - 1);
      unread = unread.subarray(end);
      has_started = true;
      if (kind === 'startup') socket.write(ASK_FOR_PASSWORD);
      if (kind === 'p') {
        passwords.push(content);
        socket.write(Buffer.concat([SIGNED_IN, READY]));
      }
      if (kind === 'Q' || kind === 'S') socket.write(Buffer.concat([DONE, READY]));
    }
  });
}
