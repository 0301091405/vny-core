// language: JavaScript (Node 22), file: allinone/node_supervisor.js
// SillyDev Node egg entry: runs Remnant backend + VNY TOOLS bot + reverse proxy in one container.
import 'dotenv/config';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.dirname(here);
const node = process.execPath;

const publicPort = process.env.SERVER_PORT || process.env.PORT || '10000';
const publicUrl = (process.env.PUBLIC_URL || `http://127.0.0.1:${publicPort}`).replace(/\/$/, '');

function prefixed(prefix) {
  const out = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (key.startsWith(prefix)) out[key.slice(prefix.length)] = value;
  }
  return out;
}

const specs = [
  {
    name: 'remnant',
    cwd: path.join(root, 'remnant'),
    cmd: [node, 'server.js'],
    env: { ...process.env, ...prefixed('REMNANT_'), PORT: '10001', SERVER_URL: publicUrl }
  },
  {
    name: 'tools',
    cwd: root,
    cmd: [node, 'bot.js'],
    env: { ...process.env, PORT: '10003' }
  },
  {
    name: 'proxy',
    cwd: here,
    cmd: [node, 'proxy.js'],
    env: { ...process.env, PORT: String(publicPort) }
  }
];

const children = new Map();

function start(spec) {
  console.log(`[supervisor] starting ${spec.name}`);
  const child = spawn(spec.cmd[0], spec.cmd.slice(1), { cwd: spec.cwd, env: spec.env, stdio: 'inherit' });
  const state = { spec, child, startedAt: Date.now(), delay: 3000 };
  children.set(spec.name, state);
  child.on('exit', (code, signal) => {
    const uptime = Date.now() - state.startedAt;
    console.log(`[supervisor] ${spec.name} exited code=${code} signal=${signal} uptime=${Math.round(uptime / 1000)}s`);
    state.delay = uptime > 30000 ? 3000 : Math.min(60000, state.delay * 2);
    setTimeout(() => start(spec), state.delay);
  });
  child.on('error', (err) => console.error(`[supervisor] ${spec.name} spawn failed: ${err.message}`));
}

function shutdown() {
  for (const state of children.values()) {
    if (state.child.exitCode === null) state.child.kill('SIGTERM');
  }
  setTimeout(() => process.exit(0), 1500);
}

process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);

for (const spec of specs) start(spec);
