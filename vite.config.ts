import { defineConfig, type Plugin } from 'vite';
import type { Server } from 'node:http';
import { attachBingoServer } from './server/rooms';

/** Runs the multiplayer room server inside Vite's dev/preview server, so `npm run dev` is all you need. */
const bingoRooms = (): Plugin => ({
  name: 'bingo-rooms',
  configureServer(server) {
    if (server.httpServer) attachBingoServer(server.httpServer as Server);
  },
  configurePreviewServer(server) {
    attachBingoServer(server.httpServer as Server);
  },
});

export default defineConfig({
  build: { target: 'es2022' },
  server: { host: true },
  plugins: [bingoRooms()],
});
